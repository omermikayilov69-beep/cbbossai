import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Download,
  Import,
  Plus,
  Save,
  Trash2,
  X,
} from 'lucide-react';
import type {
  DatasetFormat,
  JsonlValidationResult,
  KnowledgeDomain,
  TrainingConfig,
  TrainingSample,
} from '../shared/types';
import { api, type TrainingStateResponse } from '../lib/api';
import { CodeBlock } from './CodeBlock';

interface TrainingViewProps {
  onDataChanged: () => void;
}

export function TrainingView({ onDataChanged }: TrainingViewProps) {
  const [tab, setTab] = useState<'dataset' | 'config' | 'validator'>('dataset');
  const [config, setConfig] = useState<TrainingConfig | null>(null);
  const [samples, setSamples] = useState<TrainingSample[]>([]);
  const [scripts, setScripts] = useState<TrainingStateResponse['scripts'] | null>(null);
  const [activeScript, setActiveScript] = useState<'peft' | 'axolotl' | 'server'>('peft');

  // Add sample state
  const [showAdd, setShowAdd] = useState(false);
  const [domain, setDomain] = useState<KnowledgeDomain>('roblox');
  const [system, setSystem] = useState(
    'You are CBBOSS AI, an independent engineering and Roblox Luau assistant.'
  );
  const [instruction, setInstruction] = useState('');
  const [response, setResponse] = useState('');

  // JSONL validator
  const [jsonlInput, setJsonlInput] = useState(
    '{"messages":[{"role":"system","content":"You are CBBOSS AI."},{"role":"user","content":"What does --!strict do in Luau?"},{"role":"assistant","content":"It enables full static type checking for the script."}]}'
  );
  const [validatorFormat, setValidatorFormat] = useState<DatasetFormat>('chatml');
  const [validationResult, setValidationResult] = useState<JsonlValidationResult | null>(null);

  const [notice, setNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [savingCfg, setSavingCfg] = useState(false);

  const loadState = async () => {
    try {
      const data = await api.getTrainingState();
      setConfig(data.config);
      setSamples(data.samples);
      setScripts(data.scripts);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load training pipeline.');
    }
  };

  useEffect(() => {
    void loadState();
  }, []);

  const handleAddSample = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!instruction.trim() || !response.trim()) return;
    setErrorMsg(null);
    try {
      await api.addTrainingSample({
        domain,
        system,
        instruction,
        response,
        verified: false,
      });
      setInstruction('');
      setResponse('');
      setShowAdd(false);
      await loadState();
      onDataChanged();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not add sample.');
    }
  };

  const handleToggleVerified = async (s: TrainingSample) => {
    await api.updateTrainingSample(s.id, { verified: !s.verified });
    setSamples((prev) =>
      prev.map((item) => (item.id === s.id ? { ...item, verified: !item.verified } : item))
    );
  };

  const handleDeleteSample = async (id: string) => {
    await api.deleteTrainingSample(id);
    setSamples((prev) => prev.filter((item) => item.id !== id));
    onDataChanged();
  };

  const handleImportFromMemory = async () => {
    try {
      const res = await api.importTrainingFromConversations();
      setNotice(
        res.added > 0
          ? `Imported ${res.added} user/assistant turn pair${res.added === 1 ? '' : 's'} from conversation memory.`
          : 'No new real assistant turns found in conversation memory yet (system notices are skipped).'
      );
      await loadState();
      onDataChanged();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Import failed.');
    }
  };

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!config) return;
    setSavingCfg(true);
    setErrorMsg(null);
    try {
      const { updatedAt: _omit, ...payload } = config;
      const res = await api.saveTrainingConfig(payload);
      setConfig(res.config);
      setScripts(res.scripts);
      setNotice('Fine-tuning hyperparameters saved and scripts regenerated.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not save training config.');
    } finally {
      setSavingCfg(false);
    }
  };

  const handleValidateJsonl = async () => {
    setErrorMsg(null);
    try {
      const res = await api.validateJsonl(jsonlInput, validatorFormat);
      setValidationResult(res);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Validation failed.');
    }
  };

  const verifiedCount = samples.filter((s) => s.verified).length;

  return (
    <div className="h-full overflow-y-auto px-4 py-6 sm:px-8">
      <div className="mx-auto max-w-6xl space-y-6 pb-10">
        <div className="flex flex-wrap items-end justify-between gap-4 border-b border-white/[0.08] pb-5">
          <div>
            <p className="text-xs text-neutral-400 tabular-nums">
              Future Model Fine-Tuning Pipeline · {samples.length} sample
              {samples.length === 1 ? '' : 's'} · {verifiedCount} verified · Exports run on your own GPU
            </p>
            <h1 className="mt-1 text-2xl font-semibold tracking-tight text-white">
              Training & Fine-Tuning Studio
            </h1>
            <p className="mt-1 max-w-2xl text-xs leading-relaxed text-neutral-400">
              No custom CBBOSS AI model is trained yet. Curate and verify datasets here, validate
              JSONL schemas, and export reproducible PyTorch QLoRA / Axolotl configs plus a native
              FastAPI inference server.
            </p>
          </div>

          <div className="flex items-center gap-1 rounded-lg border border-white/10 bg-black/40 p-1">
            {(
              [
                ['dataset', 'Dataset'],
                ['config', 'Config & Scripts'],
                ['validator', 'JSONL Validator'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setTab(key)}
                className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  tab === key ? 'bg-white text-black' : 'text-neutral-400 hover:text-white'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {notice && (
          <div className="flex items-center justify-between rounded-lg border border-white/20 bg-white/[0.05] px-4 py-2.5 text-xs text-neutral-200">
            <span>{notice}</span>
            <button type="button" onClick={() => setNotice(null)}>
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {errorMsg && (
          <div className="flex items-center justify-between rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-2.5 text-xs text-red-200">
            <span>{errorMsg}</span>
            <button type="button" onClick={() => setErrorMsg(null)}>
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {tab === 'dataset' && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowAdd((v) => !v)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-white px-3.5 py-2 text-xs font-semibold text-black hover:bg-neutral-200 whitespace-nowrap shrink-0"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>Add Sample</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleImportFromMemory()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 px-3 py-2 text-xs text-neutral-200 hover:bg-white/10 whitespace-nowrap shrink-0"
                >
                  <Import className="h-3.5 w-3.5" />
                  <span>Import from Memory</span>
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <a
                  href={`/api/training/export.jsonl?format=${config?.datasetFormat ?? 'chatml'}`}
                  download
                  className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 px-3 py-2 text-xs text-white hover:bg-white/10 whitespace-nowrap shrink-0"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>Export All ({config?.datasetFormat ?? 'chatml'}.jsonl)</span>
                </a>
                <a
                  href={`/api/training/export.jsonl?format=${config?.datasetFormat ?? 'chatml'}&verified=true`}
                  download
                  className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 px-3 py-2 text-xs text-neutral-300 hover:bg-white/10 hover:text-white whitespace-nowrap shrink-0"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>Verified Only</span>
                </a>
              </div>
            </div>

            {showAdd && (
              <form
                onSubmit={(e) => void handleAddSample(e)}
                className="glass-surface rounded-xl p-5 space-y-3"
              >
                <div className="grid gap-3 sm:grid-cols-3">
                  <select
                    value={domain}
                    onChange={(e) => setDomain(e.target.value as KnowledgeDomain)}
                    className="rounded-lg border border-white/15 bg-[#0d0d0d] px-3 py-2 text-xs text-white"
                  >
                    <option value="roblox">Roblox</option>
                    <option value="luau">Luau</option>
                    <option value="lua">Lua</option>
                    <option value="python">Python</option>
                    <option value="javascript">JavaScript</option>
                    <option value="typescript">TypeScript</option>
                    <option value="cpp">C++</option>
                    <option value="csharp">C#</option>
                    <option value="java">Java</option>
                    <option value="web">HTML & CSS</option>
                    <option value="architecture">Architecture</option>
                    <option value="general">General</option>
                  </select>
                  <input
                    type="text"
                    value={system}
                    onChange={(e) => setSystem(e.target.value)}
                    placeholder="System prompt"
                    className="sm:col-span-2 rounded-lg border border-white/15 bg-black/50 px-3 py-2 text-xs text-white"
                  />
                </div>
                <textarea
                  required
                  rows={2}
                  value={instruction}
                  onChange={(e) => setInstruction(e.target.value)}
                  placeholder="User instruction / question"
                  className="w-full rounded-lg border border-white/15 bg-black/50 p-3 text-xs text-white"
                />
                <textarea
                  required
                  rows={4}
                  value={response}
                  onChange={(e) => setResponse(e.target.value)}
                  placeholder="Target ideal CBBOSS AI response"
                  className="w-full rounded-lg border border-white/15 bg-black/50 p-3 font-mono text-xs text-white"
                />
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setShowAdd(false)}
                    className="rounded-lg border border-white/15 px-3 py-1.5 text-xs text-neutral-300"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="rounded-lg bg-white px-4 py-1.5 text-xs font-semibold text-black"
                  >
                    Save Sample
                  </button>
                </div>
              </form>
            )}

            <div className="divide-y divide-white/[0.08] rounded-xl border border-white/[0.09] bg-white/[0.015]">
              {samples.length === 0 ? (
                <p className="p-8 text-center text-xs text-neutral-500">
                  No training samples curated yet.
                </p>
              ) : (
                samples.map((s) => (
                  <div key={s.id} className="p-4 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="text-neutral-400 capitalize">
                        {s.domain} · {s.verified ? 'Verified' : 'Unverified'}
                      </span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void handleToggleVerified(s)}
                          className={`inline-flex items-center gap-1 rounded border px-2 py-1 text-[11px] transition-colors ${
                            s.verified
                              ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                              : 'border-white/15 text-neutral-400 hover:text-white'
                          }`}
                        >
                          <CheckCircle2 className="h-3 w-3" />
                          <span>{s.verified ? 'Verified' : 'Mark Verified'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteSample(s.id)}
                          className="rounded p-1 text-neutral-500 hover:bg-white/10 hover:text-white"
                          aria-label="Delete sample"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                    <p className="text-sm font-medium text-white">{s.instruction}</p>
                    <p className="whitespace-pre-wrap font-mono text-xs leading-relaxed text-neutral-400">
                      {s.response}
                    </p>
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {tab === 'config' && config && (
          <div className="space-y-6">
            <form
              onSubmit={(e) => void handleSaveConfig(e)}
              className="glass-surface rounded-xl p-5 space-y-4"
            >
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                <label className="space-y-1">
                  <span className="text-xs text-neutral-400">Run Name</span>
                  <input
                    type="text"
                    value={config.runName}
                    onChange={(e) => setConfig({ ...config, runName: e.target.value })}
                    className="w-full rounded-lg border border-white/15 bg-black/50 px-3 py-2 font-mono text-xs text-white"
                  />
                </label>
                <label className="space-y-1 sm:col-span-2">
                  <span className="text-xs text-neutral-400">Open-Weight Base Model</span>
                  <input
                    type="text"
                    value={config.baseModel}
                    onChange={(e) => setConfig({ ...config, baseModel: e.target.value })}
                    className="w-full rounded-lg border border-white/15 bg-black/50 px-3 py-2 font-mono text-xs text-white"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-xs text-neutral-400">Dataset Format</span>
                  <select
                    value={config.datasetFormat}
                    onChange={(e) =>
                      setConfig({ ...config, datasetFormat: e.target.value as DatasetFormat })
                    }
                    className="w-full rounded-lg border border-white/15 bg-[#0d0d0d] px-3 py-2 text-xs text-white"
                  >
                    <option value="chatml">ChatML</option>
                    <option value="alpaca">Alpaca</option>
                    <option value="sharegpt">ShareGPT</option>
                  </select>
                </label>

                <label className="space-y-1">
                  <span className="text-xs text-neutral-400">Method</span>
                  <select
                    value={config.method}
                    onChange={(e) =>
                      setConfig({
                        ...config,
                        method: e.target.value as TrainingConfig['method'],
                      })
                    }
                    className="w-full rounded-lg border border-white/15 bg-[#0d0d0d] px-3 py-2 text-xs text-white"
                  >
                    <option value="qlora">QLoRA</option>
                    <option value="lora">LoRA</option>
                    <option value="full">Full Fine-Tune</option>
                  </select>
                </label>
                <label className="space-y-1">
                  <span className="text-xs text-neutral-400">Quantization</span>
                  <select
                    value={config.quantization}
                    onChange={(e) =>
                      setConfig({
                        ...config,
                        quantization: e.target.value as TrainingConfig['quantization'],
                      })
                    }
                    className="w-full rounded-lg border border-white/15 bg-[#0d0d0d] px-3 py-2 text-xs text-white"
                  >
                    <option value="4bit-nf4">4-bit NF4</option>
                    <option value="8bit">8-bit</option>
                    <option value="bf16">bfloat16</option>
                  </select>
                </label>
                <label className="space-y-1">
                  <span className="text-xs text-neutral-400">LoRA Rank (r)</span>
                  <input
                    type="number"
                    min={4}
                    max={256}
                    value={config.loraR}
                    onChange={(e) => setConfig({ ...config, loraR: Number(e.target.value) })}
                    className="w-full rounded-lg border border-white/15 bg-black/50 px-3 py-2 font-mono text-xs text-white tabular-nums"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-xs text-neutral-400">LoRA Alpha</span>
                  <input
                    type="number"
                    min={4}
                    max={512}
                    value={config.loraAlpha}
                    onChange={(e) => setConfig({ ...config, loraAlpha: Number(e.target.value) })}
                    className="w-full rounded-lg border border-white/15 bg-black/50 px-3 py-2 font-mono text-xs text-white tabular-nums"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-xs text-neutral-400">Learning Rate</span>
                  <input
                    type="number"
                    step="0.00001"
                    value={config.learningRate}
                    onChange={(e) =>
                      setConfig({ ...config, learningRate: Number(e.target.value) })
                    }
                    className="w-full rounded-lg border border-white/15 bg-black/50 px-3 py-2 font-mono text-xs text-white tabular-nums"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-xs text-neutral-400">Epochs</span>
                  <input
                    type="number"
                    min={1}
                    max={20}
                    value={config.epochs}
                    onChange={(e) => setConfig({ ...config, epochs: Number(e.target.value) })}
                    className="w-full rounded-lg border border-white/15 bg-black/50 px-3 py-2 font-mono text-xs text-white tabular-nums"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-xs text-neutral-400">Batch Size</span>
                  <input
                    type="number"
                    min={1}
                    max={128}
                    value={config.batchSize}
                    onChange={(e) => setConfig({ ...config, batchSize: Number(e.target.value) })}
                    className="w-full rounded-lg border border-white/15 bg-black/50 px-3 py-2 font-mono text-xs text-white tabular-nums"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-xs text-neutral-400">Max Seq Length</span>
                  <input
                    type="number"
                    min={256}
                    max={65536}
                    step={256}
                    value={config.maxSeqLength}
                    onChange={(e) =>
                      setConfig({ ...config, maxSeqLength: Number(e.target.value) })
                    }
                    className="w-full rounded-lg border border-white/15 bg-black/50 px-3 py-2 font-mono text-xs text-white tabular-nums"
                  />
                </label>
              </div>

              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={savingCfg}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-white px-4 py-2 text-xs font-semibold text-black hover:bg-neutral-200 disabled:opacity-50"
                >
                  <Save className="h-3.5 w-3.5" />
                  <span>{savingCfg ? 'Updating...' : 'Save & Regenerate Scripts'}</span>
                </button>
              </div>
            </form>

            {scripts && (
              <div className="space-y-3">
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() => setActiveScript('peft')}
                    className={`rounded-md border px-3 py-1.5 font-mono text-xs ${
                      activeScript === 'peft'
                        ? 'border-white bg-white text-black font-medium'
                        : 'border-white/15 text-neutral-400 hover:text-white'
                    }`}
                  >
                    train_cbboss_peft.py
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveScript('axolotl')}
                    className={`rounded-md border px-3 py-1.5 font-mono text-xs ${
                      activeScript === 'axolotl'
                        ? 'border-white bg-white text-black font-medium'
                        : 'border-white/15 text-neutral-400 hover:text-white'
                    }`}
                  >
                    axolotl_cbboss.yaml
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveScript('server')}
                    className={`rounded-md border px-3 py-1.5 font-mono text-xs ${
                      activeScript === 'server'
                        ? 'border-white bg-white text-black font-medium'
                        : 'border-white/15 text-neutral-400 hover:text-white'
                    }`}
                  >
                    cbboss_model_server.py
                  </button>
                </div>

                {activeScript === 'peft' && (
                  <CodeBlock
                    code={scripts.peftPython}
                    language="python"
                    filename="train_cbboss_peft.py"
                    showLineNumbers
                  />
                )}
                {activeScript === 'axolotl' && (
                  <CodeBlock
                    code={scripts.axolotlYaml}
                    language="yaml"
                    filename="axolotl_cbboss.yaml"
                    showLineNumbers
                  />
                )}
                {activeScript === 'server' && (
                  <CodeBlock
                    code={scripts.nativeServerPython}
                    language="python"
                    filename="cbboss_model_server.py"
                    showLineNumbers
                  />
                )}
              </div>
            )}
          </div>
        )}

        {tab === 'validator' && (
          <div className="glass-surface rounded-xl p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm font-semibold text-white">JSONL Schema Validator</span>
              <div className="flex items-center gap-2">
                <select
                  value={validatorFormat}
                  onChange={(e) => setValidatorFormat(e.target.value as DatasetFormat)}
                  className="rounded-lg border border-white/15 bg-[#0d0d0d] px-3 py-1.5 text-xs text-white"
                >
                  <option value="chatml">ChatML</option>
                  <option value="alpaca">Alpaca</option>
                  <option value="sharegpt">ShareGPT</option>
                </select>
                <button
                  type="button"
                  onClick={() => void handleValidateJsonl()}
                  className="rounded-lg bg-white px-4 py-1.5 text-xs font-semibold text-black hover:bg-neutral-200"
                >
                  Validate
                </button>
              </div>
            </div>

            <textarea
              rows={10}
              spellCheck={false}
              value={jsonlInput}
              onChange={(e) => setJsonlInput(e.target.value)}
              placeholder="Paste JSONL dataset lines here..."
              className="w-full rounded-lg border border-white/15 bg-black/60 p-3 font-mono text-xs leading-6 text-neutral-100 focus:outline-none"
            />

            {validationResult && (
              <div
                className={`rounded-lg border p-4 text-xs ${
                  validationResult.valid
                    ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                    : 'border-amber-500/30 bg-amber-500/10 text-amber-200'
                }`}
              >
                <div className="font-semibold tabular-nums">
                  {validationResult.valid ? 'Valid JSONL Dataset' : 'Validation Issues Found'} ·{' '}
                  {validationResult.validSamples} / {validationResult.totalLines} valid line
                  {validationResult.totalLines === 1 ? '' : 's'}
                </div>
                {validationResult.issues.length > 0 && (
                  <ul className="mt-2 space-y-1 font-mono text-[11px] list-disc pl-4">
                    {validationResult.issues.map((issue, idx) => (
                      <li key={idx}>
                        Line {issue.line}: {issue.message}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
