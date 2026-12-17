import type {
  AdapterKind,
  AdminOverviewResponse,
  AssistantMode,
  AuthUserProfile,
  ChatMessage,
  CodeAnalysisResult,
  CodeAutoFixResult,
  Conversation,
  ConversationSummary,
  DatasetFormat,
  EngineHealthResult,
  EngineProvidersOverview,
  JsonlValidationResult,
  KnowledgeDocument,
  KnowledgeDomain,
  LuauAuditResult,
  MemoryCategory,
  MessageAttachment,
  MessageCodeVerification,
  ProjectScaffold,
  ProviderConnectionStatus,
  RetrievedChunk,
  RobloxTemplate,
  SystemConfigPublic,
  TrainingConfig,
  TrainingSample,
  UserMemory,
  WorkspaceFile,
} from '../shared/types';
import { getFreshIdToken } from './firebase';

export interface ApiErrorDiagnostics {
  projectId?: string | null;
  firestoreDatabaseId?: string | null;
  configSource?: string;
  hasServiceAccountEnv?: boolean;
  serviceAccountProjectMatch?: boolean | null;
}

export class ApiRequestError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly stage?: string;
  readonly upstreamStatus?: number;
  readonly operation?: string;
  readonly diagnostics?: ApiErrorDiagnostics;

  constructor(
    message: string,
    options: {
      status: number;
      code?: string;
      stage?: string;
      upstreamStatus?: number;
      operation?: string;
      diagnostics?: ApiErrorDiagnostics;
    }
  ) {
    super(message);
    this.name = 'ApiRequestError';
    this.status = options.status;
    this.code = options.code;
    this.stage = options.stage;
    this.upstreamStatus = options.upstreamStatus;
    this.operation = options.operation;
    this.diagnostics = options.diagnostics;
  }
}

async function buildAuthHeaders(extra?: HeadersInit): Promise<Headers> {
  const headers = new Headers(extra);
  if (!headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  headers.set('X-Requested-With', 'XMLHttpRequest');
  const token = await getFreshIdToken().catch(() => null);
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  return headers;
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const headers = await buildAuthHeaders(init?.headers);
  const res = await fetch(url, {
    ...init,
    credentials: 'include',
    headers,
  });
  const data = (await res.json().catch(() => ({}))) as {
    error?: unknown;
    code?: unknown;
    stage?: unknown;
    upstreamStatus?: unknown;
    operation?: unknown;
    diagnostics?: ApiErrorDiagnostics;
  };
  if (!res.ok) {
    const msg =
      typeof data.error === 'string'
        ? data.error
        : `Request failed (HTTP ${res.status})`;
    throw new ApiRequestError(msg, {
      status: res.status,
      code: typeof data.code === 'string' ? data.code : undefined,
      stage: typeof data.stage === 'string' ? data.stage : undefined,
      upstreamStatus: typeof data.upstreamStatus === 'number' ? data.upstreamStatus : undefined,
      operation: typeof data.operation === 'string' ? data.operation : undefined,
      diagnostics: data.diagnostics,
    });
  }
  return data as T;
}

export interface AdapterMetadata {
  kind: AdapterKind;
  label: string;
  hosting: string;
  defaultEndpoint: string;
  defaultModel: string;
  recommendedModels: string[];
  protocol: string;
  envVarName: string;
  tokenUrl: string;
  hasApiKey?: boolean;
  description: string;
}

export interface SystemStatus {
  brand: string;
  independent: boolean;
  externalHostedApis: boolean;
  engine: SystemConfigPublic;
  user?: AuthUserProfile;
  memoryEnabled?: boolean;
  counts: {
    conversations: number;
    memories?: number;
    knowledgeDocs: number;
    knowledgeChunks: number;
    workspaceFiles: number;
    trainingSamples: number;
  };
}

export interface TrainingStateResponse {
  config: TrainingConfig;
  samples: TrainingSample[];
  scripts: {
    peftPython: string;
    axolotlYaml: string;
    nativeServerPython: string;
  };
}

export const api = {
  // Authentication & Session
  getAuthConfig: () =>
    requestJson<{ brand: string; authRequired: boolean; provider: string }>('/api/auth/config'),
  createSession: (idToken: string) =>
    requestJson<{ user: AuthUserProfile }>('/api/auth/session', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({ idToken }),
    }),
  getMe: () => requestJson<{ user: AuthUserProfile }>('/api/auth/me'),
  logout: () => requestJson<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),

  // System Status
  getStatus: () => requestJson<SystemStatus>('/api/status'),

  // Admin & Super Admin
  getAdminOverview: () => requestJson<AdminOverviewResponse>('/api/admin/overview'),
  setUserBan: (uid: string, banned: boolean) =>
    requestJson<{ user: AuthUserProfile }>(`/api/admin/users/${encodeURIComponent(uid)}/ban`, {
      method: 'PATCH',
      body: JSON.stringify({ banned }),
    }),
  setUserRole: (uid: string, role: 'admin' | 'user') =>
    requestJson<{ user: AuthUserProfile }>(`/api/admin/users/${encodeURIComponent(uid)}/role`, {
      method: 'PATCH',
      body: JSON.stringify({ role }),
    }),
  saveAdminConfig: (payload: {
    adapter: AdapterKind;
    endpoint: string;
    modelName: string;
    groqFallbackEnabled?: boolean;
    groqModelName?: string;
    systemPrompt: string;
    maxContextTokens: number;
    ragEnabledByDefault: boolean;
    ragTopK: number;
    timeoutMs: number;
    autoVerifyCode?: boolean;
    autoRepairPass?: boolean;
    rateLimitPerMinute?: number;
    allowRegistrations?: boolean;
    maintenanceMode?: boolean;
  }) =>
    requestJson<{ systemConfig: SystemConfigPublic }>('/api/admin/config', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  testAdminEngine: (override?: {
    adapter?: AdapterKind;
    endpoint?: string;
    modelName?: string;
  }) =>
    requestJson<EngineHealthResult>('/api/admin/engine/test', {
      method: 'POST',
      body: JSON.stringify(override ?? {}),
    }),

  // Engine
  getAdapters: () => requestJson<{ adapters: AdapterMetadata[] }>('/api/engine/adapters'),
  getEngineConfig: () => requestJson<{ config: SystemConfigPublic }>('/api/engine/config'),
  saveEngineConfig: (payload: {
    adapter: AdapterKind;
    endpoint: string;
    modelName: string;
    groqFallbackEnabled?: boolean;
    groqModelName?: string;
    systemPrompt: string;
    maxContextTokens: number;
    ragEnabledByDefault: boolean;
    ragTopK: number;
    timeoutMs: number;
    autoVerifyCode?: boolean;
    autoRepairPass?: boolean;
  }) =>
    requestJson<{ config: SystemConfigPublic }>('/api/engine/config', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  checkEngineHealth: (override?: {
    adapter?: AdapterKind;
    endpoint?: string;
    modelName?: string;
    force?: boolean;
  }) =>
    requestJson<EngineHealthResult>('/api/engine/health', {
      method: 'POST',
      body: JSON.stringify(override ?? {}),
    }),
  getProviders: () =>
    requestJson<{ providers: EngineProvidersOverview }>('/api/engine/providers'),
  testProvider: (payload: {
    provider: 'openrouter' | 'groq' | 'all';
    openrouterEndpoint?: string;
    openrouterModel?: string;
    groqModel?: string;
    force?: boolean;
  }) =>
    requestJson<{ providers: EngineProvidersOverview; tested: ProviderConnectionStatus }>(
      '/api/engine/providers/test',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  // Conversations
  listConversations: () =>
    requestJson<{ conversations: ConversationSummary[] }>('/api/conversations'),
  createConversation: (payload?: {
    title?: string;
    mode?: AssistantMode;
    ragEnabled?: boolean;
  }) =>
    requestJson<{ conversation: Conversation }>('/api/conversations', {
      method: 'POST',
      body: JSON.stringify(payload ?? {}),
    }),
  getConversation: (id: string) =>
    requestJson<{ conversation: Conversation }>(`/api/conversations/${encodeURIComponent(id)}`),
  updateConversation: (
    id: string,
    payload: { title?: string; mode?: AssistantMode; ragEnabled?: boolean }
  ) =>
    requestJson<{ conversation: Conversation }>(`/api/conversations/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  deleteConversation: (id: string) =>
    requestJson<{ ok: boolean }>(`/api/conversations/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  // Smart Memory (Firestore Per-User)
  getMemories: () =>
    requestJson<{ memoryEnabled: boolean; updatedAt: string; memories: UserMemory[] }>(
      '/api/memories'
    ),
  setMemoryEnabled: (memoryEnabled: boolean) =>
    requestJson<{ memoryEnabled: boolean; updatedAt: string }>('/api/memories/settings', {
      method: 'PATCH',
      body: JSON.stringify({ memoryEnabled }),
    }),
  addMemory: (payload: { content: string; category?: MemoryCategory }) =>
    requestJson<{ memory: UserMemory }>('/api/memories', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateMemory: (id: string, payload: { content?: string; category?: MemoryCategory }) =>
    requestJson<{ memory: UserMemory }>(`/api/memories/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  deleteMemory: (id: string) =>
    requestJson<{ ok: boolean }>(`/api/memories/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  clearAllMemories: () =>
    requestJson<{ ok: boolean; deleted: number }>('/api/memories', {
      method: 'DELETE',
    }),

  // Non-streaming chat completion (supports automatic OpenRouter -> Groq fallback)
  completeChat: (payload: {
    conversationId: string;
    message: string;
    mode?: AssistantMode;
    ragEnabled?: boolean;
    attachments?: MessageAttachment[];
    regenerate?: boolean;
  }) =>
    requestJson<{
      message: ChatMessage;
      conversation: Conversation;
      savedMemories?: UserMemory[];
      provider?: {
        adapter: AdapterKind;
        modelName: string;
        fallbackUsed: boolean;
        reason?: string;
      };
    }>('/api/chat/complete', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // Streaming chat
  streamChat: async (
    payload: {
      conversationId: string;
      message: string;
      mode?: AssistantMode;
      ragEnabled?: boolean;
      attachments?: MessageAttachment[];
      regenerate?: boolean;
    },
    handlers: {
      signal?: AbortSignal;
      onMemory?: (info: {
        memoryEnabled: boolean;
        recalled: Array<{ id: string; category: MemoryCategory; content: string }>;
      }) => void;
      onRetrieval?: (chunks: RetrievedChunk[]) => void;
      onProviderSwitch?: (info: {
        adapter: AdapterKind;
        modelName: string;
        fallbackUsed: boolean;
        reason?: string;
      }) => void;
      onToken?: (token: string) => void;
      onRepairStart?: (info: { errorCount: number; message: string }) => void;
      onVerification?: (verification: MessageCodeVerification) => void;
      onNotice?: (message: ChatMessage) => void;
      onDone?: (data: {
        message?: ChatMessage;
        conversation: Conversation;
        savedMemories?: UserMemory[];
        provider?: {
          adapter: AdapterKind;
          modelName: string;
          fallbackUsed: boolean;
          reason?: string;
        };
      }) => void;
    }
  ) => {
    const headers = await buildAuthHeaders();
    const res = await fetch('/api/chat/stream', {
      method: 'POST',
      credentials: 'include',
      headers,
      body: JSON.stringify(payload),
      signal: handlers.signal,
    });

    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as {
        error?: unknown;
        code?: unknown;
        stage?: unknown;
      };
      throw new ApiRequestError(
        typeof data.error === 'string' ? data.error : `Stream failed (HTTP ${res.status})`,
        {
          status: res.status,
          code: typeof data.code === 'string' ? data.code : undefined,
          stage: typeof data.stage === 'string' ? data.stage : undefined,
        }
      );
    }
    if (!res.body) {
      throw new Error('Response stream body was empty.');
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let receivedDone = false;
    let receivedNotice = false;

    const processBlock = (block: string) => {
      const lines = block.split(/\r?\n/);
      let currentEvent = 'message';
      const dataLines: string[] = [];

      for (const line of lines) {
        if (line.startsWith('event:')) {
          currentEvent = line.slice(6).trim();
        } else if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).trim());
        }
      }

      if (dataLines.length === 0) return;
      const raw = dataLines.join('\n');
      try {
        const parsed = JSON.parse(raw);
        if (currentEvent === 'memory') {
          handlers.onMemory?.(parsed);
        } else if (currentEvent === 'retrieval') {
          handlers.onRetrieval?.(parsed.chunks ?? []);
        } else if (currentEvent === 'provider') {
          handlers.onProviderSwitch?.(parsed);
        } else if (currentEvent === 'token') {
          handlers.onToken?.(parsed.token ?? '');
        } else if (currentEvent === 'repair_start') {
          handlers.onRepairStart?.(parsed);
        } else if (currentEvent === 'verification') {
          handlers.onVerification?.(parsed.verification);
        } else if (currentEvent === 'notice') {
          receivedNotice = true;
          handlers.onNotice?.(parsed.message);
        } else if (currentEvent === 'done') {
          receivedDone = true;
          handlers.onDone?.(parsed);
        }
      } catch {
        // Ignore malformed keepalive frames
      }
    };

    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const parts = buffer.split(/\r?\n\r?\n/);
        buffer = parts.pop() ?? '';

        for (const block of parts) {
          if (block.trim()) processBlock(block);
        }
      }

      buffer += decoder.decode();
      if (buffer.trim()) {
        for (const block of buffer.split(/\r?\n\r?\n/)) {
          if (block.trim()) processBlock(block);
        }
      }
    } finally {
      await reader.cancel().catch(() => {});
    }

    return { receivedDone, receivedNotice };
  },

  // Knowledge Base
  listKnowledge: (domain: KnowledgeDomain | 'all' = 'all') =>
    requestJson<{ documents: KnowledgeDocument[]; totalChunks: number }>(
      `/api/knowledge?domain=${encodeURIComponent(domain)}`
    ),
  addKnowledge: (payload: {
    title: string;
    domain: KnowledgeDomain;
    tags: string[];
    content: string;
    source?: 'user' | 'upload';
    filename?: string;
  }) =>
    requestJson<{ document: KnowledgeDocument }>('/api/knowledge', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  deleteKnowledge: (id: string) =>
    requestJson<{ ok: boolean }>(`/api/knowledge/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  resetBuiltinKnowledge: () =>
    requestJson<{ documents: KnowledgeDocument[] }>('/api/knowledge/reset-builtin', {
      method: 'POST',
    }),
  searchKnowledge: (payload: {
    query: string;
    topK?: number;
    domain?: KnowledgeDomain | 'all';
  }) =>
    requestJson<{
      chunks: RetrievedChunk[];
      elapsedMs: number;
      formattedContext: string;
    }>('/api/knowledge/search', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // Workspace
  listWorkspaceFiles: () =>
    requestJson<{ files: WorkspaceFile[] }>('/api/workspace/files'),
  createWorkspaceFile: (payload: { path: string; content: string }) =>
    requestJson<{ file: WorkspaceFile; overwritten?: boolean }>('/api/workspace/files', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateWorkspaceFile: (id: string, payload: { path?: string; content?: string }) =>
    requestJson<{ file: WorkspaceFile }>(`/api/workspace/files/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  deleteWorkspaceFile: (id: string) =>
    requestJson<{ ok: boolean }>(`/api/workspace/files/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  listProjectScaffolds: () =>
    requestJson<{ scaffolds: ProjectScaffold[] }>('/api/workspace/scaffolds'),
  importProjectScaffold: (id: string) =>
    requestJson<{ imported: WorkspaceFile[]; totalWorkspaceFiles: number }>(
      `/api/workspace/scaffolds/${encodeURIComponent(id)}/import`,
      { method: 'POST' }
    ),

  // Multi-Language Code Analysis & Transpile
  analyzeCode: (payload: { code: string; language?: string; filePath?: string }) =>
    requestJson<CodeAnalysisResult>('/api/code/analyze', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  autoFixCode: (payload: { code: string; language?: string; filePath?: string }) =>
    requestJson<CodeAutoFixResult>('/api/code/autofix', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  transpileTs: (code: string) =>
    requestJson<{ ok: boolean; js: string; errors: string[] }>('/api/code/transpile-ts', {
      method: 'POST',
      body: JSON.stringify({ code }),
    }),

  // Roblox Specialist
  listRobloxTemplates: () =>
    requestJson<{ templates: RobloxTemplate[] }>('/api/roblox/templates'),
  auditLuau: (code: string) =>
    requestJson<LuauAuditResult>('/api/roblox/audit', {
      method: 'POST',
      body: JSON.stringify({ code }),
    }),
  importRobloxTemplate: (id: string) =>
    requestJson<{ imported: WorkspaceFile[]; totalWorkspaceFiles: number }>(
      `/api/roblox/templates/${encodeURIComponent(id)}/import`,
      { method: 'POST' }
    ),

  // Training Pipeline
  getTrainingState: () => requestJson<TrainingStateResponse>('/api/training/state'),
  saveTrainingConfig: (config: Omit<TrainingConfig, 'updatedAt'>) =>
    requestJson<{
      config: TrainingConfig;
      scripts: TrainingStateResponse['scripts'];
    }>('/api/training/config', {
      method: 'PUT',
      body: JSON.stringify(config),
    }),
  addTrainingSample: (payload: {
    domain: KnowledgeDomain;
    system: string;
    instruction: string;
    response: string;
    verified?: boolean;
  }) =>
    requestJson<{ sample: TrainingSample }>('/api/training/samples', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateTrainingSample: (
    id: string,
    payload: { verified?: boolean; instruction?: string; response?: string }
  ) =>
    requestJson<{ sample: TrainingSample }>(`/api/training/samples/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  deleteTrainingSample: (id: string) =>
    requestJson<{ ok: boolean }>(`/api/training/samples/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  validateJsonl: (text: string, format: DatasetFormat) =>
    requestJson<JsonlValidationResult>('/api/training/validate-jsonl', {
      method: 'POST',
      body: JSON.stringify({ text, format }),
    }),
  importTrainingFromConversations: () =>
    requestJson<{ added: number; total: number }>('/api/training/import-from-conversations', {
      method: 'POST',
    }),
};

export function triggerDownload(filename: string, content: string, mime = 'text/plain;charset=utf-8') {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
