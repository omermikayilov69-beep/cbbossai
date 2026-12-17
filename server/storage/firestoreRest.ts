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

const FIRESTORE_TIMEOUT_MS = 8500;
const MAX_TRANSIENT_RETRIES = 2; // Max 3 total attempts; never infinite
const BASE_BACKOFF_MS = 350;
const MAX_BACKOFF_MS = 2000;
const PROFILE_CACHE_TTL_MS = 120_000; // 2 minutes per warm instance
const CONFIG_CACHE_TTL_MS = 180_000; // 3 minutes per warm instance
const MEMORY_SETTINGS_CACHE_TTL_MS = 120_000;
const LOGIN_LAST_ACTIVE_WRITE_INTERVAL_MS = 60 * 60 * 1000; // 60 minutes

export class FirestoreRestError extends Error {
  readonly status: number;
  readonly firestoreStatus: string;
  readonly code: string;
  readonly operation: string;

  constructor(options: {
    message: string;
    status: number;
    firestoreStatus?: string;
    operation: string;
  }) {
    super(options.message);
    this.name = 'FirestoreRestError';
    this.status = options.status;
    this.firestoreStatus = options.firestoreStatus || `HTTP_${options.status}`;
    this.operation = options.operation;
    const normalized = this.firestoreStatus.toLowerCase().replace(/_/g, '-');
    this.code = `firestore/${normalized}`;
  }
}

const userProfileCache = new Map<string, { profile: AuthUserProfile; cachedAt: number }>();
let systemConfigCache:
  | { config: StoredSystemConfigWithSecurity | null; cachedAt: number }
  | null = null;
const memorySettingsCache = new Map<string, { settings: UserMemorySettings; cachedAt: number }>();

export function invalidateUserProfileCache(uid: string): void {
  userProfileCache.delete(uid);
}

function throwFirestoreError(
  res: { status: number; firestoreStatus?: string; errorText?: string },
  operation: string
): never {
  throw new FirestoreRestError({
    message: res.errorText || `Firestore error (HTTP ${res.status})`,
    status: res.status,
    firestoreStatus: res.firestoreStatus,
    operation,
  });
}

function computeRetryDelayMs(attempt: number, retryAfterHeader: string | null): number {
  if (retryAfterHeader) {
    const asSeconds = Number(retryAfterHeader);
    if (Number.isFinite(asSeconds) && asSeconds >= 0) {
      return Math.min(Math.max(100, Math.round(asSeconds * 1000)), MAX_BACKOFF_MS);
    }
  }
  const jitter = Math.floor(Math.random() * 140);
  return Math.min(BASE_BACKOFF_MS * Math.pow(2, attempt) + jitter, MAX_BACKOFF_MS);
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fsFetch<T>(
  url: string,
  idToken: string,
  init?: RequestInit & { operation?: string; timeoutMs?: number }
): Promise<{ status: number; firestoreStatus?: string; data: T | null; errorText?: string }> {
  const timeoutMs = init?.timeoutMs ?? FIRESTORE_TIMEOUT_MS;
  const operation = init?.operation || 'fsFetch';

  for (let attempt = 0; attempt <= MAX_TRANSIENT_RETRIES; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    let res: Response;
    try {
      res = await fetch(url, {
        ...init,
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${idToken}`,
          'Content-Type': 'application/json',
          ...(init?.headers ?? {}),
        },
      });
    } catch (err) {
      clearTimeout(timer);
      if (err instanceof Error && err.name === 'AbortError') {
        throw new FirestoreRestError({
          message: `Firestore request timed out after ${timeoutMs}ms (${operation}).`,
          status: 504,
          firestoreStatus: 'DEADLINE_EXCEEDED',
          operation,
        });
      }
      if (attempt < MAX_TRANSIENT_RETRIES) {
        await sleepMs(computeRetryDelayMs(attempt, null));
        continue;
      }
      throw new FirestoreRestError({
        message: err instanceof Error ? err.message : 'Firestore network request failed.',
        status: 503,
        firestoreStatus: 'UNAVAILABLE',
        operation,
      });
    } finally {
      clearTimeout(timer);
    }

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
      const errObj = (json as { error?: { message?: string; status?: string } } | null)?.error;
      const errMsg = errObj?.message || text || `Firestore HTTP ${res.status}`;
      const fsStatus =
        errObj?.status ||
        (res.status === 429
          ? 'RESOURCE_EXHAUSTED'
          : res.status === 403
            ? 'PERMISSION_DENIED'
            : res.status === 401
              ? 'UNAUTHENTICATED'
              : `HTTP_${res.status}`);

      // Retry only transient 429 / 503 responses with strict retry limit & exponential backoff
      const isTransientQuotaOrUnavailable = res.status === 429 || res.status === 503;
      if (isTransientQuotaOrUnavailable && attempt < MAX_TRANSIENT_RETRIES) {
        await sleepMs(computeRetryDelayMs(attempt, res.headers.get('retry-after')));
        continue;
      }

      return { status: res.status, firestoreStatus: fsStatus, data: json, errorText: errMsg };
    }

    return { status: res.status, data: json };
  }

  throw new FirestoreRestError({
    message: `Firestore request failed after ${MAX_TRANSIENT_RETRIES + 1} attempts (${operation}).`,
    status: 503,
    firestoreStatus: 'UNAVAILABLE',
    operation,
  });
}

async function commitWrites(idToken: string, writes: unknown[], operation = 'commitWrites'): Promise<void> {
  const root = `https://firestore.googleapis.com/v1/projects/${getFirebaseRuntimeConfig().projectId}/databases/${getFirebaseRuntimeConfig().firestoreDatabaseId}/documents:commit`;
  const res = await fsFetch(root, idToken, {
    method: 'POST',
    body: JSON.stringify({ writes }),
    operation,
    timeoutMs: 10000,
  });
  if (res.errorText) {
    throwFirestoreError(res, operation);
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
  uid: string,
  options?: { bypassCache?: boolean }
): Promise<AuthUserProfile | null> {
  if (!options?.bypassCache) {
    const cached = userProfileCache.get(uid);
    if (cached && Date.now() - cached.cachedAt < PROFILE_CACHE_TTL_MS) {
      return cached.profile;
    }
  }

  const res = await fsFetch<FirestoreDocument>(
    `${firestoreApiBase()}/users/${encodeURIComponent(uid)}`,
    idToken,
    { operation: 'getUserProfileDoc' }
  );
  if (res.status === 404 || !res.data) return null;
  if (res.errorText) {
    throw new FirestoreRestError({
      message: res.errorText,
      status: res.status,
      firestoreStatus: res.firestoreStatus,
      operation: 'getUserProfileDoc',
    });
  }
  const profile = mapUserDoc(res.data);
  userProfileCache.set(uid, { profile, cachedAt: Date.now() });
  return profile;
}

export async function syncUserProfileOnLogin(
  verified: VerifiedFirebaseToken,
  allowRegistrations: boolean
): Promise<AuthUserProfile> {
  const existing = await getUserProfileDoc(verified.idToken, verified.uid);
  const superAdmin = isSuperAdminEmail(verified.email);
  const nowIso = new Date().toISOString();

  if (!existing) {
    if (!superAdmin && !allowRegistrations) {
      throw new Error('New registrations are currently disabled by the Super Admin.');
    }
    const role: UserRole = superAdmin ? 'super_admin' : 'user';
    await commitWrites(
      verified.idToken,
      [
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
      ],
      'syncUserProfileOnLogin.create'
    );

    const created: AuthUserProfile = {
      uid: verified.uid,
      email: verified.email,
      displayName: verified.displayName,
      photoURL: verified.photoURL,
      role,
      banned: false,
      requestCount: 0,
      isSuperAdmin: superAdmin,
      createdAt: nowIso,
      updatedAt: nowIso,
      lastActiveAt: nowIso,
    };
    userProfileCache.set(verified.uid, { profile: created, cachedAt: Date.now() });
    return created;
  }

  const lastActiveMs = Date.parse(existing.lastActiveAt || '');
  const metadataChanged =
    existing.displayName !== verified.displayName || existing.photoURL !== verified.photoURL;
  const shouldTouchLastActive =
    Number.isNaN(lastActiveMs) || Date.now() - lastActiveMs > LOGIN_LAST_ACTIVE_WRITE_INTERVAL_MS;

  if (!metadataChanged && !shouldTouchLastActive) {
    userProfileCache.set(verified.uid, { profile: existing, cachedAt: Date.now() });
    return existing;
  }

  try {
    await commitWrites(
      verified.idToken,
      [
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
      ],
      'syncUserProfileOnLogin.update'
    );
  } catch (err) {
    // Non-critical login timestamp update should not block an already-verified existing user if Firestore quota is tight
    if (err instanceof FirestoreRestError && err.code === 'firestore/resource-exhausted') {
      userProfileCache.set(verified.uid, { profile: existing, cachedAt: Date.now() });
      return existing;
    }
    throw err;
  }

  const updated: AuthUserProfile = {
    ...existing,
    displayName: verified.displayName,
    photoURL: verified.photoURL,
    updatedAt: nowIso,
    lastActiveAt: nowIso,
  };
  userProfileCache.set(verified.uid, { profile: updated, cachedAt: Date.now() });
  return updated;
}

export async function listAllUsersFromFirestore(idToken: string): Promise<AuthUserProfile[]> {
  const url = `${firestoreApiBase()}:runQuery`;
  const res = await fsFetch<Array<{ document?: FirestoreDocument }>>(url, idToken, {
    method: 'POST',
    operation: 'listAllUsersFromFirestore',
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId: 'users' }],
        orderBy: [{ field: { fieldPath: 'createdAt' }, direction: 'DESCENDING' }],
        limit: 200,
      },
    }),
  });
  if (res.errorText) throwFirestoreError(res, 'listAllUsersFromFirestore');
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

  userProfileCache.delete(targetUid);
  const updated = await getUserProfileDoc(idToken, targetUid, { bypassCache: true });
  if (!updated) throw new Error('User not found after update.');
  return updated;
}

export interface StoredSystemConfigWithSecurity extends EngineConfigStored, SecuritySettings {
  updatedBy: string;
}

export async function getSystemConfigFromFirestore(
  idToken: string,
  options?: { bypassCache?: boolean }
): Promise<StoredSystemConfigWithSecurity | null> {
  if (!options?.bypassCache && systemConfigCache) {
    if (Date.now() - systemConfigCache.cachedAt < CONFIG_CACHE_TTL_MS) {
      return systemConfigCache.config;
    }
  }

  const res = await fsFetch<FirestoreDocument>(
    `${firestoreApiBase()}/systemConfig/global`,
    idToken,
    { operation: 'getSystemConfigFromFirestore' }
  );
  if (res.status === 404 || !res.data) {
    systemConfigCache = { config: null, cachedAt: Date.now() };
    return null;
  }
  if (res.errorText) {
    throwFirestoreError(res, 'getSystemConfigFromFirestore');
  }
  const f = decodeFields(res.data);
  const config: StoredSystemConfigWithSecurity = {
    adapter: String(f.adapter || 'openrouter_free') as AdapterKind,
    endpoint: String(f.endpoint || 'https://openrouter.ai/api/v1'),
    modelName: String(f.modelName || 'nvidia/nemotron-3.5-lightning:free'),
    groqFallbackEnabled:
      typeof f.groqFallbackEnabled === 'boolean' ? f.groqFallbackEnabled : true,
    groqModelName: typeof f.groqModelName === 'string' ? f.groqModelName.trim() : '',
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
  systemConfigCache = { config, cachedAt: Date.now() };
  return config;
}

export async function saveSystemConfigToFirestore(
  idToken: string,
  uid: string,
  config: EngineConfigStored & SecuritySettings
): Promise<StoredSystemConfigWithSecurity> {
  await commitWrites(
    idToken,
    [
      {
        update: {
          name: docName('systemConfig/global'),
          fields: encodeFields({
            adapter: config.adapter,
            endpoint: config.endpoint,
            modelName: config.modelName,
            groqFallbackEnabled: config.groqFallbackEnabled !== false,
            groqModelName: (config.groqModelName ?? '').trim(),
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
    ],
    'saveSystemConfigToFirestore'
  );
  const saved: StoredSystemConfigWithSecurity = {
    ...config,
    groqFallbackEnabled: config.groqFallbackEnabled !== false,
    groqModelName: (config.groqModelName ?? '').trim(),
    updatedBy: uid,
    updatedAt: new Date().toISOString(),
  };
  systemConfigCache = { config: saved, cachedAt: Date.now() };
  return saved;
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
  await commitWrites(
    idToken,
    [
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
    ],
    'recordAiUsageInFirestore'
  );

  // Update warm profile cache in place to avoid forcing a redundant read on the next request
  const cached = userProfileCache.get(params.userId);
  if (cached) {
    const nowIso = new Date().toISOString();
    userProfileCache.set(params.userId, {
      profile: {
        ...cached.profile,
        requestCount: cached.profile.requestCount + 1,
        lastActiveAt: nowIso,
        updatedAt: nowIso,
      },
      cachedAt: cached.cachedAt,
    });
  }
}

export async function listRecentUsageLogsFromFirestore(
  idToken: string
): Promise<AiUsageLogEntry[]> {
  const url = `${firestoreApiBase()}:runQuery`;
  const res = await fsFetch<Array<{ document?: FirestoreDocument }>>(url, idToken, {
    method: 'POST',
    operation: 'listRecentUsageLogsFromFirestore',
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId: 'usageLogs' }],
        orderBy: [{ field: { fieldPath: 'createdAt' }, direction: 'DESCENDING' }],
        limit: 100,
      },
    }),
  });
  if (res.errorText) throwFirestoreError(res, 'listRecentUsageLogsFromFirestore');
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
    operation: 'listUserConversationsFromFirestore',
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
  if (res.errorText) throwFirestoreError(res, 'listUserConversationsFromFirestore');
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
  const nowIso = new Date().toISOString();
  await commitWrites(
    idToken,
    [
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
    ],
    'createUserConversationInFirestore'
  );

  return {
    id: convId,
    title,
    mode: params.mode,
    ragEnabled: params.ragEnabled,
    createdAt: nowIso,
    updatedAt: nowIso,
    messages: [],
  };
}

export async function getUserConversationFromFirestore(
  idToken: string,
  ownerId: string,
  convId: string
): Promise<Conversation | null> {
  const headerRes = await fsFetch<FirestoreDocument>(
    `${firestoreApiBase()}/conversations/${encodeURIComponent(convId)}`,
    idToken,
    { operation: 'getUserConversationFromFirestore.header' }
  );
  if (headerRes.status === 404 || !headerRes.data) return null;
  if (headerRes.errorText) throwFirestoreError(headerRes, 'getUserConversationFromFirestore.header');

  const summary = mapConversationHeader(headerRes.data);
  const fields = decodeFields(headerRes.data);
  if (String(fields.ownerId || '') !== ownerId) return null;

  const msgQueryUrl = `${firestoreApiBase()}/conversations/${encodeURIComponent(convId)}:runQuery`;
  const msgRes = await fsFetch<Array<{ document?: FirestoreDocument }>>(msgQueryUrl, idToken, {
    method: 'POST',
    operation: 'getUserConversationFromFirestore.messages',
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
  if (msgRes.errorText) throwFirestoreError(msgRes, 'getUserConversationFromFirestore.messages');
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
  ownerId: string,
  options?: { bypassCache?: boolean }
): Promise<UserMemorySettings> {
  if (!options?.bypassCache) {
    const cached = memorySettingsCache.get(ownerId);
    if (cached && Date.now() - cached.cachedAt < MEMORY_SETTINGS_CACHE_TTL_MS) {
      return cached.settings;
    }
  }

  const res = await fsFetch<FirestoreDocument>(
    `${firestoreApiBase()}/userSettings/${encodeURIComponent(ownerId)}`,
    idToken,
    { operation: 'getUserMemorySettingsFromFirestore' }
  );
  if (res.status === 404 || !res.data) {
    const defaults = { memoryEnabled: true, updatedAt: '' };
    memorySettingsCache.set(ownerId, { settings: defaults, cachedAt: Date.now() });
    return defaults;
  }
  if (res.errorText) {
    throw new FirestoreRestError({
      message: res.errorText,
      status: res.status,
      firestoreStatus: res.firestoreStatus,
      operation: 'getUserMemorySettingsFromFirestore',
    });
  }
  const f = decodeFields(res.data);
  const settings = {
    memoryEnabled: typeof f.memoryEnabled === 'boolean' ? f.memoryEnabled : true,
    updatedAt: String(f.updatedAt || res.data.updateTime || ''),
  };
  memorySettingsCache.set(ownerId, { settings, cachedAt: Date.now() });
  return settings;
}

export async function saveUserMemorySettingsInFirestore(
  idToken: string,
  ownerId: string,
  memoryEnabled: boolean
): Promise<UserMemorySettings> {
  await commitWrites(
    idToken,
    [
      {
        update: {
          name: docName(`userSettings/${ownerId}`),
          fields: encodeFields({
            ownerId,
            memoryEnabled,
          }),
        },
        updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
      },
    ],
    'saveUserMemorySettingsInFirestore'
  );
  const saved: UserMemorySettings = {
    memoryEnabled,
    updatedAt: new Date().toISOString(),
  };
  memorySettingsCache.set(ownerId, { settings: saved, cachedAt: Date.now() });
  return saved;
}

export async function listUserMemoriesFromFirestore(
  idToken: string,
  ownerId: string
): Promise<UserMemory[]> {
  const url = `${firestoreApiBase()}/users/${encodeURIComponent(ownerId)}:runQuery`;
  const res = await fsFetch<Array<{ document?: FirestoreDocument }>>(url, idToken, {
    method: 'POST',
    operation: 'listUserMemoriesFromFirestore',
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
  if (res.errorText) throwFirestoreError(res, 'listUserMemoriesFromFirestore');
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
    idToken,
    { operation: 'getUserMemoryByIdFromFirestore' }
  );
  if (res.status === 404 || !res.data) return null;
  if (res.errorText) throwFirestoreError(res, 'getUserMemoryByIdFromFirestore');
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
  const content = params.content.slice(0, 500);
  const keywordsStr = params.keywords.join(',').slice(0, 300);
  const nowIso = new Date().toISOString();

  await commitWrites(
    idToken,
    [
      {
        update: {
          name: docName(`users/${ownerId}/memories/${memoryId}`),
          fields: encodeFields({
            id: memoryId,
            ownerId,
            content,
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
    ],
    'createUserMemoryInFirestore'
  );

  return {
    id: memoryId,
    ownerId,
    content,
    category: params.category,
    source: params.source,
    keywords: keywordsStr ? keywordsStr.split(',').map((k) => k.trim()).filter(Boolean) : [],
    createdAt: nowIso,
    updatedAt: nowIso,
  };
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
  if (patch.content !== undefined && patch.content.slice(0, 500) !== existing.content) {
    rawFields.content = patch.content.slice(0, 500);
    fieldPaths.push('content');
  }
  if (patch.category !== undefined && patch.category !== existing.category) {
    rawFields.category = patch.category;
    fieldPaths.push('category');
  }
  if (patch.source !== undefined && patch.source !== existing.source) {
    rawFields.source = patch.source;
    fieldPaths.push('source');
  }
  if (patch.keywords !== undefined) {
    const nextKw = patch.keywords.join(',').slice(0, 300);
    if (nextKw !== existing.keywords.join(',').slice(0, 300)) {
      rawFields.keywords = nextKw;
      fieldPaths.push('keywords');
    }
  }
  if (fieldPaths.length === 0) return existing;

  await commitWrites(
    idToken,
    [
      {
        update: {
          name: docName(`users/${ownerId}/memories/${memoryId}`),
          fields: encodeFields(rawFields),
        },
        updateMask: { fieldPaths },
        updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
        currentDocument: { exists: true },
      },
    ],
    'updateUserMemoryInFirestore'
  );

  return {
    ...existing,
    ...(rawFields.content !== undefined ? { content: rawFields.content } : {}),
    ...(rawFields.category !== undefined ? { category: rawFields.category as MemoryCategory } : {}),
    ...(rawFields.source !== undefined ? { source: rawFields.source as MemorySource } : {}),
    ...(rawFields.keywords !== undefined
      ? { keywords: rawFields.keywords.split(',').map((k) => k.trim()).filter(Boolean) }
      : {}),
    updatedAt: new Date().toISOString(),
  };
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

