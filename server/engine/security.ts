import path from 'node:path';
import type { EngineConfigPublic, EngineConfigStored } from '../../src/shared/types.ts';

const BLOCKED_HOSTS = new Set([
  '169.254.169.254',
  'metadata.google.internal',
  'metadata.goog',
  'metadata',
  '100.100.100.200',
  'fd00:ec2::254',
]);

const ALLOWED_TEXT_EXTENSIONS = new Set([
  '.txt',
  '.md',
  '.markdown',
  '.lua',
  '.luau',
  '.py',
  '.js',
  '.jsx',
  '.ts',
  '.tsx',
  '.json',
  '.jsonl',
  '.yaml',
  '.yml',
  '.toml',
  '.html',
  '.css',
  '.sql',
  '.sh',
  '.rs',
  '.go',
  '.cpp',
  '.c',
  '.h',
  '.cs',
  '.java',
]);

const ALLOWED_IMAGE_MIME = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
]);

export const MAX_TEXT_UPLOAD_BYTES = 2 * 1024 * 1024; // 2 MB
export const MAX_IMAGE_UPLOAD_BYTES = 1 * 1024 * 1024; // 1 MB

/**
 * Validates a locally hosted or self-hosted model server endpoint URL.
 * Allows http/https and explicitly allows localhost/LAN for self-hosted open-source
 * inference servers (Ollama, llama.cpp, vLLM, TGI), while blocking cloud metadata
 * endpoints and non-HTTP schemes.
 */
export function validateModelEndpoint(rawUrl: string): {
  ok: boolean;
  normalized?: string;
  error?: string;
} {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { ok: true, normalized: '' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      ok: false,
      error: 'Endpoint must be a valid URL (for example, http://127.0.0.1:11434).',
    };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      ok: false,
      error: 'Only http:// and https:// endpoints are permitted.',
    };
  }

  if (parsed.username || parsed.password) {
    return {
      ok: false,
      error: 'Do not embed credentials directly in the URL. Use the server-side auth token field instead.',
    };
  }

  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!hostname) {
    return { ok: false, error: 'Endpoint URL must include a hostname.' };
  }

  if (
    BLOCKED_HOSTS.has(hostname) ||
    hostname.startsWith('169.254.') ||
    hostname.endsWith('.internal') ||
    hostname === '0.0.0.0'
  ) {
    return {
      ok: false,
      error: 'This host is blocked for security reasons (cloud metadata or wildcard address).',
    };
  }

  // Strip trailing slashes for consistent path joining
  const normalized = parsed.origin + parsed.pathname.replace(/\/+$/, '');
  return { ok: true, normalized };
}

/**
 * Safely sanitizes virtual workspace file paths to prevent directory traversal.
 */
export function sanitizeWorkspacePath(rawPath: string): {
  ok: boolean;
  normalized?: string;
  error?: string;
} {
  const cleaned = rawPath.trim().replace(/\\/g, '/').replace(/^\/+/, '');
  if (!cleaned) {
    return { ok: false, error: 'File path cannot be empty.' };
  }
  if (cleaned.length > 180) {
    return { ok: false, error: 'File path exceeds maximum length (180 characters).' };
  }
  if (cleaned.includes('\0')) {
    return { ok: false, error: 'File path contains invalid characters.' };
  }

  const normalized = path.posix.normalize(cleaned);
  if (
    normalized === '.' ||
    normalized === '..' ||
    normalized.startsWith('../') ||
    normalized.includes('/../') ||
    normalized.startsWith('/')
  ) {
    return { ok: false, error: 'Directory traversal segments are not allowed.' };
  }

  if (!/^[a-zA-Z0-9._\-/ ]+$/.test(normalized)) {
    return {
      ok: false,
      error: 'File path may only contain letters, numbers, spaces, dots, hyphens, underscores, and slashes.',
    };
  }

  return { ok: true, normalized };
}

/**
 * Resolves a filename inside a trusted base directory with strict trailing separator confinement.
 */
export function confinePath(baseDir: string, fileName: string): string {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, fileName);
  if (!resolvedTarget.startsWith(resolvedBase + path.sep)) {
    throw new Error('Blocked unsafe filesystem path outside data directory.');
  }
  return resolvedTarget;
}

export function validateKnowledgeUpload(filename: string, content: string): {
  ok: boolean;
  error?: string;
} {
  const ext = path.extname(filename).toLowerCase();
  if (ext && !ALLOWED_TEXT_EXTENSIONS.has(ext)) {
    return {
      ok: false,
      error: `Unsupported file extension "${ext}". Supported text/code formats include .md, .txt, .lua, .luau, .py, .js, .ts, .json, .yaml.`,
    };
  }
  const bytes = Buffer.byteLength(content, 'utf8');
  if (bytes > MAX_TEXT_UPLOAD_BYTES) {
    return {
      ok: false,
      error: `Document exceeds the 2 MB size limit (${(bytes / 1024 / 1024).toFixed(2)} MB).`,
    };
  }
  if (content.includes('\0')) {
    return { ok: false, error: 'Binary files are not supported in the text knowledge base.' };
  }
  return { ok: true };
}

export function validateChatAttachment(att: {
  name: string;
  mimeType: string;
  size: number;
  kind: 'text' | 'image';
  content: string;
}): { ok: boolean; error?: string } {
  if (!att.name || att.name.length > 160) {
    return { ok: false, error: 'Invalid attachment filename.' };
  }
  if (att.kind === 'image') {
    if (!ALLOWED_IMAGE_MIME.has(att.mimeType)) {
      return { ok: false, error: `Unsupported image type: ${att.mimeType}` };
    }
    if (!att.content.startsWith(`data:${att.mimeType};base64,`)) {
      return { ok: false, error: 'Invalid image encoding.' };
    }
    if (att.size > MAX_IMAGE_UPLOAD_BYTES) {
      return { ok: false, error: 'Image attachment exceeds 1 MB limit.' };
    }
    return { ok: true };
  }

  const check = validateKnowledgeUpload(att.name, att.content);
  return check;
}

export function getAdapterSecretSpec(adapter: string): {
  requiresApiKey: boolean;
  envVarName: string;
  envCandidates: string[];
} {
  switch (adapter) {
    case 'huggingface':
      return {
        requiresApiKey: true,
        envVarName: 'HF_TOKEN',
        envCandidates: ['HF_TOKEN', 'HUGGINGFACE_API_KEY', 'CBBOSS_MODEL_API_KEY'],
      };
    case 'openrouter_free':
      return {
        requiresApiKey: true,
        envVarName: 'OPENROUTER_API_KEY',
        envCandidates: ['OPENROUTER_API_KEY', 'CBBOSS_MODEL_API_KEY'],
      };
    case 'groq_free':
      return {
        requiresApiKey: true,
        envVarName: 'GROQ_API_KEY',
        envCandidates: ['GROQ_API_KEY', 'CBBOSS_MODEL_API_KEY'],
      };
    default:
      return {
        requiresApiKey: false,
        envVarName: 'CBBOSS_MODEL_API_KEY',
        envCandidates: ['CBBOSS_MODEL_API_KEY'],
      };
  }
}

export function resolveAdapterApiKey(adapter: string): string | undefined {
  const { envCandidates } = getAdapterSecretSpec(adapter);
  for (const name of envCandidates) {
    const raw = process.env[name]?.trim();
    if (!raw) continue;
    const val = raw.replace(/^(['"])(.*)\1$/, '$2').trim();
    if (val && !val.startsWith('MY_')) return val;
  }
  return undefined;
}

const NON_TEXT_FREE_MODELS = new Set([
  'google/lyria-3-pro-preview',
  'google/lyria-3-clip-preview',
]);

const BLOCKED_PAID_MODEL_PREFIXES = [
  'openai/gpt-4',
  'openai/gpt-3.5',
  'openai/o1',
  'openai/o3',
  'openai/o4',
  'anthropic/',
  'claude-',
  'gpt-4',
  'gpt-3.5',
];

export function validateFreeTierPolicy(
  adapter: string,
  modelName: string
): { ok: boolean; error?: string } {
  const trimmed = modelName.trim();
  const lower = trimmed.toLowerCase();

  if (adapter === 'openrouter_free') {
    if (!trimmed) {
      return {
        ok: false,
        error: 'OpenRouter (:free) requires a free model ID (such as nvidia/nemotron-3-ultra-550b-a55b:free or openrouter/free).',
      };
    }
    if (NON_TEXT_FREE_MODELS.has(lower)) {
      return {
        ok: false,
        error: `Model "${trimmed}" is an audio generation model and not supported for code chat.`,
      };
    }
    if (trimmed !== 'openrouter/free' && !lower.endsWith(':free')) {
      return {
        ok: false,
        error: `Blocked paid model "${trimmed}". OpenRouter (:free) strictly allows zero-cost ":free" models or "openrouter/free" so you are never charged.`,
      };
    }
  }

  if (adapter === 'groq_free') {
    if (trimmed && BLOCKED_PAID_MODEL_PREFIXES.some((p) => lower.startsWith(p))) {
      return {
        ok: false,
        error: `Blocked unsupported model "${trimmed}" on Groq Free Tier. Select a verified model from Groq's /models endpoint.`,
      };
    }
  }

  return { ok: true };
}

export function toPublicEngineConfig(stored: EngineConfigStored): EngineConfigPublic {
  const spec = getAdapterSecretSpec(stored.adapter);
  const resolved = resolveAdapterApiKey(stored.adapter);
  const hasGroqApiKey = Boolean(resolveAdapterApiKey('groq_free'));
  return {
    adapter: stored.adapter,
    endpoint: stored.endpoint,
    modelName: stored.modelName,
    hasApiKey: Boolean(resolved),
    requiresApiKey: spec.requiresApiKey,
    envVarName: spec.envVarName,
    keySource: resolved ? 'env' : 'none',
    groqFallbackEnabled: stored.groqFallbackEnabled !== false,
    groqModelName: stored.groqModelName ?? '',
    hasGroqApiKey,
    groqEndpoint: 'https://api.groq.com/openai/v1',
    systemPrompt: stored.systemPrompt,
    maxContextTokens: stored.maxContextTokens,
    ragEnabledByDefault: stored.ragEnabledByDefault,
    ragTopK: stored.ragTopK,
    timeoutMs: stored.timeoutMs,
    autoVerifyCode: stored.autoVerifyCode,
    autoRepairPass: stored.autoRepairPass,
    updatedAt: stored.updatedAt,
  };
}

export function detectLanguageFromPath(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  switch (ext) {
    case '.luau':
      return 'luau';
    case '.lua':
      return 'lua';
    case '.py':
      return 'python';
    case '.ts':
    case '.tsx':
      return 'typescript';
    case '.js':
    case '.jsx':
    case '.mjs':
      return 'javascript';
    case '.json':
    case '.jsonl':
      return 'json';
    case '.yaml':
    case '.yml':
      return 'yaml';
    case '.md':
    case '.markdown':
      return 'markdown';
    case '.html':
    case '.htm':
      return 'html';
    case '.css':
      return 'css';
    case '.sql':
      return 'sql';
    case '.sh':
      return 'bash';
    case '.rs':
      return 'rust';
    case '.go':
      return 'go';
    case '.cpp':
    case '.cc':
    case '.cxx':
    case '.hpp':
    case '.c':
    case '.h':
      return 'cpp';
    case '.cs':
      return 'csharp';
    case '.java':
      return 'java';
    default:
      return 'plaintext';
  }
}
