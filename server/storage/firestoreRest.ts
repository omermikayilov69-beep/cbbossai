import crypto from 'node:crypto';
import type {
  AdapterKind,
  AiUsageLogEntry,
  AssistantMode,
  AuthUserProfile,
  ChatMessage,
  Conversation,
  ConversationSummary,
  EngineConfigStored,
  MemoryCategory,
  MemorySource,
  SecuritySettings,
  UserMemory,
  UserMemorySettings,
  UserRole,
} from '../../src/shared/types.ts';
import {
  getFirebaseRuntimeConfig,
  isSuperAdminEmail,
  type VerifiedFirebaseToken,
} from '../auth/firebaseAuth.ts';

type FirestoreValue =
  | { stringValue: string }
  | { booleanValue: boolean }
  | { integerValue: string }
  | { doubleValue: number }
  | { timestampValue: string }
  | { nullValue: null };

interface FirestoreDocument {
  name: string;
  fields?: Record<string, FirestoreValue>;
  createTime?: string;
  updateTime?: string;
}

function dbRootPath(): string {
  const cfg = getFirebaseRuntimeConfig();
  return `projects/${cfg.projectId}/databases/${cfg.firestoreDatabaseId}/documents`;
}

function firestoreApiBase(): string {
  return `https://firestore.googleapis.com/v1/${dbRootPath()}`;
}

function docName(relPath: string): string {
  return `${dbRootPath()}/${relPath.replace(/^\/+/, '')}`;
}

function encodeValue(v: string | boolean | number): FirestoreValue {
  if (typeof v === 'string') return { stringValue: v };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (Number.isInteger(v)) return { integerValue: String(v) };
  return { doubleValue: v };
}

function encodeFields(obj: Record<string, string | boolean | number | undefined>): Record<string, FirestoreValue> {
  const fields: Record<string, FirestoreValue> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (value !== undefined) {
      fields[key] = encodeValue(value);
    }
  }
  return fields;
}

function decodeValue(v: FirestoreValue | undefined): unknown {
  if (!v) return undefined;
  if ('stringValue' in v) return v.stringValue;
  if ('booleanValue' in v) return v.booleanValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return v.doubleValue;
  if ('timestampValue' in v) return v.timestampValue;
  if ('nullValue' in v) return null;
  return undefined;
}

function decodeFields(doc: FirestoreDocument): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(doc.fields || {})) {
    out[k] = decodeValue(v);
  }
  return out;
}

async function fsFetch<T>(
  url: string,
  idToken: string,
  init?: RequestInit
): Promise<{ status: number; data: T | null; errorText?: string }> {
  const res = await fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${idToken}`,
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });
  if (res.status === 404) {
    return { status: 404, data: null };
  }
  const text = await res.text();
  let json: T | null = null;
  try {
    json = text ? (JSON.parse(text) as T) : null;
  } catch {
    json = null;
  }
  if (!res.ok) {
    const errMsg =
      (json as { error?: { message?: string } } | null)?.error?.message ||
      text ||
      `Firestore HTTP ${res.status}`;
    return { status: res.status, data: json, errorText: errMsg };
  }
  return { status: res.status, data: json };
}

async function commitWrites(idToken: string, writes: unknown[]): Promise<void> {
  const root = `https://firestore.googleapis.com/v1/projects/${getFirebaseRuntimeConfig().projectId}/databases/${getFirebaseRuntimeConfig().firestoreDatabaseId}/documents:commit`;
  const res = await fsFetch(root, idToken, {
    method: 'POST',
    body: JSON.stringify({ writes }),
  });
  if (res.errorText) {
    throw new Error(res.errorText);
  }
}

function mapUserDoc(doc: FirestoreDocument): AuthUserProfile {
  const f = decodeFields(doc);
  const email = String(f.email || '').toLowerCase();
  const superAdmin = isSuperAdminEmail(email);
  const rawRole = String(f.role || 'user');
  const role: UserRole = superAdmin ? 'super_admin' : rawRole === 'admin' ? 'admin' : 'user';
  return {
    uid: String(f.uid || doc.name.split('/').pop() || ''),
    email,
    displayName: String(f.displayName || email.split('@')[0] || 'User'),
    photoURL: String(f.photoURL || ''),
    role,
    banned: superAdmin ? false : Boolean(f.banned),
    requestCount: typeof f.requestCount === 'number' ? f.requestCount : 0,
    isSuperAdmin: superAdmin,
    createdAt: String(f.createdAt || doc.createTime || new Date().toISOString()),
    updatedAt: String(f.updatedAt || doc.updateTime || new Date().toISOString()),
    lastActiveAt: String(f.lastActiveAt || doc.updateTime || new Date().toISOString()),
  };
}

export async function getUserProfileDoc(
  idToken: string,
  uid: string
): Promise<AuthUserProfile | null> {
  const res = await fsFetch<FirestoreDocument>(`${firestoreApiBase()}/users/${encodeURIComponent(uid)}`, idToken);
  if (res.status === 404 || !res.data) return null;
  if (res.errorText) throw new Error(res.errorText);
  return mapUserDoc(res.data);
}

export async function syncUserProfileOnLogin(
  verified: VerifiedFirebaseToken,
  allowRegistrations: boolean
): Promise<AuthUserProfile> {
  const existing = await getUserProfileDoc(verified.idToken, verified.uid);
  const superAdmin = isSuperAdminEmail(verified.email);

  if (!existing) {
    if (!superAdmin && !allowRegistrations) {
      throw new Error('New registrations are currently disabled by the Super Admin.');
    }
    const role: UserRole = superAdmin ? 'super_admin' : 'user';
    await commitWrites(verified.idToken, [
      {
        update: {
          name: docName(`users/${verified.uid}`),
          fields: encodeFields({
            uid: verified.uid,
            email: verified.email,
            displayName: verified.displayName,
            photoURL: verified.photoURL,
            role,
            banned: false,
            requestCount: 0,
          }),
        },
        updateTransforms: [
          { fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' },
          { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
          { fieldPath: 'lastActiveAt', setToServerValue: 'REQUEST_TIME' },
        ],
        currentDocument: { exists: false },
      },
    ]);
    return (await getUserProfileDoc(verified.idToken, verified.uid))!;
  }

  await commitWrites(verified.idToken, [
    {
      update: {
        name: docName(`users/${verified.uid}`),
        fields: encodeFields({
          displayName: verified.displayName,
          photoURL: verified.photoURL,
        }),
      },
      updateMask: {
        fieldPaths: ['displayName', 'photoURL'],
      },
      updateTransforms: [
        { fieldPath: 'lastActiveAt', setToServerValue: 'REQUEST_TIME' },
        { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
      ],
      currentDocument: { exists: true },
    },
  ]);

  return (await getUserProfileDoc(verified.idToken, verified.uid)) ?? existing;
}

export async function listAllUsersFromFirestore(idToken: string): Promise<AuthUserProfile[]> {
  const url = `${firestoreApiBase()}:runQuery`;
  const res = await fsFetch<Array<{ document?: FirestoreDocument }>>(url, idToken, {
    method: 'POST',
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId: 'users' }],
        orderBy: [{ field: { fieldPath: 'createdAt' }, direction: 'DESCENDING' }],
        limit: 200,
      },
    }),
  });
  if (res.errorText) throw new Error(res.errorText);
  return (res.data || [])
    .filter((row): row is { document: FirestoreDocument } => Boolean(row.document))
    .map((row) => mapUserDoc(row.document));
}

export async function updateUserAccessInFirestore(
  idToken: string,
  targetUid: string,
  patch: { role?: 'admin' | 'user'; banned?: boolean }
): Promise<AuthUserProfile> {
  const fieldPaths: string[] = [];
  const rawFields: Record<string, string | boolean> = {};
  if (patch.role !== undefined) {
    rawFields.role = patch.role;
    fieldPaths.push('role');
  }
  if (patch.banned !== undefined) {
    rawFields.banned = patch.banned;
    fieldPaths.push('banned');
  }
  if (fieldPaths.length === 0) {
    const cur = await getUserProfileDoc(idToken, targetUid);
    if (!cur) throw new Error('User not found.');
    return cur;
  }

  await commitWrites(idToken, [
    {
      update: {
        name: docName(`users/${targetUid}`),
        fields: encodeFields(rawFields),
      },
      updateMask: { fieldPaths },
      updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
      currentDocument: { exists: true },
    },
  ]);

  const updated = await getUserProfileDoc(idToken, targetUid);
  if (!updated) throw new Error('User not found after update.');
  return updated;
}

export interface StoredSystemConfigWithSecurity extends EngineConfigStored, SecuritySettings {
  updatedBy: string;
}

export async function getSystemConfigFromFirestore(
  idToken: string
): Promise<StoredSystemConfigWithSecurity | null> {
  const res = await fsFetch<FirestoreDocument>(`${firestoreApiBase()}/systemConfig/global`, idToken);
  if (res.status === 404 || !res.data) return null;
  if (res.errorText) throw new Error(res.errorText);
  const f = decodeFields(res.data);
  return {
    adapter: String(f.adapter || 'openrouter_free') as AdapterKind,
    endpoint: String(f.endpoint || 'https://openrouter.ai/api/v1'),
    modelName: String(f.modelName || 'nvidia/nemotron-3.5-lightning:free'),
    systemPrompt: String(f.systemPrompt || ''),
    maxContextTokens: typeof f.maxContextTokens === 'number' ? f.maxContextTokens : 16384,
    ragEnabledByDefault: typeof f.ragEnabledByDefault === 'boolean' ? f.ragEnabledByDefault : true,
    ragTopK: typeof f.ragTopK === 'number' ? f.ragTopK : 4,
    timeoutMs: typeof f.timeoutMs === 'number' ? f.timeoutMs : 90000,
    autoVerifyCode: typeof f.autoVerifyCode === 'boolean' ? f.autoVerifyCode : true,
    autoRepairPass: typeof f.autoRepairPass === 'boolean' ? f.autoRepairPass : true,
    rateLimitPerMinute: typeof f.rateLimitPerMinute === 'number' ? f.rateLimitPerMinute : 20,
    allowRegistrations: typeof f.allowRegistrations === 'boolean' ? f.allowRegistrations : true,
    maintenanceMode: typeof f.maintenanceMode === 'boolean' ? f.maintenanceMode : false,
    updatedBy: String(f.updatedBy || ''),
    updatedAt: String(f.updatedAt || res.data.updateTime || new Date().toISOString()),
  };
}

export async function saveSystemConfigToFirestore(
  idToken: string,
  uid: string,
  config: EngineConfigStored & SecuritySettings
): Promise<StoredSystemConfigWithSecurity> {
  await commitWrites(idToken, [
    {
      update: {
        name: docName('systemConfig/global'),
        fields: encodeFields({
          adapter: config.adapter,
          endpoint: config.endpoint,
          modelName: config.modelName,
          systemPrompt: config.systemPrompt,
          maxContextTokens: config.maxContextTokens,
          ragEnabledByDefault: config.ragEnabledByDefault,
          ragTopK: config.ragTopK,
          timeoutMs: config.timeoutMs,
          autoVerifyCode: config.autoVerifyCode,
          autoRepairPass: config.autoRepairPass,
          rateLimitPerMinute: config.rateLimitPerMinute,
          allowRegistrations: config.allowRegistrations,
          maintenanceMode: config.maintenanceMode,
          updatedBy: uid,
        }),
      },
      updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
    },
  ]);
  return (await getSystemConfigFromFirestore(idToken))!;
}

export async function recordAiUsageInFirestore(
  idToken: string,
  params: {
    userId: string;
    userEmail: string;
    adapter: string;
    modelName: string;
    mode: AssistantMode;
    success: boolean;
    latencyMs: number;
  }
): Promise<void> {
  const logId = `log_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const safeLatency = Math.max(0, Math.min(600000, Math.round(params.latencyMs)));
  await commitWrites(idToken, [
    {
      transform: {
        document: docName(`users/${params.userId}`),
        fieldTransforms: [
          { fieldPath: 'requestCount', increment: { integerValue: '1' } },
          { fieldPath: 'lastActiveAt', setToServerValue: 'REQUEST_TIME' },
          { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
        ],
      },
      currentDocument: { exists: true },
    },
    {
      update: {
        name: docName(`usageLogs/${logId}`),
        fields: encodeFields({
          id: logId,
          userId: params.userId,
          userEmail: params.userEmail,
          adapter: params.adapter.slice(0, 40),
          modelName: (params.modelName || 'default').slice(0, 180),
          mode: params.mode,
          success: params.success,
          latencyMs: safeLatency,
        }),
      },
      updateTransforms: [{ fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' }],
      currentDocument: { exists: false },
    },
  ]);
}

export async function listRecentUsageLogsFromFirestore(
  idToken: string
): Promise<AiUsageLogEntry[]> {
  const url = `${firestoreApiBase()}:runQuery`;
  const res = await fsFetch<Array<{ document?: FirestoreDocument }>>(url, idToken, {
    method: 'POST',
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId: 'usageLogs' }],
        orderBy: [{ field: { fieldPath: 'createdAt' }, direction: 'DESCENDING' }],
        limit: 100,
      },
    }),
  });
  if (res.errorText) throw new Error(res.errorText);
  return (res.data || [])
    .filter((row): row is { document: FirestoreDocument } => Boolean(row.document))
    .map((row) => {
      const f = decodeFields(row.document);
      return {
        id: String(f.id || ''),
        userId: String(f.userId || ''),
        userEmail: String(f.userEmail || ''),
        adapter: String(f.adapter || ''),
        modelName: String(f.modelName || ''),
        mode: (String(f.mode || 'general') as AssistantMode),
        success: Boolean(f.success),
        latencyMs: typeof f.latencyMs === 'number' ? f.latencyMs : 0,
        createdAt: String(f.createdAt || row.document.createTime || new Date().toISOString()),
      };
    });
}

// -----------------------------------------------------------------------------
// Private Per-User Conversations in Firestore
// -----------------------------------------------------------------------------
function mapConversationHeader(doc: FirestoreDocument): ConversationSummary {
  const f = decodeFields(doc);
  return {
    id: String(f.id || doc.name.split('/').pop() || ''),
    title: String(f.title || 'New Conversation'),
    mode: (String(f.mode || 'general') as AssistantMode),
    ragEnabled: Boolean(f.ragEnabled),
    messageCount: typeof f.messageCount === 'number' ? f.messageCount : 0,
    lastMessagePreview: String(f.lastMessagePreview || 'Empty thread'),
    createdAt: String(f.createdAt || doc.createTime || new Date().toISOString()),
    updatedAt: String(f.updatedAt || doc.updateTime || new Date().toISOString()),
  };
}

function mapMessageDoc(doc: FirestoreDocument): ChatMessage {
  const f = decodeFields(doc);
  return {
    id: String(f.id || doc.name.split('/').pop() || ''),
    role: String(f.role || 'assistant') as ChatMessage['role'],
    content: String(f.content || ''),
    createdAt: String(f.createdAt || doc.createTime || new Date().toISOString()),
    mode: f.mode ? (String(f.mode) as AssistantMode) : undefined,
    adapter: f.adapter ? (String(f.adapter) as AdapterKind) : undefined,
    modelName: f.modelName ? String(f.modelName) : undefined,
    noticeCode: f.noticeCode ? (String(f.noticeCode) as ChatMessage['noticeCode']) : undefined,
  };
}

export async function listUserConversationsFromFirestore(
  idToken: string,
  ownerId: string
): Promise<ConversationSummary[]> {
  const url = `${firestoreApiBase()}:runQuery`;
  const res = await fsFetch<Array<{ document?: FirestoreDocument }>>(url, idToken, {
    method: 'POST',
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId: 'conversations' }],
        where: {
          fieldFilter: {
            field: { fieldPath: 'ownerId' },
            op: 'EQUAL',
            value: { stringValue: ownerId },
          },
        },
        limit: 50,
      },
    }),
  });
  if (res.errorText) throw new Error(res.errorText);
  return (res.data || [])
    .filter((r): r is { document: FirestoreDocument } => Boolean(r.document))
    .map((r) => mapConversationHeader(r.document))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function createUserConversationInFirestore(
  idToken: string,
  ownerId: string,
  params: { title: string; mode: AssistantMode; ragEnabled: boolean }
): Promise<Conversation> {
  const convId = `conv_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`;
  const title = (params.title || 'New Conversation').trim().slice(0, 120) || 'New Conversation';
  await commitWrites(idToken, [
    {
      update: {
        name: docName(`conversations/${convId}`),
        fields: encodeFields({
          id: convId,
          ownerId,
          title,
          mode: params.mode,
          ragEnabled: params.ragEnabled,
          messageCount: 0,
          lastMessagePreview: 'Empty thread',
        }),
      },
      updateTransforms: [
        { fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' },
        { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
      ],
      currentDocument: { exists: false },
    },
  ]);

  const created = await getUserConversationFromFirestore(idToken, ownerId, convId);
  if (!created) throw new Error('Failed to read created conversation.');
  return created;
}

export async function getUserConversationFromFirestore(
  idToken: string,
  ownerId: string,
  convId: string
): Promise<Conversation | null> {
  const headerRes = await fsFetch<FirestoreDocument>(
    `${firestoreApiBase()}/conversations/${encodeURIComponent(convId)}`,
    idToken
  );
  if (headerRes.status === 404 || !headerRes.data) return null;
  if (headerRes.errorText) throw new Error(headerRes.errorText);

  const summary = mapConversationHeader(headerRes.data);
  const fields = decodeFields(headerRes.data);
  if (String(fields.ownerId || '') !== ownerId) return null;

  const msgQueryUrl = `${firestoreApiBase()}/conversations/${encodeURIComponent(convId)}:runQuery`;
  const msgRes = await fsFetch<Array<{ document?: FirestoreDocument }>>(msgQueryUrl, idToken, {
    method: 'POST',
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId: 'messages' }],
        where: {
          fieldFilter: {
            field: { fieldPath: 'ownerId' },
            op: 'EQUAL',
            value: { stringValue: ownerId },
          },
        },
        limit: 200,
      },
    }),
  });
  if (msgRes.errorText) throw new Error(msgRes.errorText);
  const messages = (msgRes.data || [])
    .filter((r): r is { document: FirestoreDocument } => Boolean(r.document))
    .map((r) => mapMessageDoc(r.document))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));

  return {
    id: summary.id,
    title: summary.title,
    mode: summary.mode,
    ragEnabled: summary.ragEnabled,
    createdAt: summary.createdAt,
    updatedAt: summary.updatedAt,
    messages,
  };
}

export async function updateUserConversationInFirestore(
  idToken: string,
  convId: string,
  patch: {
    title?: string;
    mode?: AssistantMode;
    ragEnabled?: boolean;
    messageCount?: number;
    lastMessagePreview?: string;
  }
): Promise<void> {
  const fieldPaths: string[] = [];
  const rawFields: Record<string, string | boolean | number> = {};
  if (patch.title !== undefined) {
    rawFields.title = patch.title.slice(0, 120) || 'New Conversation';
    fieldPaths.push('title');
  }
  if (patch.mode !== undefined) {
    rawFields.mode = patch.mode;
    fieldPaths.push('mode');
  }
  if (patch.ragEnabled !== undefined) {
    rawFields.ragEnabled = patch.ragEnabled;
    fieldPaths.push('ragEnabled');
  }
  if (patch.messageCount !== undefined) {
    rawFields.messageCount = patch.messageCount;
    fieldPaths.push('messageCount');
  }
  if (patch.lastMessagePreview !== undefined) {
    rawFields.lastMessagePreview = patch.lastMessagePreview.slice(0, 200);
    fieldPaths.push('lastMessagePreview');
  }
  await commitWrites(idToken, [
    {
      update: {
        name: docName(`conversations/${convId}`),
        fields: encodeFields(rawFields),
      },
      updateMask: { fieldPaths },
      updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
      currentDocument: { exists: true },
    },
  ]);
}

export async function appendConversationMessageInFirestore(
  idToken: string,
  ownerId: string,
  convId: string,
  msg: ChatMessage,
  headerPatch: {
    title?: string;
    mode?: AssistantMode;
    ragEnabled?: boolean;
    messageCount: number;
  }
): Promise<void> {
  const preview = msg.content.replace(/\s+/g, ' ').trim().slice(0, 120) || 'Message';
  const msgFields: Record<string, string | undefined> = {
    id: msg.id,
    ownerId,
    role: msg.role,
    content: msg.content.slice(0, 120000),
    mode: msg.mode,
    adapter: msg.adapter,
    modelName: msg.modelName,
    noticeCode: msg.noticeCode,
  };

  const headerRaw: Record<string, string | boolean | number> = {
    messageCount: headerPatch.messageCount,
    lastMessagePreview: preview,
  };
  const headerMask = ['messageCount', 'lastMessagePreview'];
  if (headerPatch.title !== undefined) {
    headerRaw.title = headerPatch.title.slice(0, 120);
    headerMask.push('title');
  }
  if (headerPatch.mode !== undefined) {
    headerRaw.mode = headerPatch.mode;
    headerMask.push('mode');
  }
  if (headerPatch.ragEnabled !== undefined) {
    headerRaw.ragEnabled = headerPatch.ragEnabled;
    headerMask.push('ragEnabled');
  }

  await commitWrites(idToken, [
    {
      update: {
        name: docName(`conversations/${convId}/messages/${msg.id}`),
        fields: encodeFields(msgFields),
      },
      updateTransforms: [{ fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' }],
      currentDocument: { exists: false },
    },
    {
      update: {
        name: docName(`conversations/${convId}`),
        fields: encodeFields(headerRaw),
      },
      updateMask: { fieldPaths: headerMask },
      updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
      currentDocument: { exists: true },
    },
  ]);
}

export async function deleteConversationMessagesFromFirestore(
  idToken: string,
  convId: string,
  messageIds: string[]
): Promise<void> {
  if (messageIds.length === 0) return;
  await commitWrites(
    idToken,
    messageIds.map((id) => ({
      delete: docName(`conversations/${convId}/messages/${id}`),
    }))
  );
}

export async function deleteUserConversationFromFirestore(
  idToken: string,
  ownerId: string,
  convId: string
): Promise<boolean> {
  const existing = await getUserConversationFromFirestore(idToken, ownerId, convId);
  if (!existing) return false;
  const writes: unknown[] = existing.messages.map((m) => ({
    delete: docName(`conversations/${convId}/messages/${m.id}`),
  }));
  writes.push({ delete: docName(`conversations/${convId}`) });
  await commitWrites(idToken, writes);
  return true;
}

// -----------------------------------------------------------------------------
// Private Per-User Smart Memory Persistence in Firestore
// -----------------------------------------------------------------------------
function mapMemoryDoc(doc: FirestoreDocument): UserMemory {
  const f = decodeFields(doc);
  const rawKeywords = String(f.keywords || '').trim();
  return {
    id: String(f.id || doc.name.split('/').pop() || ''),
    ownerId: String(f.ownerId || ''),
    content: String(f.content || ''),
    category: (String(f.category || 'fact') as MemoryCategory),
    source: (String(f.source || 'manual') as MemorySource),
    keywords: rawKeywords ? rawKeywords.split(',').map((k) => k.trim()).filter(Boolean) : [],
    createdAt: String(f.createdAt || doc.createTime || new Date().toISOString()),
    updatedAt: String(f.updatedAt || doc.updateTime || new Date().toISOString()),
  };
}

export async function getUserMemorySettingsFromFirestore(
  idToken: string,
  ownerId: string
): Promise<UserMemorySettings> {
  const res = await fsFetch<FirestoreDocument>(
    `${firestoreApiBase()}/userSettings/${encodeURIComponent(ownerId)}`,
    idToken
  );
  if (res.status === 404 || !res.data) {
    return { memoryEnabled: true, updatedAt: '' };
  }
  if (res.errorText) throw new Error(res.errorText);
  const f = decodeFields(res.data);
  return {
    memoryEnabled: typeof f.memoryEnabled === 'boolean' ? f.memoryEnabled : true,
    updatedAt: String(f.updatedAt || res.data.updateTime || ''),
  };
}

export async function saveUserMemorySettingsInFirestore(
  idToken: string,
  ownerId: string,
  memoryEnabled: boolean
): Promise<UserMemorySettings> {
  const existing = await fsFetch<FirestoreDocument>(
    `${firestoreApiBase()}/userSettings/${encodeURIComponent(ownerId)}`,
    idToken
  );

  if (existing.status === 404 || !existing.data) {
    await commitWrites(idToken, [
      {
        update: {
          name: docName(`userSettings/${ownerId}`),
          fields: encodeFields({
            ownerId,
            memoryEnabled,
          }),
        },
        updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
        currentDocument: { exists: false },
      },
    ]);
  } else {
    await commitWrites(idToken, [
      {
        update: {
          name: docName(`userSettings/${ownerId}`),
          fields: encodeFields({
            memoryEnabled,
          }),
        },
        updateMask: { fieldPaths: ['memoryEnabled'] },
        updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
        currentDocument: { exists: true },
      },
    ]);
  }
  return getUserMemorySettingsFromFirestore(idToken, ownerId);
}

export async function listUserMemoriesFromFirestore(
  idToken: string,
  ownerId: string
): Promise<UserMemory[]> {
  const url = `${firestoreApiBase()}/users/${encodeURIComponent(ownerId)}:runQuery`;
  const res = await fsFetch<Array<{ document?: FirestoreDocument }>>(url, idToken, {
    method: 'POST',
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId: 'memories' }],
        where: {
          fieldFilter: {
            field: { fieldPath: 'ownerId' },
            op: 'EQUAL',
            value: { stringValue: ownerId },
          },
        },
        limit: 150,
      },
    }),
  });
  if (res.errorText) throw new Error(res.errorText);
  return (res.data || [])
    .filter((r): r is { document: FirestoreDocument } => Boolean(r.document))
    .map((r) => mapMemoryDoc(r.document))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function getUserMemoryByIdFromFirestore(
  idToken: string,
  ownerId: string,
  memoryId: string
): Promise<UserMemory | null> {
  const res = await fsFetch<FirestoreDocument>(
    `${firestoreApiBase()}/users/${encodeURIComponent(ownerId)}/memories/${encodeURIComponent(memoryId)}`,
    idToken
  );
  if (res.status === 404 || !res.data) return null;
  if (res.errorText) throw new Error(res.errorText);
  const mem = mapMemoryDoc(res.data);
  return mem.ownerId === ownerId ? mem : null;
}

export async function createUserMemoryInFirestore(
  idToken: string,
  ownerId: string,
  params: {
    content: string;
    category: MemoryCategory;
    source: MemorySource;
    keywords: string[];
  }
): Promise<UserMemory> {
  const memoryId = `mem_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const keywordsStr = params.keywords.join(',').slice(0, 300);
  await commitWrites(idToken, [
    {
      update: {
        name: docName(`users/${ownerId}/memories/${memoryId}`),
        fields: encodeFields({
          id: memoryId,
          ownerId,
          content: params.content.slice(0, 500),
          category: params.category,
          source: params.source,
          keywords: keywordsStr,
        }),
      },
      updateTransforms: [
        { fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' },
        { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
      ],
      currentDocument: { exists: false },
    },
  ]);

  const created = await getUserMemoryByIdFromFirestore(idToken, ownerId, memoryId);
  if (!created) throw new Error('Failed to load saved memory.');
  return created;
}

export async function updateUserMemoryInFirestore(
  idToken: string,
  ownerId: string,
  memoryId: string,
  patch: {
    content?: string;
    category?: MemoryCategory;
    source?: MemorySource;
    keywords?: string[];
  }
): Promise<UserMemory | null> {
  const existing = await getUserMemoryByIdFromFirestore(idToken, ownerId, memoryId);
  if (!existing) return null;

  const fieldPaths: string[] = [];
  const rawFields: Record<string, string> = {};
  if (patch.content !== undefined) {
    rawFields.content = patch.content.slice(0, 500);
    fieldPaths.push('content');
  }
  if (patch.category !== undefined) {
    rawFields.category = patch.category;
    fieldPaths.push('category');
  }
  if (patch.source !== undefined) {
    rawFields.source = patch.source;
    fieldPaths.push('source');
  }
  if (patch.keywords !== undefined) {
    rawFields.keywords = patch.keywords.join(',').slice(0, 300);
    fieldPaths.push('keywords');
  }
  if (fieldPaths.length === 0) return existing;

  await commitWrites(idToken, [
    {
      update: {
        name: docName(`users/${ownerId}/memories/${memoryId}`),
        fields: encodeFields(rawFields),
      },
      updateMask: { fieldPaths },
      updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
      currentDocument: { exists: true },
    },
  ]);

  return getUserMemoryByIdFromFirestore(idToken, ownerId, memoryId);
}

export async function deleteUserMemoryInFirestore(
  idToken: string,
  ownerId: string,
  memoryId: string
): Promise<boolean> {
  const existing = await getUserMemoryByIdFromFirestore(idToken, ownerId, memoryId);
  if (!existing) return false;
  await commitWrites(idToken, [
    {
      delete: docName(`users/${ownerId}/memories/${memoryId}`),
    },
  ]);
  return true;
}

export async function clearAllUserMemoriesInFirestore(
  idToken: string,
  ownerId: string
): Promise<number> {
  const list = await listUserMemoriesFromFirestore(idToken, ownerId);
  if (list.length === 0) return 0;
  for (let i = 0; i < list.length; i += 400) {
    const chunk = list.slice(i, i + 400);
    await commitWrites(
      idToken,
      chunk.map((m) => ({
        delete: docName(`users/${ownerId}/memories/${m.id}`),
      }))
    );
  }
  return list.length;
}

