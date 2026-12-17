export type AdapterKind =
  | 'unconfigured'
  | 'huggingface'
  | 'openrouter_free'
  | 'groq_free'
  | 'ollama'
  | 'llamacpp'
  | 'vllm'
  | 'tgi'
  | 'custom';

export type AssistantMode = 'general' | 'coding' | 'roblox';

export type SupportedCodeLanguage =
  | 'luau'
  | 'lua'
  | 'python'
  | 'javascript'
  | 'typescript'
  | 'cpp'
  | 'csharp'
  | 'java'
  | 'html'
  | 'css'
  | 'json'
  | 'yaml'
  | 'markdown'
  | 'plaintext';

export type KnowledgeDomain =
  | 'roblox'
  | 'luau'
  | 'lua'
  | 'python'
  | 'javascript'
  | 'typescript'
  | 'cpp'
  | 'csharp'
  | 'java'
  | 'web'
  | 'architecture'
  | 'general';

export interface EngineConfigPublic {
  adapter: AdapterKind;
  endpoint: string;
  modelName: string;
  hasApiKey: boolean;
  requiresApiKey: boolean;
  envVarName: string;
  keySource: 'env' | 'none';
  groqFallbackEnabled?: boolean;
  groqModelName?: string;
  hasGroqApiKey?: boolean;
  groqEndpoint?: string;
  systemPrompt: string;
  maxContextTokens: number;
  ragEnabledByDefault: boolean;
  ragTopK: number;
  timeoutMs: number;
  autoVerifyCode: boolean;
  autoRepairPass: boolean;
  updatedAt: string;
}

export interface EngineConfigStored {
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
  autoVerifyCode: boolean;
  autoRepairPass: boolean;
  updatedAt: string;
}

export interface EngineHealthResult {
  configured: boolean;
  connected: boolean;
  endpointReachable: boolean;
  hasApiKey: boolean;
  requiresApiKey: boolean;
  envVarName: string;
  adapter: AdapterKind;
  endpoint: string;
  modelName: string;
  latencyMs: number | null;
  availableModels: string[];
  message: string;
  checkedAt: string;
}

export interface ProviderConnectionStatus {
  provider: 'openrouter_free' | 'groq_free';
  label: string;
  role: 'primary' | 'secondary';
  configured: boolean;
  connected: boolean;
  endpointReachable: boolean;
  hasApiKey: boolean;
  envVarName: 'OPENROUTER_API_KEY' | 'GROQ_API_KEY';
  endpoint: string;
  modelName: string;
  resolvedModelName?: string;
  latencyMs: number | null;
  availableModels: string[];
  message: string;
  checkedAt: string | null;
}

export interface EngineProvidersOverview {
  activeProvider: AdapterKind;
  activeProviderLabel: string;
  activeModelName: string;
  fallbackEnabled: boolean;
  fallbackActive: boolean;
  fallbackReason?: string;
  lastFallbackAt?: string;
  openrouter: ProviderConnectionStatus;
  groq: ProviderConnectionStatus;
}

export interface RetrievedChunk {
  chunkId: string;
  docId: string;
  docTitle: string;
  domain: KnowledgeDomain;
  section: string;
  content: string;
  score: number;
  matchedTerms: string[];
}

export interface MessageAttachment {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  kind: 'text' | 'image';
  content: string;
}

export interface CodeDiagnostic {
  id: string;
  rule: string;
  severity: 'error' | 'warning' | 'info';
  category: 'syntax' | 'logic' | 'dependency' | 'security' | 'performance' | 'typing' | 'deprecated';
  line: number;
  column?: number;
  snippet: string;
  message: string;
  recommendation: string;
  autoFixable?: boolean;
}

export interface CodeAnalysisResult {
  language: SupportedCodeLanguage;
  filePath?: string;
  lineCount: number;
  analyzerEngine: string;
  executedAtRuntime: boolean;
  findings: CodeDiagnostic[];
  missingDependencies: string[];
  limitations: string[];
  summary: {
    errors: number;
    warnings: number;
    info: number;
  };
  strictMode?: 'strict' | 'nonstrict' | 'nocheck' | 'unspecified';
}

export interface CodeAutoFixResult {
  fixedCode: string;
  changes: string[];
  before: CodeAnalysisResult;
  after: CodeAnalysisResult;
}

export interface MessageCodeVerification {
  blocksChecked: number;
  repairedAutomatically: boolean;
  repairAttempted: boolean;
  results: Array<{
    index: number;
    language: SupportedCodeLanguage;
    analyzerEngine: string;
    executedAtRuntime: boolean;
    errors: number;
    warnings: number;
    info: number;
    topFindings: CodeDiagnostic[];
    limitations: string[];
  }>;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system_notice';
  content: string;
  createdAt: string;
  mode?: AssistantMode;
  adapter?: AdapterKind;
  modelName?: string;
  attachments?: MessageAttachment[];
  retrievedChunks?: RetrievedChunk[];
  codeVerification?: MessageCodeVerification;
  noticeCode?:
    | 'engine_unconfigured'
    | 'engine_auth_required'
    | 'engine_unreachable'
    | 'engine_error';
  assembledPromptPreview?: string;
}

export interface Conversation {
  id: string;
  title: string;
  mode: AssistantMode;
  ragEnabled: boolean;
  createdAt: string;
  updatedAt: string;
  messages: ChatMessage[];
}

export interface ConversationSummary {
  id: string;
  title: string;
  mode: AssistantMode;
  ragEnabled: boolean;
  messageCount: number;
  lastMessagePreview: string;
  createdAt: string;
  updatedAt: string;
}

export interface KnowledgeDocument {
  id: string;
  title: string;
  domain: KnowledgeDomain;
  source: 'builtin' | 'user' | 'upload';
  tags: string[];
  content: string;
  chunkCount: number;
  charCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface WorkspaceFile {
  id: string;
  path: string;
  language: string;
  content: string;
  updatedAt: string;
}

export interface ProjectScaffoldFile {
  path: string;
  content: string;
}

export interface ProjectScaffold {
  id: string;
  name: string;
  language: SupportedCodeLanguage;
  category: string;
  description: string;
  runnableInBrowser: boolean;
  notes: string;
  files: ProjectScaffoldFile[];
}

export interface LuauAuditFinding {
  id: string;
  rule: string;
  severity: 'error' | 'warning' | 'info';
  category: 'security' | 'performance' | 'typing' | 'deprecated' | 'reliability';
  line: number;
  snippet: string;
  message: string;
  recommendation: string;
}

export interface LuauAuditResult {
  findings: LuauAuditFinding[];
  lineCount: number;
  strictMode: 'strict' | 'nonstrict' | 'nocheck' | 'unspecified';
  summary: {
    errors: number;
    warnings: number;
    info: number;
  };
}

export interface RobloxTemplateFile {
  path: string;
  location: string;
  scriptType: 'Script' | 'LocalScript' | 'ModuleScript';
  content: string;
}

export interface RobloxTemplate {
  id: string;
  name: string;
  category: string;
  description: string;
  securityNotes: string[];
  files: RobloxTemplateFile[];
}

export type DatasetFormat = 'chatml' | 'alpaca' | 'sharegpt';

export interface TrainingSample {
  id: string;
  domain: KnowledgeDomain;
  system: string;
  instruction: string;
  response: string;
  verified: boolean;
  createdAt: string;
}

export interface TrainingConfig {
  runName: string;
  baseModel: string;
  method: 'qlora' | 'lora' | 'full';
  datasetFormat: DatasetFormat;
  loraR: number;
  loraAlpha: number;
  loraDropout: number;
  learningRate: number;
  epochs: number;
  batchSize: number;
  gradientAccumulation: number;
  maxSeqLength: number;
  quantization: '4bit-nf4' | '8bit' | 'bf16';
  updatedAt: string;
}

export interface JsonlValidationIssue {
  line: number;
  message: string;
}

export interface JsonlValidationResult {
  valid: boolean;
  totalLines: number;
  validSamples: number;
  issues: JsonlValidationIssue[];
}

export type UserRole = 'super_admin' | 'admin' | 'user';

export interface AuthUserProfile {
  uid: string;
  email: string;
  displayName: string;
  photoURL: string;
  role: UserRole;
  banned: boolean;
  requestCount: number;
  isSuperAdmin: boolean;
  createdAt: string;
  updatedAt: string;
  lastActiveAt: string;
}

export interface SecuritySettings {
  rateLimitPerMinute: number;
  allowRegistrations: boolean;
  maintenanceMode: boolean;
}

export interface SystemConfigPublic extends EngineConfigPublic, SecuritySettings {
  updatedBy?: string;
}

export interface AiUsageLogEntry {
  id: string;
  userId: string;
  userEmail: string;
  adapter: string;
  modelName: string;
  mode: AssistantMode;
  success: boolean;
  latencyMs: number;
  createdAt: string;
}

export interface AdminOverviewResponse {
  stats: {
    totalUsers: number;
    activeUsers: number;
    bannedUsers: number;
    totalAiRequests: number;
    requestsLast24h: number;
  };
  users: AuthUserProfile[];
  recentUsage: AiUsageLogEntry[];
  systemConfig: SystemConfigPublic;
  engineHealth: EngineHealthResult;
}

export type MemoryCategory = 'preference' | 'project' | 'language' | 'goal' | 'fact' | 'other';
export type MemorySource = 'auto' | 'manual';

export interface UserMemory {
  id: string;
  ownerId: string;
  content: string;
  category: MemoryCategory;
  source: MemorySource;
  keywords: string[];
  createdAt: string;
  updatedAt: string;
}

export interface UserMemorySettings {
  memoryEnabled: boolean;
  updatedAt: string;
}
