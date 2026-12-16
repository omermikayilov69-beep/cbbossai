import crypto from 'node:crypto';
import type {
  AdapterKind,
  EngineConfigStored,
  EngineHealthResult,
} from '../../src/shared/types.ts';
import {
  getAdapterSecretSpec,
  resolveAdapterApiKey,
  validateFreeTierPolicy,
  validateModelEndpoint,
} from './security.ts';

export interface InferenceMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface StreamInferenceOptions {
  messages: InferenceMessage[];
  signal?: AbortSignal;
  onToken: (token: string) => void;
}

export interface HealthCheckOptions {
  force?: boolean;
}

export interface ModelAdapter {
  readonly kind: AdapterKind;
  readonly label: string;
  healthCheck(config: EngineConfigStored, options?: HealthCheckOptions): Promise<EngineHealthResult>;
  streamChat(config: EngineConfigStored, options: StreamInferenceOptions): Promise<string>;
}

function buildHeaders(
  config: EngineConfigStored,
  extra?: Record<string, string>
): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...extra,
  };
  const token = resolveAdapterApiKey(config.adapter);
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  return headers;
}

function formatConnectionError(err: unknown, endpoint: string): string {
  if (err instanceof Error) {
    if (err.name === 'AbortError') {
      return `Connection to ${endpoint} timed out.`;
    }
    const cause = (err as { cause?: { code?: string } }).cause;
    if (cause?.code === 'ECONNREFUSED') {
      return `Connection refused at ${endpoint}. Ensure the model server is running and listening on that address.`;
    }
    if (cause?.code === 'ENOTFOUND') {
      return `Host could not be resolved for ${endpoint}. Check the hostname or DNS.`;
    }
    return `Failed to reach ${endpoint}: ${err.message}`;
  }
  return `Unable to reach ${endpoint}.`;
}

function formatUpstreamHttpError(
  label: string,
  status: number,
  detail: string,
  envVarName: string,
  modelName?: string,
  recommendedModels?: string[]
): string {
  let extracted = detail;
  try {
    const parsed = JSON.parse(detail) as {
      error?: string | { message?: string; code?: string; type?: string };
      message?: string;
    };
    if (typeof parsed.error === 'string') {
      extracted = parsed.error;
    } else if (parsed.error && typeof parsed.error === 'object' && parsed.error.message) {
      extracted = parsed.error.message;
    } else if (typeof parsed.message === 'string') {
      extracted = parsed.message;
    }
  } catch {
    // Keep raw text snippet
  }

  const snippet = extracted.replace(/\s+/g, ' ').trim().slice(0, 320);
  const altHint =
    recommendedModels && recommendedModels.length > 0
      ? ` Working alternatives to try in Engine & Models: ${recommendedModels
          .filter((m) => m !== modelName)
          .slice(0, 3)
          .join(', ')}.`
      : '';

  if (status === 401 || status === 403) {
    return `${label} rejected authentication (HTTP ${status}). Verify your free ${envVarName} secret in Settings > Secrets.${snippet ? ` (${snippet})` : ''}`;
  }
  if (status === 402) {
    return `${label} free-tier quota/credits are exhausted (HTTP 402). No paid request was made and you were not charged. Switch to OpenRouter (:free) or Groq Free Tier in Engine & Models, or wait for free limits to reset.`;
  }
  if (status === 404 || (status === 400 && /model|not found|not supported|does not exist|no inference provider/i.test(snippet))) {
    return `${label} could not run model "${modelName || 'unknown'}" (HTTP ${status}).${snippet ? ` Detail: ${snippet}.` : ''}${altHint}`;
  }
  if (status === 429) {
    return `${label} free-tier rate limit reached (HTTP 429). No paid request was made. Wait a moment and retry, or switch to another free model/provider.${snippet ? ` (${snippet})` : ''}`;
  }
  if (status === 503 || status === 502) {
    return `${label} model is temporarily busy or cold-starting (HTTP ${status}).${snippet ? ` (${snippet})` : ''} Please retry in a few seconds.`;
  }
  return `${label} returned HTTP ${status}${snippet ? `: ${snippet}` : ''}`;
}

function extractTextFromValue(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    return value
      .map((item) => {
        if (typeof item === 'string') return item;
        if (item && typeof item === 'object') {
          const obj = item as { type?: unknown; text?: unknown; content?: unknown };
          if (typeof obj.text === 'string') return obj.text;
          if (typeof obj.content === 'string') return obj.content;
        }
        return '';
      })
      .join('');
  }
  return '';
}

function extractCompletionTextFromJson(payload: unknown): { text: string; error?: string } {
  if (!payload || typeof payload !== 'object') {
    return { text: '' };
  }
  const obj = payload as {
    error?: string | { message?: string };
    choices?: Array<{
      delta?: { content?: unknown; text?: unknown };
      message?: { content?: unknown };
      text?: unknown;
    }>;
    generated_text?: unknown;
    output_text?: unknown;
    output?: unknown;
    text?: unknown;
    token?: { text?: unknown };
  };

  if (typeof obj.error === 'string' && obj.error) {
    return { text: '', error: obj.error };
  }
  if (obj.error && typeof obj.error === 'object' && obj.error.message) {
    return { text: '', error: obj.error.message };
  }

  const choice = obj.choices?.[0];
  if (choice) {
    const fromDelta = extractTextFromValue(choice.delta?.content);
    if (fromDelta) return { text: fromDelta };
    const fromMessage = extractTextFromValue(choice.message?.content);
    if (fromMessage) return { text: fromMessage };
    const fromChoiceText = extractTextFromValue(choice.text ?? choice.delta?.text);
    if (fromChoiceText) return { text: fromChoiceText };
  }

  const direct =
    extractTextFromValue(obj.generated_text) ||
    extractTextFromValue(obj.output_text) ||
    extractTextFromValue(obj.output) ||
    extractTextFromValue(obj.text) ||
    extractTextFromValue(obj.token?.text);

  return { text: direct };
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  externalSignal?: AbortSignal
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      clearTimeout(timer);
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}

interface StreamAbortContext {
  signal: AbortSignal;
  abort: () => void;
  wasTimedOut: () => boolean;
  timeoutReason: () => 'connect' | 'first_token' | 'idle' | 'max_duration' | null;
  markHeadersReceived: () => void;
  markActivity: (hasContent: boolean) => void;
  dispose: () => void;
}

function createStreamAbortContext(
  timeoutMs: number,
  externalSignal?: AbortSignal
): StreamAbortContext {
  const controller = new AbortController();
  const boundedTimeoutMs = Math.min(Math.max(timeoutMs, 12000), 90000);
  const connectTimeoutMs = Math.min(15000, boundedTimeoutMs);
  const firstTokenTimeoutMs = Math.min(45000, boundedTimeoutMs);
  const idleTimeoutMs = Math.max(15000, Math.min(boundedTimeoutMs, 25000));
  const totalCapMs = Math.min(Math.max(boundedTimeoutMs, 25000), 95000);

  let timedOut = false;
  let reason: 'connect' | 'first_token' | 'idle' | 'max_duration' | null = null;
  let receivedContent = false;
  let connectTimer: ReturnType<typeof setTimeout> | null = null;
  let firstContentTimer: ReturnType<typeof setTimeout> | null = null;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let maxCapTimer: ReturnType<typeof setTimeout> | null = null;

  const triggerTimeout = (why: 'connect' | 'first_token' | 'idle' | 'max_duration') => {
    if (!controller.signal.aborted) {
      timedOut = true;
      reason = why;
      controller.abort();
    }
  };

  connectTimer = setTimeout(() => triggerTimeout('connect'), connectTimeoutMs);
  firstContentTimer = setTimeout(() => triggerTimeout('first_token'), firstTokenTimeoutMs);
  maxCapTimer = setTimeout(() => triggerTimeout('max_duration'), totalCapMs);

  const onExternalAbort = () => {
    if (!controller.signal.aborted) {
      controller.abort();
    }
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  return {
    signal: controller.signal,
    abort: () => {
      if (!controller.signal.aborted) {
        controller.abort();
      }
    },
    wasTimedOut: () => timedOut,
    timeoutReason: () => reason,
    markHeadersReceived: () => {
      if (connectTimer) {
        clearTimeout(connectTimer);
        connectTimer = null;
      }
    },
    markActivity: (hasContent: boolean) => {
      if (connectTimer) {
        clearTimeout(connectTimer);
        connectTimer = null;
      }
      if (hasContent && !receivedContent) {
        receivedContent = true;
        if (firstContentTimer) {
          clearTimeout(firstContentTimer);
          firstContentTimer = null;
        }
      }
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => triggerTimeout('idle'), idleTimeoutMs);
    },
    dispose: () => {
      if (connectTimer) clearTimeout(connectTimer);
      if (firstContentTimer) clearTimeout(firstContentTimer);
      if (idleTimer) clearTimeout(idleTimer);
      if (maxCapTimer) clearTimeout(maxCapTimer);
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
    },
  };
}

class UnconfiguredAdapter implements ModelAdapter {
  readonly kind: AdapterKind = 'unconfigured';
  readonly label = 'Not Configured';

  async healthCheck(config: EngineConfigStored): Promise<EngineHealthResult> {
    return {
      configured: false,
      connected: false,
      endpointReachable: false,
      hasApiKey: false,
      requiresApiKey: false,
      envVarName: 'CBBOSS_MODEL_API_KEY',
      adapter: 'unconfigured',
      endpoint: config.endpoint,
      modelName: config.modelName,
      latencyMs: null,
      availableModels: [],
      message:
        'AI engine is paused in offline mode. Select a free online open-source provider (Hugging Face Router, OpenRouter :free, Groq) or a self-hosted server in Engine & Models.',
      checkedAt: new Date().toISOString(),
    };
  }

  async streamChat(): Promise<string> {
    throw new Error('ENGINE_UNCONFIGURED');
  }
}

class OllamaAdapter implements ModelAdapter {
  readonly kind: AdapterKind = 'ollama';
  readonly label = 'Ollama';

  async healthCheck(config: EngineConfigStored): Promise<EngineHealthResult> {
    const spec = getAdapterSecretSpec(this.kind);
    const hasApiKey = Boolean(resolveAdapterApiKey(this.kind));
    const check = validateModelEndpoint(config.endpoint);
    if (!check.ok || !check.normalized) {
      return {
        configured: false,
        connected: false,
        endpointReachable: false,
        hasApiKey,
        requiresApiKey: spec.requiresApiKey,
        envVarName: spec.envVarName,
        adapter: this.kind,
        endpoint: config.endpoint,
        modelName: config.modelName,
        latencyMs: null,
        availableModels: [],
        message: check.error || 'Ollama endpoint URL is required (e.g., http://127.0.0.1:11434).',
        checkedAt: new Date().toISOString(),
      };
    }

    const started = Date.now();
    try {
      const res = await fetchWithTimeout(
        `${check.normalized}/api/tags`,
        { method: 'GET', headers: buildHeaders(config) },
        Math.min(config.timeoutMs, 8000)
      );
      const latencyMs = Date.now() - started;

      if (!res.ok) {
        return {
          configured: true,
          connected: false,
          endpointReachable: false,
          hasApiKey,
          requiresApiKey: spec.requiresApiKey,
          envVarName: spec.envVarName,
          adapter: this.kind,
          endpoint: check.normalized,
          modelName: config.modelName,
          latencyMs,
          availableModels: [],
          message: `Ollama responded with HTTP ${res.status} ${res.statusText}.`,
          checkedAt: new Date().toISOString(),
        };
      }

      const payload = (await res.json()) as { models?: Array<{ name?: string }> };
      const availableModels = (payload.models || [])
        .map((m) => m.name)
        .filter((n): n is string => Boolean(n));

      const hasSelected = !config.modelName || availableModels.includes(config.modelName);
      return {
        configured: true,
        connected: true,
        endpointReachable: true,
        hasApiKey,
        requiresApiKey: spec.requiresApiKey,
        envVarName: spec.envVarName,
        adapter: this.kind,
        endpoint: check.normalized,
        modelName: config.modelName,
        latencyMs,
        availableModels,
        message: hasSelected
          ? `Connected to Ollama (${availableModels.length} model${availableModels.length === 1 ? '' : 's'} detected).`
          : `Connected to Ollama, but "${config.modelName}" was not found in installed models.`,
        checkedAt: new Date().toISOString(),
      };
    } catch (err) {
      return {
        configured: true,
        connected: false,
        endpointReachable: false,
        hasApiKey,
        requiresApiKey: spec.requiresApiKey,
        envVarName: spec.envVarName,
        adapter: this.kind,
        endpoint: check.normalized,
        modelName: config.modelName,
        latencyMs: null,
        availableModels: [],
        message: formatConnectionError(err, check.normalized),
        checkedAt: new Date().toISOString(),
      };
    }
  }

  async streamChat(config: EngineConfigStored, options: StreamInferenceOptions): Promise<string> {
    const check = validateModelEndpoint(config.endpoint);
    if (!check.ok || !check.normalized || !config.modelName.trim()) {
      throw new Error('ENGINE_UNCONFIGURED');
    }

    const streamCtx = createStreamAbortContext(config.timeoutMs, options.signal);
    try {
      const res = await fetch(`${check.normalized}/api/chat`, {
        method: 'POST',
        headers: buildHeaders(config),
        body: JSON.stringify({
          model: config.modelName.trim(),
          messages: options.messages,
          stream: true,
          options: { num_ctx: config.maxContextTokens },
        }),
        signal: streamCtx.signal,
      });
      streamCtx.markHeadersReceived();

      if (!res.ok || !res.body) {
        const detail = await res.text().catch(() => '');
        throw new Error(formatUpstreamHttpError(this.label, res.status, detail, 'CBBOSS_MODEL_API_KEY'));
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let fullText = '';

      const processLine = (line: string) => {
        const trimmed = line.trim();
        if (!trimmed) return;
        const parsed = JSON.parse(trimmed) as {
          message?: { content?: string };
          error?: string;
        };
        if (parsed.error) throw new Error(parsed.error);
        const delta = parsed.message?.content;
        if (delta) {
          streamCtx.markActivity(true);
          fullText += delta;
          options.onToken(delta);
        }
      };

      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });

          const lines = buffer.split(/\r?\n/);
          buffer = lines.pop() ?? '';

          for (const line of lines) {
            try {
              processLine(line);
            } catch (parseErr) {
              if (parseErr instanceof Error && !parseErr.message.includes('JSON')) {
                throw parseErr;
              }
            }
          }
        }

        buffer += decoder.decode();
        if (buffer.trim()) {
          try {
            processLine(buffer);
          } catch (parseErr) {
            if (parseErr instanceof Error && !parseErr.message.includes('JSON')) {
              throw parseErr;
            }
          }
        }
      } finally {
        streamCtx.abort();
        void reader.cancel().catch(() => {});
      }

      return fullText;
    } finally {
      streamCtx.dispose();
    }
  }
}

const PROBE_CACHE_TTL_MS = 3 * 60 * 1000;
const inferenceProbeCache = new Map<
  string,
  { checkedAtMs: number; ok: boolean; latencyMs: number; message?: string }
>();

class OpenAICompatAdapter implements ModelAdapter {
  readonly kind: AdapterKind;
  readonly label: string;

  constructor(
    kind: 'huggingface' | 'openrouter_free' | 'groq_free' | 'llamacpp' | 'vllm' | 'tgi',
    label: string,
    private readonly extraHeaders?: Record<string, string>,
    private readonly recommendedModels: string[] = []
  ) {
    this.kind = kind;
    this.label = label;
  }

  private async verifyInferenceCapability(
    base: string,
    config: EngineConfigStored,
    force = false
  ): Promise<{ ok: boolean; latencyMs: number; message?: string }> {
    const spec = getAdapterSecretSpec(this.kind);
    const token = resolveAdapterApiKey(this.kind) || '';
    const tokenDigest = token
      ? crypto.createHash('sha256').update(token).digest('hex').slice(0, 12)
      : 'none';
    const model = config.modelName.trim();
    const cacheKey = `${this.kind}|${base}|${model}|${tokenDigest}`;

    if (!force) {
      const cached = inferenceProbeCache.get(cacheKey);
      if (cached && Date.now() - cached.checkedAtMs < PROBE_CACHE_TTL_MS) {
        return { ok: cached.ok, latencyMs: cached.latencyMs, message: cached.message };
      }
    }

    const started = Date.now();
    const policy = validateFreeTierPolicy(this.kind, model);
    if (!policy.ok) {
      return { ok: false, latencyMs: 0, message: policy.error };
    }

    try {
      const res = await fetchWithTimeout(
        `${base}/v1/chat/completions`,
        {
          method: 'POST',
          headers: buildHeaders(config, this.extraHeaders),
          body: JSON.stringify({
            model,
            messages: [{ role: 'user', content: 'Reply with OK.' }],
            max_tokens: 5,
            stream: false,
          }),
        },
        Math.min(config.timeoutMs, 9000)
      );
      const latencyMs = Date.now() - started;

      if (!res.ok) {
        const detail = await res.text().catch(() => '');
        const msg = formatUpstreamHttpError(
          this.label,
          res.status,
          detail,
          spec.envVarName,
          model,
          this.recommendedModels
        );
        const result = { ok: false, latencyMs, message: msg };
        inferenceProbeCache.set(cacheKey, { ...result, checkedAtMs: Date.now() });
        return result;
      }

      const payload = await res.json().catch(() => null);
      const extracted = extractCompletionTextFromJson(payload);
      if (extracted.error) {
        const result = { ok: false, latencyMs, message: `${this.label} error: ${extracted.error}` };
        inferenceProbeCache.set(cacheKey, { ...result, checkedAtMs: Date.now() });
        return result;
      }

      const result = { ok: true, latencyMs };
      inferenceProbeCache.set(cacheKey, { ...result, checkedAtMs: Date.now() });
      return result;
    } catch (err) {
      return {
        ok: false,
        latencyMs: Date.now() - started,
        message: formatConnectionError(err, `${base}/v1/chat/completions`),
      };
    }
  }

  async healthCheck(
    config: EngineConfigStored,
    options?: HealthCheckOptions
  ): Promise<EngineHealthResult> {
    const spec = getAdapterSecretSpec(this.kind);
    const hasApiKey = Boolean(resolveAdapterApiKey(this.kind));
    const check = validateModelEndpoint(config.endpoint);
    if (!check.ok || !check.normalized) {
      return {
        configured: false,
        connected: false,
        endpointReachable: false,
        hasApiKey,
        requiresApiKey: spec.requiresApiKey,
        envVarName: spec.envVarName,
        adapter: this.kind,
        endpoint: config.endpoint,
        modelName: config.modelName,
        latencyMs: null,
        availableModels: this.recommendedModels,
        message: check.error || `${this.label} endpoint URL is required.`,
        checkedAt: new Date().toISOString(),
      };
    }

    const base = check.normalized.replace(/\/v1$/, '');
    const modelsUrl = `${base}/v1/models`;

    const started = Date.now();
    try {
      const res = await fetchWithTimeout(
        modelsUrl,
        { method: 'GET', headers: buildHeaders(config, this.extraHeaders) },
        Math.min(config.timeoutMs, 7000)
      );
      const latencyMs = Date.now() - started;

      // Groq requires auth even on /v1/models — 401 still proves endpoint is online & reachable
      if (res.status === 401 || res.status === 403) {
        return {
          configured: true,
          connected: false,
          endpointReachable: true,
          hasApiKey,
          requiresApiKey: spec.requiresApiKey,
          envVarName: spec.envVarName,
          adapter: this.kind,
          endpoint: check.normalized,
          modelName: config.modelName,
          latencyMs,
          availableModels: this.recommendedModels,
          message: hasApiKey
            ? `${this.label} rejected ${spec.envVarName} (HTTP ${res.status}). Check that your free token is valid and has inference permissions.`
            : `${this.label} endpoint is online (${latencyMs} ms). Add your free ${spec.envVarName} in Vercel Environment Variables or Settings > Secrets.`,
          checkedAt: new Date().toISOString(),
        };
      }

      if (!res.ok) {
        return {
          configured: true,
          connected: false,
          endpointReachable: false,
          hasApiKey,
          requiresApiKey: spec.requiresApiKey,
          envVarName: spec.envVarName,
          adapter: this.kind,
          endpoint: check.normalized,
          modelName: config.modelName,
          latencyMs,
          availableModels: this.recommendedModels,
          message: `${this.label} responded with HTTP ${res.status} ${res.statusText}.`,
          checkedAt: new Date().toISOString(),
        };
      }

      const payload = (await res.json().catch(() => ({}))) as { data?: Array<{ id?: string }> };
      const remoteModels = (payload.data || [])
        .map((m) => m.id)
        .filter((id): id is string => Boolean(id));

      let availableModels: string[] = this.recommendedModels;
      if (this.kind === 'openrouter_free') {
        const liveFree = remoteModels.filter(
          (id) =>
            !id.startsWith('~') &&
            (id.endsWith(':free') || id === 'openrouter/free') &&
            !/lyria|toolcall|lfm-3-1\.7b/i.test(id)
        );
        availableModels = Array.from(new Set([...this.recommendedModels, ...liveFree])).slice(0, 14);
      } else if (this.kind === 'huggingface') {
        const liveCoder = remoteModels.filter((id) => /coder|qwen|deepseek/i.test(id));
        availableModels = Array.from(new Set([...this.recommendedModels, ...liveCoder])).slice(0, 14);
      } else if (remoteModels.length > 0) {
        availableModels = Array.from(new Set([...this.recommendedModels, ...remoteModels])).slice(0, 14);
      }

      const policyCheck = validateFreeTierPolicy(this.kind, config.modelName);
      if (!policyCheck.ok) {
        return {
          configured: true,
          connected: false,
          endpointReachable: true,
          hasApiKey,
          requiresApiKey: spec.requiresApiKey,
          envVarName: spec.envVarName,
          adapter: this.kind,
          endpoint: check.normalized,
          modelName: config.modelName,
          latencyMs,
          availableModels,
          message: policyCheck.error || 'Selected model violates free-tier policy.',
          checkedAt: new Date().toISOString(),
        };
      }

      const ready = !spec.requiresApiKey || hasApiKey;
      const modelFound =
        !config.modelName ||
        remoteModels.length === 0 ||
        remoteModels.includes(config.modelName);

      if (ready && spec.requiresApiKey && config.modelName.trim()) {
        const probe = await this.verifyInferenceCapability(base, config, Boolean(options?.force));
        if (!probe.ok) {
          return {
            configured: true,
            connected: false,
            endpointReachable: true,
            hasApiKey,
            requiresApiKey: spec.requiresApiKey,
            envVarName: spec.envVarName,
            adapter: this.kind,
            endpoint: check.normalized,
            modelName: config.modelName,
            latencyMs: probe.latencyMs,
            availableModels,
            message:
              probe.message ||
              `${this.label} reached ${config.modelName}, but inference probe did not succeed.`,
            checkedAt: new Date().toISOString(),
          };
        }
        return {
          configured: true,
          connected: true,
          endpointReachable: true,
          hasApiKey,
          requiresApiKey: spec.requiresApiKey,
          envVarName: spec.envVarName,
          adapter: this.kind,
          endpoint: check.normalized,
          modelName: config.modelName,
          latencyMs: probe.latencyMs,
          availableModels,
          message: `Connected to ${this.label} · ${config.modelName} verified live (${probe.latencyMs} ms).`,
          checkedAt: new Date().toISOString(),
        };
      }

      const isReady = ready && Boolean(config.modelName.trim());

      return {
        configured: true,
        connected: isReady,
        endpointReachable: true,
        hasApiKey,
        requiresApiKey: spec.requiresApiKey,
        envVarName: spec.envVarName,
        adapter: this.kind,
        endpoint: check.normalized,
        modelName: config.modelName,
        latencyMs,
        availableModels,
        message: !config.modelName.trim()
          ? `${this.label} is online (${latencyMs} ms), but no model identifier is selected.`
          : ready
            ? modelFound
              ? `Connected to ${this.label} · ${config.modelName} is live (${latencyMs} ms).`
              : `Connected to ${this.label}, but "${config.modelName}" was not listed in the live catalog. Pick a live model below.`
            : `${this.label} is online (${latencyMs} ms)${modelFound ? ` — ${config.modelName} is listed` : ''}. Add your free ${spec.envVarName} in Vercel Environment Variables or Settings > Secrets to start generating responses.`,
        checkedAt: new Date().toISOString(),
      };
    } catch (err) {
      return {
        configured: true,
        connected: false,
        endpointReachable: false,
        hasApiKey,
        requiresApiKey: spec.requiresApiKey,
        envVarName: spec.envVarName,
        adapter: this.kind,
        endpoint: check.normalized,
        modelName: config.modelName,
        latencyMs: null,
        availableModels: this.recommendedModels,
        message: formatConnectionError(err, check.normalized),
        checkedAt: new Date().toISOString(),
      };
    }
  }

  private buildRequestBody(
    model: string,
    messages: InferenceMessage[],
    stream: boolean,
    omitReasoning = false
  ): Record<string, unknown> {
    const body: Record<string, unknown> = {
      model,
      messages,
      stream,
    };
    if (this.kind === 'openrouter_free' && !omitReasoning) {
      // Bound thinking tokens on reasoning-enabled :free models so code starts streaming quickly
      body.reasoning = { effort: 'low' };
    }
    return body;
  }

  private async postChatCompletions(
    base: string,
    config: EngineConfigStored,
    messages: InferenceMessage[],
    stream: boolean,
    signal: AbortSignal
  ): Promise<{ res: Response; preReadErrorDetail?: string }> {
    const model = config.modelName.trim();
    const res = await fetch(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: buildHeaders(config, this.extraHeaders),
      body: JSON.stringify(this.buildRequestBody(model, messages, stream, false)),
      signal,
    });

    if (res.status === 400 && this.kind === 'openrouter_free') {
      const detail = await res.text().catch(() => '');
      if (/reasoning|unknown|unrecognized|extra_forbidden|unsupported/i.test(detail)) {
        const retryRes = await fetch(`${base}/v1/chat/completions`, {
          method: 'POST',
          headers: buildHeaders(config, this.extraHeaders),
          body: JSON.stringify(this.buildRequestBody(model, messages, stream, true)),
          signal,
        });
        return { res: retryRes };
      }
      return { res, preReadErrorDetail: detail };
    }

    return { res };
  }

  private async fetchNonStreamingCompletion(
    base: string,
    config: EngineConfigStored,
    options: StreamInferenceOptions,
    fallbackBudgetMs: number
  ): Promise<string> {
    const policy = validateFreeTierPolicy(this.kind, config.modelName);
    if (!policy.ok) {
      throw new Error(policy.error || 'Blocked non-free model request.');
    }
    const spec = getAdapterSecretSpec(this.kind);
    const boundedMs = Math.min(Math.max(fallbackBudgetMs, 8000), 25000);
    const streamCtx = createStreamAbortContext(boundedMs, options.signal);

    try {
      const { res, preReadErrorDetail } = await this.postChatCompletions(
        base,
        config,
        options.messages,
        false,
        streamCtx.signal
      );
      streamCtx.markHeadersReceived();

      if (!res.ok) {
        const detail = preReadErrorDetail ?? (await res.text().catch(() => ''));
        throw new Error(
          formatUpstreamHttpError(
            this.label,
            res.status,
            detail,
            spec.envVarName,
            config.modelName.trim(),
            this.recommendedModels
          )
        );
      }

      const payload = await res.json().catch(() => null);
      const extracted = extractCompletionTextFromJson(payload);
      if (extracted.error) {
        throw new Error(`${this.label} error: ${extracted.error}`);
      }
      if (!extracted.text.trim()) {
        throw new Error(
          `${this.label} returned an empty completion for "${config.modelName.trim()}". Try selecting another live model in Engine & Models.`
        );
      }
      options.onToken(extracted.text);
      return extracted.text;
    } catch (err) {
      if (streamCtx.wasTimedOut()) {
        throw new Error(
          `${this.label} (${config.modelName.trim()}) fallback request timed out after ${Math.round(boundedMs / 1000)}s. Try switching to "nvidia/nemotron-3.5-lightning:free" or "openrouter/free" in Engine & Models.`
        );
      }
      throw err;
    } finally {
      streamCtx.dispose();
    }
  }

  async streamChat(config: EngineConfigStored, options: StreamInferenceOptions): Promise<string> {
    const spec = getAdapterSecretSpec(this.kind);
    const check = validateModelEndpoint(config.endpoint);
    if (!check.ok || !check.normalized || !config.modelName.trim()) {
      throw new Error('ENGINE_UNCONFIGURED');
    }

    const policy = validateFreeTierPolicy(this.kind, config.modelName);
    if (!policy.ok) {
      throw new Error(policy.error || 'Blocked non-free model request.');
    }

    const base = check.normalized.replace(/\/v1$/, '');
    const startedAt = Date.now();
    const totalBudgetMs = Math.min(Math.max(config.timeoutMs, 15000), 95000);
    let streamFailure: Error | null = null;
    let shouldAllowFallback = false;
    const streamCtx = createStreamAbortContext(totalBudgetMs, options.signal);

    try {
      const { res, preReadErrorDetail } = await this.postChatCompletions(
        base,
        config,
        options.messages,
        true,
        streamCtx.signal
      );
      streamCtx.markHeadersReceived();

      if (!res.ok) {
        const detail = preReadErrorDetail ?? (await res.text().catch(() => ''));
        const fatalError = new Error(
          formatUpstreamHttpError(
            this.label,
            res.status,
            detail,
            spec.envVarName,
            config.modelName.trim(),
            this.recommendedModels
          )
        );
        // Never retry or fall back on client/auth/quota/rate-limit/missing-model HTTP errors
        if (res.status >= 400 && res.status < 500) {
          throw fatalError;
        }
        streamFailure = fatalError;
        shouldAllowFallback = true;
      } else {
        const contentType = (res.headers.get('content-type') || '').toLowerCase();
        if (contentType.includes('application/json')) {
          const payload = await res.json().catch(() => null);
          const extracted = extractCompletionTextFromJson(payload);
          if (extracted.error) {
            throw new Error(`${this.label} error: ${extracted.error}`);
          }
          if (extracted.text.trim()) {
            streamCtx.markActivity(true);
            options.onToken(extracted.text);
            return extracted.text;
          }
          shouldAllowFallback = true;
        } else if (res.body) {
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';
          let fullText = '';

          const handleSseLine = (line: string) => {
            const trimmed = line.trim();
            if (!trimmed || trimmed.startsWith(':')) return;
            const raw = trimmed.startsWith('data:') ? trimmed.slice(5).trim() : trimmed;
            if (!raw || raw === '[DONE]') return;
            const parsed = JSON.parse(raw) as {
              choices?: Array<{ delta?: { reasoning?: unknown; reasoning_content?: unknown } }>;
            };
            const extracted = extractCompletionTextFromJson(parsed);
            if (extracted.error) {
              throw new Error(extracted.error);
            }
            if (extracted.text) {
              streamCtx.markActivity(true);
              fullText += extracted.text;
              options.onToken(extracted.text);
            } else {
              const delta = parsed.choices?.[0]?.delta;
              if (delta && (delta.reasoning || delta.reasoning_content)) {
                streamCtx.markActivity(false);
              }
            }
          };

          try {
            while (true) {
              const { value, done } = await reader.read();
              if (done) break;
              buffer += decoder.decode(value, { stream: true });

              const lines = buffer.split(/\r?\n/);
              buffer = lines.pop() ?? '';

              for (const line of lines) {
                try {
                  handleSseLine(line);
                } catch (parseErr) {
                  if (parseErr instanceof Error && !parseErr.message.includes('JSON')) {
                    throw parseErr;
                  }
                }
              }
            }

            buffer += decoder.decode();
            if (buffer.trim()) {
              for (const line of buffer.split(/\r?\n/)) {
                try {
                  handleSseLine(line);
                } catch (parseErr) {
                  if (parseErr instanceof Error && !parseErr.message.includes('JSON')) {
                    throw parseErr;
                  }
                }
              }
            }
          } finally {
            streamCtx.abort();
            void reader.cancel().catch(() => {});
          }

          if (fullText.trim().length > 0) {
            return fullText;
          }
          shouldAllowFallback = Date.now() - startedAt < 25000;
        }
      }
    } catch (err) {
      if (options.signal?.aborted) {
        throw err;
      }
      if (streamCtx.wasTimedOut() || (err instanceof Error && err.name === 'AbortError')) {
        const why = streamCtx.timeoutReason();
        const reasonDetail =
          why === 'connect'
            ? 'upstream did not respond in 15s'
            : why === 'first_token'
              ? 'no response tokens arrived in time'
              : why === 'idle'
                ? 'stream stalled mid-response'
                : `exceeded ${Math.round(totalBudgetMs / 1000)}s limit`;
        throw new Error(
          `${this.label} (${config.modelName.trim()}) timed out (${reasonDetail}). Switch to "nvidia/nemotron-3.5-lightning:free" or "openrouter/free" in Engine & Models for faster free inference.`
        );
      }
      const msg = err instanceof Error ? err.message : String(err);
      if (/rejected authentication|HTTP 400|HTTP 401|HTTP 402|HTTP 403|HTTP 404|HTTP 429/.test(msg)) {
        throw err;
      }
      streamFailure = err instanceof Error ? err : new Error(msg);
      shouldAllowFallback = Date.now() - startedAt < 25000;
    } finally {
      streamCtx.dispose();
    }

    if (options.signal?.aborted) {
      throw new Error('Generation aborted.');
    }

    const remainingMs = totalBudgetMs - (Date.now() - startedAt);
    if (!shouldAllowFallback || remainingMs < 12000) {
      throw (
        streamFailure ??
        new Error(
          `${this.label} (${config.modelName.trim()}) returned an empty stream. Try retrying or switching to "nvidia/nemotron-3.5-lightning:free".`
        )
      );
    }

    // Bounded non-streaming fallback only if stream closed quickly with 0 tokens and budget remains
    try {
      return await this.fetchNonStreamingCompletion(base, config, options, remainingMs);
    } catch (fallbackErr) {
      if (streamFailure && !(fallbackErr instanceof Error && /rejected authentication|HTTP 40[012349]/.test(fallbackErr.message))) {
        throw fallbackErr instanceof Error ? fallbackErr : streamFailure;
      }
      throw fallbackErr;
    }
  }
}

class CustomCbbossAdapter implements ModelAdapter {
  readonly kind: AdapterKind = 'custom';
  readonly label = 'Custom CBBOSS Server';

  async healthCheck(config: EngineConfigStored): Promise<EngineHealthResult> {
    const spec = getAdapterSecretSpec(this.kind);
    const hasApiKey = Boolean(resolveAdapterApiKey(this.kind));
    const check = validateModelEndpoint(config.endpoint);
    if (!check.ok || !check.normalized) {
      return {
        configured: false,
        connected: false,
        endpointReachable: false,
        hasApiKey,
        requiresApiKey: spec.requiresApiKey,
        envVarName: spec.envVarName,
        adapter: this.kind,
        endpoint: config.endpoint,
        modelName: config.modelName,
        latencyMs: null,
        availableModels: [],
        message: check.error || 'Custom CBBOSS server endpoint URL is required.',
        checkedAt: new Date().toISOString(),
      };
    }

    const started = Date.now();
    try {
      const res = await fetchWithTimeout(
        `${check.normalized}/health`,
        { method: 'GET', headers: buildHeaders(config) },
        Math.min(config.timeoutMs, 8000)
      );
      const latencyMs = Date.now() - started;

      if (!res.ok) {
        return {
          configured: true,
          connected: false,
          endpointReachable: false,
          hasApiKey,
          requiresApiKey: spec.requiresApiKey,
          envVarName: spec.envVarName,
          adapter: this.kind,
          endpoint: check.normalized,
          modelName: config.modelName,
          latencyMs,
          availableModels: [],
          message: `CBBOSS server responded with HTTP ${res.status} ${res.statusText}.`,
          checkedAt: new Date().toISOString(),
        };
      }

      const payload = (await res.json().catch(() => ({}))) as { models?: string[] };
      const availableModels = Array.isArray(payload.models) ? payload.models : [];

      return {
        configured: true,
        connected: true,
        endpointReachable: true,
        hasApiKey,
        requiresApiKey: spec.requiresApiKey,
        envVarName: spec.envVarName,
        adapter: this.kind,
        endpoint: check.normalized,
        modelName: config.modelName,
        latencyMs,
        availableModels,
        message: 'Connected to custom CBBOSS inference server.',
        checkedAt: new Date().toISOString(),
      };
    } catch (err) {
      return {
        configured: true,
        connected: false,
        endpointReachable: false,
        hasApiKey,
        requiresApiKey: spec.requiresApiKey,
        envVarName: spec.envVarName,
        adapter: this.kind,
        endpoint: check.normalized,
        modelName: config.modelName,
        latencyMs: null,
        availableModels: [],
        message: formatConnectionError(err, check.normalized),
        checkedAt: new Date().toISOString(),
      };
    }
  }

  async streamChat(config: EngineConfigStored, options: StreamInferenceOptions): Promise<string> {
    const check = validateModelEndpoint(config.endpoint);
    if (!check.ok || !check.normalized) {
      throw new Error('ENGINE_UNCONFIGURED');
    }

    const streamCtx = createStreamAbortContext(config.timeoutMs, options.signal);
    try {
      const res = await fetch(`${check.normalized}/v1/infer`, {
        method: 'POST',
        headers: buildHeaders(config),
        body: JSON.stringify({
          model: config.modelName.trim() || 'cbboss-default',
          messages: options.messages,
          max_context_tokens: config.maxContextTokens,
          stream: true,
        }),
        signal: streamCtx.signal,
      });
      streamCtx.markHeadersReceived();

      if (!res.ok) {
        const detail = await res.text().catch(() => '');
        throw new Error(formatUpstreamHttpError(this.label, res.status, detail, 'CBBOSS_MODEL_API_KEY'));
      }

      const contentType = res.headers.get('content-type') || '';
      if (contentType.includes('application/json')) {
        const data = (await res.json()) as { text?: string; output?: string };
        const text = data.text ?? data.output ?? '';
        if (text) options.onToken(text);
        return text;
      }

      if (!res.body) return '';

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let fullText = '';

      const handleCustomLine = (line: string) => {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) return;
        const raw = trimmed.slice(5).trim();
        if (!raw || raw === '[DONE]') return;
        try {
          const parsed = JSON.parse(raw) as { token?: string; text?: string };
          const delta = parsed.token ?? parsed.text ?? '';
          if (delta) {
            streamCtx.markActivity(true);
            fullText += delta;
            options.onToken(delta);
          }
        } catch {
          // Ignore malformed keepalive lines
        }
      };

      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });

          const lines = buffer.split(/\r?\n/);
          buffer = lines.pop() ?? '';

          for (const line of lines) {
            handleCustomLine(line);
          }
        }

        buffer += decoder.decode();
        if (buffer.trim()) {
          for (const line of buffer.split(/\r?\n/)) {
            handleCustomLine(line);
          }
        }
      } finally {
        streamCtx.abort();
        void reader.cancel().catch(() => {});
      }

      return fullText;
    } finally {
      streamCtx.dispose();
    }
  }
}

// Verified live open-source coding models
const OPENROUTER_FREE_CODING_MODELS = [
  'nvidia/nemotron-3.5-lightning:free',
  'nvidia/nemotron-3.5-super-vl:free',
  'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free',
  'nvidia/nemotron-3-ultra-550b-a55b:free',
  'recursive/flint-v1.1:free',
  'openrouter/free',
];

const GROQ_FREE_CODING_MODELS = [
  'qwen/qwen3-32b',
  'openai/gpt-oss-120b',
  'llama-3.3-70b-versatile',
];

const HF_CODING_MODELS = [
  'Qwen/Qwen3-Coder-Next',
  'Qwen/Qwen3-Coder-30B-A3B-Instruct',
  'Qwen/Qwen2.5-Coder-32B-Instruct',
  'deepseek-ai/DeepSeek-V4.1-Flash',
  'Qwen/Qwen4-35B-A3B',
];

const REGISTRY: Record<AdapterKind, ModelAdapter> = {
  unconfigured: new UnconfiguredAdapter(),
  openrouter_free: new OpenAICompatAdapter(
    'openrouter_free',
    'OpenRouter (:free)',
    { 'X-Title': 'CBBOSS AI' },
    OPENROUTER_FREE_CODING_MODELS
  ),
  groq_free: new OpenAICompatAdapter(
    'groq_free',
    'Groq Free Tier',
    undefined,
    GROQ_FREE_CODING_MODELS
  ),
  huggingface: new OpenAICompatAdapter(
    'huggingface',
    'Hugging Face Router',
    undefined,
    HF_CODING_MODELS
  ),
  ollama: new OllamaAdapter(),
  llamacpp: new OpenAICompatAdapter('llamacpp', 'llama.cpp Server'),
  vllm: new OpenAICompatAdapter('vllm', 'vLLM Server'),
  tgi: new OpenAICompatAdapter('tgi', 'Hugging Face TGI'),
  custom: new CustomCbbossAdapter(),
};

export function getModelAdapter(kind: AdapterKind): ModelAdapter {
  return REGISTRY[kind] ?? REGISTRY.unconfigured;
}

export function listAdapterMetadata() {
  return [
    {
      kind: 'openrouter_free' as AdapterKind,
      label: 'OpenRouter (:free)',
      hosting: 'Genuinely Free Tier · Primary Recommended',
      envVarName: 'OPENROUTER_API_KEY',
      tokenUrl: 'https://openrouter.ai/keys',
      defaultEndpoint: 'https://openrouter.ai/api/v1',
      defaultModel: 'nvidia/nemotron-3.5-lightning:free',
      recommendedModels: OPENROUTER_FREE_CODING_MODELS,
      protocol: 'Strict :free Tier Only (/v1/chat/completions)',
      description:
        'Zero-cost `:free` open-weight models (Nemotron 3.5 Lightning default for fast live coding, Nemotron 3.5 Super, Nemotron 3 Nano, or openrouter/free). Paid models are strictly blocked.',
    },
    {
      kind: 'groq_free' as AdapterKind,
      label: 'Groq Free Tier',
      hosting: 'Genuinely Free Tier · Ultra-Fast LPU',
      envVarName: 'GROQ_API_KEY',
      tokenUrl: 'https://console.groq.com/keys',
      defaultEndpoint: 'https://api.groq.com/openai/v1',
      defaultModel: 'qwen/qwen3-32b',
      recommendedModels: GROQ_FREE_CODING_MODELS,
      protocol: 'Groq Free OpenAI-Compatible (/v1/chat/completions)',
      description:
        'No-card free LPU inference with high token speed for Qwen3-32B, GPT-OSS-120B, and Llama-3.3-70B.',
    },
    {
      kind: 'huggingface' as AdapterKind,
      label: 'Hugging Face Router (Optional)',
      hosting: 'Optional Provider · Subject to HF Account Credits',
      envVarName: 'HF_TOKEN',
      tokenUrl: 'https://huggingface.co/settings/tokens',
      defaultEndpoint: 'https://router.huggingface.co/v1',
      defaultModel: 'Qwen/Qwen3-Coder-Next',
      recommendedModels: HF_CODING_MODELS,
      protocol: 'Open-Weight Inference Router (/v1/chat/completions)',
      description:
        'Optional Hugging Face Inference Providers gateway. Free HF accounts have minimal/zero monthly inference allowance (returns HTTP 402 once exhausted).',
    },
    {
      kind: 'ollama' as AdapterKind,
      label: 'Ollama',
      hosting: 'Self-Hosted / Cloud GPU Tunnel',
      envVarName: 'CBBOSS_MODEL_API_KEY',
      tokenUrl: '',
      defaultEndpoint: 'http://127.0.0.1:11434',
      defaultModel: 'qwen2.5-coder:32b',
      recommendedModels: ['qwen2.5-coder:32b', 'qwen2.5-coder:14b', 'deepseek-coder-v2:16b'],
      protocol: 'Ollama HTTP NDJSON (/api/chat)',
      description:
        'Optional self-hosted GGUF runtime for local GPUs or free Colab/Kaggle tunnels.',
    },
    {
      kind: 'llamacpp' as AdapterKind,
      label: 'llama.cpp Server',
      hosting: 'Self-Hosted / Cloud GPU Tunnel',
      envVarName: 'CBBOSS_MODEL_API_KEY',
      tokenUrl: '',
      defaultEndpoint: 'http://127.0.0.1:8080',
      defaultModel: 'qwen2.5-coder-14b-instruct',
      recommendedModels: ['qwen2.5-coder-14b-instruct'],
      protocol: '/v1/chat/completions SSE',
      description: 'Lightweight C++ inference engine for quantized GGUF weights.',
    },
    {
      kind: 'vllm' as AdapterKind,
      label: 'vLLM',
      hosting: 'Self-Hosted / Free GPU Notebook',
      envVarName: 'CBBOSS_MODEL_API_KEY',
      tokenUrl: '',
      defaultEndpoint: 'http://127.0.0.1:8000',
      defaultModel: 'Qwen/Qwen3-Coder-30B-A3B-Instruct',
      recommendedModels: ['Qwen/Qwen3-Coder-30B-A3B-Instruct', 'Qwen/Qwen2.5-Coder-14B-Instruct'],
      protocol: '/v1/chat/completions SSE',
      description: 'High-throughput GPU server with PagedAttention for Hugging Face & LoRA weights.',
    },
    {
      kind: 'tgi' as AdapterKind,
      label: 'Hugging Face TGI',
      hosting: 'Self-Hosted / HF Spaces Free',
      envVarName: 'CBBOSS_MODEL_API_KEY',
      tokenUrl: '',
      defaultEndpoint: 'http://127.0.0.1:8080',
      defaultModel: 'Qwen/Qwen2.5-Coder-7B-Instruct',
      recommendedModels: ['Qwen/Qwen2.5-Coder-7B-Instruct'],
      protocol: '/v1/chat/completions SSE',
      description: 'Self-hosted Text Generation Inference runtime for safetensors checkpoints.',
    },
    {
      kind: 'custom' as AdapterKind,
      label: 'Custom CBBOSS Server',
      hosting: 'Independent Native Runtime',
      envVarName: 'CBBOSS_MODEL_API_KEY',
      tokenUrl: '',
      defaultEndpoint: 'http://127.0.0.1:9000',
      defaultModel: 'cbboss-v0.1',
      recommendedModels: ['cbboss-v0.1'],
      protocol: 'Native CBBOSS (/health, /v1/infer)',
      description: 'Connect your own FastAPI/PyTorch or Rust CBBOSS model server.',
    },
    {
      kind: 'unconfigured' as AdapterKind,
      label: 'Offline Mode',
      hosting: 'No Model Connected',
      envVarName: 'CBBOSS_MODEL_API_KEY',
      tokenUrl: '',
      defaultEndpoint: '',
      defaultModel: '',
      recommendedModels: [],
      protocol: 'None',
      description:
        'Disable remote inference. Static analyzers, JS/TS sandbox, HTML preview, RAG, and training tools remain active.',
    },
  ];
}
