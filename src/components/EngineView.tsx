import { useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  KeyRound,
  Layers,
  RefreshCw,
  Save,
  Server,
  ShieldCheck,
} from 'lucide-react';
import type {
  AdapterKind,
  EngineConfigPublic,
  EngineHealthResult,
} from '../shared/types';
import { api, type AdapterMetadata } from '../lib/api';

interface EngineViewProps {
  config: EngineConfigPublic | null;
  health: EngineHealthResult | null;
  onConfigUpdated: (cfg: EngineConfigPublic) => void;
  onHealthUpdated: (res: EngineHealthResult) => void;
}

export function EngineView({
  config,
  health,
  onConfigUpdated,
  onHealthUpdated,
}: EngineViewProps) {
  const [adapters, setAdapters] = useState<AdapterMetadata[]>([]);
  const [adapter, setAdapter] = useState<AdapterKind>(config?.adapter ?? 'unconfigured');
  const [endpoint, setEndpoint] = useState(config?.endpoint ?? '');
  const [modelName, setModelName] = useState(config?.modelName ?? '');
  const [systemPrompt, setSystemPrompt] = useState(config?.systemPrompt ?? '');
  const [maxContextTokens, setMaxContextTokens] = useState(config?.maxContextTokens ?? 8192);
  const [ragEnabledByDefault, setRagEnabledByDefault] = useState(
    config?.ragEnabledByDefault ?? true
  );
  const [ragTopK, setRagTopK] = useState(config?.ragTopK ?? 4);
  const [timeoutMs, setTimeoutMs] = useState(config?.timeoutMs ?? 60000);
  const [autoVerifyCode, setAutoVerifyCode] = useState(config?.autoVerifyCode ?? true);
  const [autoRepairPass, setAutoRepairPass] = useState(config?.autoRepairPass ?? true);

  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    void api.getAdapters().then(({ adapters: list }) => setAdapters(list)).catch(() => {});
  }, [config?.hasApiKey, config?.adapter, health?.checkedAt]);

  useEffect(() => {
    if (!config) return;
    setAdapter(config.adapter);
    setEndpoint(config.endpoint);
    setModelName(config.modelName);
    setSystemPrompt(config.systemPrompt);
    setMaxContextTokens(config.maxContextTokens);
    setRagEnabledByDefault(config.ragEnabledByDefault);
    setRagTopK(config.ragTopK);
    setTimeoutMs(config.timeoutMs);
    setAutoVerifyCode(config.autoVerifyCode);
    setAutoRepairPass(config.autoRepairPass);
  }, [config]);

  const handleSelectAdapter = (kind: AdapterKind) => {
    setAdapter(kind);
    const meta = adapters.find((a) => a.kind === kind);
    if (kind === 'unconfigured') {
      setEndpoint('');
      setModelName('');
    } else if (meta) {
      setEndpoint(meta.defaultEndpoint);
      if (meta.defaultModel) {
        setModelName(meta.defaultModel);
      }
    }
    setFeedback(null);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setFeedback(null);
    try {
      const { config: saved } = await api.saveEngineConfig({
        adapter,
        endpoint,
        modelName,
        systemPrompt,
        maxContextTokens: Number(maxContextTokens) || 8192,
        ragEnabledByDefault,
        ragTopK: Number(ragTopK) || 4,
        timeoutMs: Number(timeoutMs) || 60000,
        autoVerifyCode,
        autoRepairPass,
      });
      onConfigUpdated(saved);
      const probed = await api.checkEngineHealth({
        adapter: saved.adapter,
        endpoint: saved.endpoint,
        modelName: saved.modelName,
        force: true,
      });
      onHealthUpdated(probed);
      setFeedback({ kind: 'ok', text: 'Provider saved and connection tested.' });
    } catch (err) {
      setFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Failed to save configuration.',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleTestConnection = async () => {
    setTesting(true);
    setFeedback(null);
    try {
      const result = await api.checkEngineHealth({ adapter, endpoint, modelName, force: true });
      onHealthUpdated(result);
      void api.getAdapters().then(({ adapters: list }) => setAdapters(list)).catch(() => {});
    } catch (err) {
      setFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Health check failed.',
      });
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="h-full overflow-y-auto px-4 py-6 sm:px-8">
      <div className="mx-auto max-w-5xl space-y-8">
        <div className="flex flex-wrap items-end justify-between gap-4 border-b border-white/[0.08] pb-5">
          <div>
            <p className="text-xs text-neutral-400">
              Independent Inference Layer · Free Online Open-Source & Self-Hosted Adapters
            </p>
            <h1 className="mt-1 text-2xl font-semibold tracking-tight text-white">
              Engine & Open-Source Model Server
            </h1>
            <p className="mt-1.5 max-w-2xl text-sm text-neutral-400">
              Zero paid APIs or subscriptions required. Prioritize genuinely free providers
              (OpenRouter <code className="font-mono">:free</code> or Groq Free Tier), keep
              Hugging Face optional, or attach any self-hosted runtime.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void handleTestConnection()}
            disabled={testing}
            className="inline-flex items-center gap-2 rounded-lg border border-white/20 bg-white/[0.06] px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-white/15 disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${testing ? 'animate-spin' : ''}`} />
            <span>{testing ? 'Probing...' : 'Test Connection'}</span>
          </button>
        </div>

        {/* Live Health Probe Panel */}
        <div className="glass-surface rounded-xl p-5">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex items-start gap-3">
              {health?.connected ? (
                <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-400" />
              ) : (
                <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-400" />
              )}
              <div>
                <div className="flex flex-wrap items-center gap-2 text-sm font-semibold text-white">
                  <span>
                    {health?.connected
                      ? 'Model Server Connected'
                      : config?.adapter === 'unconfigured'
                        ? 'Offline Mode'
                        : health?.endpointReachable && health.requiresApiKey && !health.hasApiKey
                          ? `Endpoint Online · Missing ${health.envVarName || 'API Token'}`
                          : config?.requiresApiKey && !config.hasApiKey
                            ? `Missing ${config.envVarName || 'API Token'}`
                            : 'Model Server Disconnected'}
                  </span>
                  {health?.latencyMs !== null && health?.latencyMs !== undefined && (
                    <span className="font-mono text-xs font-normal text-neutral-400 tabular-nums">
                      · {health.latencyMs} ms
                    </span>
                  )}
                </div>
                <p className="mt-1 text-xs leading-relaxed text-neutral-300">
                  {health?.message ||
                    'Click "Test Connection" to run a live server-side probe against your configured model endpoint.'}
                </p>
              </div>
            </div>
            {health?.checkedAt && (
              <span className="font-mono text-[11px] text-neutral-500 tabular-nums">
                Checked {new Date(health.checkedAt).toLocaleTimeString()}
              </span>
            )}
          </div>

          {health?.availableModels && health.availableModels.length > 0 && (
            <div className="mt-4 border-t border-white/[0.08] pt-3.5">
              <p className="text-xs text-neutral-400">
                Available models on endpoint (click to select):
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                {health.availableModels.map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setModelName(m)}
                    className={`rounded-md border px-2.5 py-1 font-mono text-xs transition-colors ${
                      modelName === m
                        ? 'border-white bg-white text-black font-medium'
                        : 'border-white/15 bg-black/40 text-neutral-300 hover:border-white/35 hover:text-white'
                    }`}
                  >
                    {m}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Adapter Selection Grid */}
        <section className="space-y-3">
          <h2 className="text-sm font-semibold text-white">1. Select Replaceable Adapter</h2>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {adapters.map((item) => {
              const selected = adapter === item.kind;
              const isCloud =
                item.kind === 'openrouter_free' ||
                item.kind === 'groq_free' ||
                item.kind === 'huggingface';
              return (
                <button
                  key={item.kind}
                  type="button"
                  onClick={() => handleSelectAdapter(item.kind)}
                  className={`flex flex-col rounded-xl border p-4 text-left transition-colors ${
                    selected
                      ? 'border-white bg-white/[0.08]'
                      : 'border-white/[0.08] bg-white/[0.02] hover:border-white/25 hover:bg-white/[0.04]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-white">{item.label}</span>
                    {selected ? (
                      <span className="text-[11px] font-medium text-white">Selected</span>
                    ) : isCloud ? (
                      <span
                        className={`font-mono text-[10px] ${
                          item.hasApiKey ? 'text-emerald-400' : 'text-amber-400'
                        }`}
                      >
                        {item.hasApiKey ? 'Key ready' : `Needs ${item.envVarName}`}
                      </span>
                    ) : null}
                  </div>
                  <span className="mt-1 text-[11px] text-neutral-300">{item.hosting}</span>
                  <span className="mt-0.5 font-mono text-[10px] text-neutral-500">
                    {item.protocol}
                  </span>
                  <p className="mt-2 text-xs leading-relaxed text-neutral-400">
                    {item.description}
                  </p>
                </button>
              );
            })}
          </div>
        </section>

        {/* Server Endpoint Configuration Form */}
        <form onSubmit={(e) => void handleSave(e)} className="space-y-6 border-t border-white/[0.08] pt-6">
          <h2 className="text-sm font-semibold text-white">2. Server Connection & Runtime Parameters</h2>

          <div className="grid gap-4 sm:grid-cols-2">
            <label className="space-y-1.5">
              <span className="block text-xs font-medium text-neutral-300">
                Model Endpoint URL
              </span>
              <input
                type="url"
                value={endpoint}
                onChange={(e) => setEndpoint(e.target.value)}
                disabled={adapter === 'unconfigured'}
                placeholder="https://openrouter.ai/api/v1"
                className="w-full rounded-lg border border-white/15 bg-black/50 px-3 py-2 font-mono text-xs text-white placeholder:text-neutral-600 focus:border-white/40 focus:outline-none disabled:opacity-40"
              />
            </label>

            <label className="space-y-1.5">
              <span className="block text-xs font-medium text-neutral-300">
                Model Identifier
              </span>
              <input
                type="text"
                value={modelName}
                onChange={(e) => setModelName(e.target.value)}
                disabled={adapter === 'unconfigured'}
                placeholder="meta/muse-ember-1.1:free"
                className="w-full rounded-lg border border-white/15 bg-black/50 px-3 py-2 font-mono text-xs text-white placeholder:text-neutral-600 focus:border-white/40 focus:outline-none disabled:opacity-40"
              />
              {adapter === 'openrouter_free' && (
                <span className="block text-[11px] text-neutral-400">
                  Zero-cost safeguard: only <code className="font-mono text-white">:free</code> models or{' '}
                  <code className="font-mono text-white">openrouter/free</code> are allowed.
                </span>
              )}
            </label>

            {(() => {
              const activeMeta = adapters.find((a) => a.kind === adapter);
              const envVar = activeMeta?.envVarName || (config?.adapter === adapter ? config.envVarName : '');
              const tokenUrl = activeMeta?.tokenUrl || '';
              const isSafeTokenUrl = tokenUrl.startsWith('https://');
              const isCloudFree =
                adapter === 'huggingface' || adapter === 'openrouter_free' || adapter === 'groq_free';
              const isCurrentSaved = config?.adapter === adapter;
              const secretPresent =
                typeof activeMeta?.hasApiKey === 'boolean'
                  ? activeMeta.hasApiKey
                  : isCurrentSaved
                    ? Boolean(config?.hasApiKey)
                    : false;

              return (
                <div className="space-y-2 rounded-lg border border-white/15 bg-black/40 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-neutral-200">
                      <KeyRound className="h-3.5 w-3.5 text-neutral-400" />
                      <span>Server Secret Status</span>
                    </span>
                    {adapter === 'unconfigured' ? (
                      <span className="font-mono text-[11px] text-neutral-500">Not needed</span>
                    ) : (
                      <span
                        className={`font-mono text-[11px] ${
                          secretPresent
                            ? 'text-emerald-400'
                            : isCloudFree
                              ? 'text-amber-400'
                              : 'text-neutral-400'
                        }`}
                      >
                        {secretPresent
                          ? `Configured (${envVar || 'env'})`
                          : isCloudFree
                            ? `Missing ${envVar}`
                            : 'Optional (not set)'}
                      </span>
                    )}
                  </div>

                  {adapter === 'unconfigured' ? (
                    <p className="text-[11px] leading-relaxed text-neutral-500">
                      Offline mode uses local memory, BM25 RAG, and static code analysis with no external requests.
                    </p>
                  ) : isCloudFree ? (
                    <div className="space-y-1.5 text-[11px] leading-relaxed text-neutral-400">
                      <p>
                        Credentials are read strictly from server environment variables and are never entered or exposed in browser code.
                      </p>
                      <ol className="list-decimal space-y-0.5 pl-4 text-neutral-300">
                        <li>
                          Create a free token
                          {isSafeTokenUrl && (
                            <>
                              {' '}at{' '}
                              <a
                                href={tokenUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 text-white underline underline-offset-2 hover:text-neutral-300"
                              >
                                <span>{new URL(tokenUrl).hostname}</span>
                                <ExternalLink className="h-3 w-3" />
                              </a>
                            </>
                          )}
                          .
                        </li>
                        <li>
                          Add <code className="font-mono text-white">{envVar}</code> in{' '}
                          <span className="text-white">Settings &gt; Secrets</span> (or{' '}
                          <code className="font-mono">.env</code> when self-hosted).
                        </li>
                        <li>Save configuration and click Test Connection.</li>
                      </ol>
                    </div>
                  ) : (
                    <p className="text-[11px] leading-relaxed text-neutral-400">
                      Self-hosted servers work without a token by default. If your endpoint requires Bearer auth, set{' '}
                      <code className="font-mono text-neutral-200">{envVar || 'CBBOSS_MODEL_API_KEY'}</code>{' '}
                      in server environment secrets.
                    </p>
                  )}
                </div>
              );
            })()}

            <div className="grid grid-cols-3 gap-3">
              <label className="space-y-1.5">
                <span className="block text-xs font-medium text-neutral-300">Context</span>
                <input
                  type="number"
                  min={512}
                  max={262144}
                  step={512}
                  value={maxContextTokens}
                  onChange={(e) => setMaxContextTokens(Number(e.target.value))}
                  className="w-full rounded-lg border border-white/15 bg-black/50 px-2.5 py-2 font-mono text-xs text-white tabular-nums focus:border-white/40 focus:outline-none"
                />
              </label>
              <label className="space-y-1.5">
                <span className="block text-xs font-medium text-neutral-300">RAG Top-K</span>
                <input
                  type="number"
                  min={1}
                  max={12}
                  value={ragTopK}
                  onChange={(e) => setRagTopK(Number(e.target.value))}
                  className="w-full rounded-lg border border-white/15 bg-black/50 px-2.5 py-2 font-mono text-xs text-white tabular-nums focus:border-white/40 focus:outline-none"
                />
              </label>
              <label className="space-y-1.5">
                <span className="block text-xs font-medium text-neutral-300">Timeout (ms)</span>
                <input
                  type="number"
                  min={2000}
                  max={300000}
                  step={1000}
                  value={timeoutMs}
                  onChange={(e) => setTimeoutMs(Number(e.target.value))}
                  className="w-full rounded-lg border border-white/15 bg-black/50 px-2.5 py-2 font-mono text-xs text-white tabular-nums focus:border-white/40 focus:outline-none"
                />
              </label>
            </div>
          </div>

          <label className="block space-y-1.5">
            <span className="block text-xs font-medium text-neutral-300">
              Base System Prompt
            </span>
            <textarea
              rows={3}
              value={systemPrompt}
              onChange={(e) => setSystemPrompt(e.target.value)}
              className="w-full rounded-lg border border-white/15 bg-black/50 p-3 text-xs leading-relaxed text-white focus:border-white/40 focus:outline-none"
            />
          </label>

          {(() => {
            const activeMeta = adapters.find((a) => a.kind === adapter);
            if (!activeMeta || activeMeta.recommendedModels.length === 0) return null;
            return (
              <div className="space-y-2">
                <span className="block text-xs text-neutral-400">
                  Recommended free open-source coding models for {activeMeta.label}:
                </span>
                <div className="flex flex-wrap gap-2">
                  {activeMeta.recommendedModels.map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setModelName(m)}
                      className={`rounded-md border px-2.5 py-1 font-mono text-xs transition-colors ${
                        modelName === m
                          ? 'border-white bg-white text-black font-medium'
                          : 'border-white/15 bg-black/40 text-neutral-300 hover:border-white/35 hover:text-white'
                      }`}
                    >
                      {m}
                    </button>
                  ))}
                </div>
              </div>
            );
          })()}

          <div className="space-y-2.5">
            <label className="flex items-center gap-2.5 text-xs text-neutral-300">
              <input
                type="checkbox"
                checked={ragEnabledByDefault}
                onChange={(e) => setRagEnabledByDefault(e.target.checked)}
                className="h-4 w-4 rounded border-white/25 bg-black"
              />
              <span>Enable local Knowledge Base RAG retrieval by default on new conversations</span>
            </label>
            <label className="flex items-center gap-2.5 text-xs text-neutral-300">
              <input
                type="checkbox"
                checked={autoVerifyCode}
                onChange={(e) => setAutoVerifyCode(e.target.checked)}
                className="h-4 w-4 rounded border-white/25 bg-black"
              />
              <span>
                Automatically run 10-language static syntax, security & dependency analysis on
                generated code blocks
              </span>
            </label>
            <label className="flex items-center gap-2.5 text-xs text-neutral-300">
              <input
                type="checkbox"
                checked={autoRepairPass}
                disabled={!autoVerifyCode}
                onChange={(e) => setAutoRepairPass(e.target.checked)}
                className="h-4 w-4 rounded border-white/25 bg-black disabled:opacity-40"
              />
              <span>
                Run 1 automatic self-correction pass when the static analyzer finds real errors
              </span>
            </label>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-4 border-t border-white/[0.08] pt-4">
            <div className="text-xs">
              {feedback && (
                <span className={feedback.kind === 'ok' ? 'text-emerald-400' : 'text-red-400'}>
                  {feedback.text}
                </span>
              )}
            </div>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-2 rounded-lg bg-white px-4 py-2 text-xs font-semibold text-black transition-colors hover:bg-neutral-200 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <Save className="h-3.5 w-3.5" />
              <span>{saving ? 'Saving...' : 'Save Configuration'}</span>
            </button>
          </div>
        </form>

        {/* Independent Architecture Blueprint */}
        <section className="space-y-3 border-t border-white/[0.08] pt-6 pb-8">
          <h2 className="text-sm font-semibold text-white">3. Replaceable System Architecture</h2>
          <div className="grid gap-4 md:grid-cols-3">
            <div className="glass-subtle rounded-xl p-4 space-y-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-white">
                <Server className="h-4 w-4 text-neutral-300" />
                <span>ModelAdapter Interface</span>
              </div>
              <p className="text-xs leading-relaxed text-neutral-400">
                Swap Ollama, llama.cpp, vLLM, TGI, or your own PyTorch/Rust runtime without
                touching chat memory, RAG, or UI components.
              </p>
              <p className="font-mono text-[11px] text-neutral-500">
                server/engine/ModelAdapter.ts
              </p>
            </div>
            <div className="glass-subtle rounded-xl p-4 space-y-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-white">
                <Layers className="h-4 w-4 text-neutral-300" />
                <span>StorageAdapter & RAG</span>
              </div>
              <p className="text-xs leading-relaxed text-neutral-400">
                Atomic disk persistence in <code className="font-mono">./data</code> behind a
                typed adapter ready for SQLite, Postgres, or pgvector/Qdrant.
              </p>
              <p className="font-mono text-[11px] text-neutral-500">
                server/storage/store.ts · server/rag/
              </p>
            </div>
            <div className="glass-subtle rounded-xl p-4 space-y-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-white">
                <ShieldCheck className="h-4 w-4 text-neutral-300" />
                <span>Server-Side Security Boundary</span>
              </div>
              <p className="text-xs leading-relaxed text-neutral-400">
                Blocks cloud metadata hosts, sanitizes virtual file paths, validates uploads, and
                never returns bearer tokens to browser code.
              </p>
              <p className="font-mono text-[11px] text-neutral-500">
                server/engine/security.ts
              </p>
            </div>
          </div>

          <div className="glass-subtle rounded-xl p-4">
            <div className="flex items-center gap-2 text-xs font-semibold text-white">
              <Activity className="h-4 w-4 text-neutral-300" />
              <span>Quick Start: Free Online Open-Source Models (No Local Install)</span>
            </div>
            <pre className="mt-2 overflow-x-auto font-mono text-xs leading-relaxed text-neutral-300">
{`# Add a genuinely free provider key in Settings > Secrets (or .env):
OPENROUTER_API_KEY=sk-or-v1-...  # Primary (:free only): meta/muse-ember-1.1:free
GROQ_API_KEY=gsk_...             # Ultra-fast free tier: qwen/qwen3-32b on api.groq.com
HF_TOKEN=hf_...                  # Optional Hugging Face Router`}
            </pre>
          </div>
        </section>
      </div>
    </div>
  );
}
