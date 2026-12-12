import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  FolderPlus,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import type { LuauAuditResult, RobloxTemplate } from '../shared/types';
import { api } from '../lib/api';
import { CodeBlock } from './CodeBlock';

interface RobloxViewProps {
  onImportedToWorkspace: () => void;
}

const SAMPLE_INSECURE_LUAU = `local players = game.Players
local remote = game.ReplicatedStorage.BuyItem
local ds = game:GetService("DataStoreService"):GetDataStore("Coins")

remote.OnServerEvent:Connect(function(player, price, itemName)
\twait(0.2)
\tds:SetAsync(player.UserId, price)
\tlocal part = Instance.new("Part", workspace)
\tpart:remove()
end)

spawn(function()
\twhile true do
\t\tlocal x = 1 + 1
\tend
end)
`;

export function RobloxView({ onImportedToWorkspace }: RobloxViewProps) {
  const [tab, setTab] = useState<'auditor' | 'templates'>('auditor');
  const [code, setCode] = useState(SAMPLE_INSECURE_LUAU);
  const [audit, setAudit] = useState<LuauAuditResult | null>(null);
  const [auditing, setAuditing] = useState(false);

  const [templates, setTemplates] = useState<RobloxTemplate[]>([]);
  const [selectedTplId, setSelectedTplId] = useState<string | null>(null);
  const [selectedFileIdx, setSelectedFileIdx] = useState(0);
  const [importedMsg, setImportedMsg] = useState<string | null>(null);

  useEffect(() => {
    void api
      .listRobloxTemplates()
      .then(({ templates: list }) => {
        setTemplates(list);
        if (list[0]) setSelectedTplId(list[0].id);
      })
      .catch(() => {});
  }, []);

  const runAudit = async () => {
    setAuditing(true);
    try {
      const res = await api.auditLuau(code);
      setAudit(res);
    } finally {
      setAuditing(false);
    }
  };

  useEffect(() => {
    void runAudit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleImportTemplate = async (id: string) => {
    const res = await api.importRobloxTemplate(id);
    setImportedMsg(
      `Imported ${res.imported.length} file${res.imported.length === 1 ? '' : 's'} into Code Workspace.`
    );
    onImportedToWorkspace();
    setTimeout(() => setImportedMsg(null), 3500);
  };

  const selectedTpl = templates.find((t) => t.id === selectedTplId) ?? templates[0] ?? null;
  const activeFile = selectedTpl?.files[selectedFileIdx] ?? selectedTpl?.files[0] ?? null;

  return (
    <div className="h-full overflow-y-auto px-4 py-6 sm:px-8">
      <div className="mx-auto max-w-6xl space-y-6 pb-10">
        <div className="flex flex-wrap items-end justify-between gap-4 border-b border-white/[0.08] pb-5">
          <div>
            <p className="text-xs text-neutral-400">
              Roblox Studio Specialist · Deterministic Static Rules & Multi-File Blueprints
            </p>
            <h1 className="mt-1 text-2xl font-semibold tracking-tight text-white">
              Roblox & Luau Engineering Hub
            </h1>
          </div>

          <div className="flex items-center gap-1 rounded-lg border border-white/10 bg-black/40 p-1">
            <button
              type="button"
              onClick={() => setTab('auditor')}
              className={`rounded-md px-3.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                tab === 'auditor' ? 'bg-white text-black' : 'text-neutral-400 hover:text-white'
              }`}
            >
              Luau Security Auditor
            </button>
            <button
              type="button"
              onClick={() => setTab('templates')}
              className={`rounded-md px-3.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                tab === 'templates' ? 'bg-white text-black' : 'text-neutral-400 hover:text-white'
              }`}
            >
              System Blueprints ({templates.length})
            </button>
          </div>
        </div>

        {tab === 'auditor' ? (
          <div className="grid gap-6 lg:grid-cols-12">
            <div className="lg:col-span-6 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-neutral-300">Luau Script Source</span>
                <button
                  type="button"
                  onClick={() => void runAudit()}
                  disabled={auditing}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-white px-3.5 py-1.5 text-xs font-semibold text-black hover:bg-neutral-200 disabled:opacity-50"
                >
                  <ShieldAlert className="h-3.5 w-3.5" />
                  <span>{auditing ? 'Scanning...' : 'Run Static Audit'}</span>
                </button>
              </div>
              <textarea
                rows={18}
                spellCheck={false}
                value={code}
                onChange={(e) => setCode(e.target.value)}
                className="w-full rounded-xl border border-white/15 bg-[#090909] p-4 font-mono text-xs leading-6 text-neutral-100 focus:border-white/40 focus:outline-none"
              />
            </div>

            <div className="lg:col-span-6 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-medium text-neutral-300">Audit Findings</span>
                {audit && (
                  <span className="font-mono text-neutral-400 tabular-nums">
                    Mode: {audit.strictMode} · {audit.summary.errors} errors ·{' '}
                    {audit.summary.warnings} warnings · {audit.summary.info} info
                  </span>
                )}
              </div>

              <div className="space-y-2.5">
                {!audit || audit.findings.length === 0 ? (
                  <div className="glass-surface flex items-center gap-3 rounded-xl p-5 text-sm text-emerald-400">
                    <ShieldCheck className="h-5 w-5 shrink-0" />
                    <span>Zero static rule violations detected in this script.</span>
                  </div>
                ) : (
                  audit.findings.map((f) => (
                    <div
                      key={f.id}
                      className="rounded-xl border border-white/[0.09] bg-white/[0.02] p-4 space-y-1.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px]">
                        <span
                          className={
                            f.severity === 'error'
                              ? 'font-semibold text-red-400'
                              : f.severity === 'warning'
                                ? 'font-semibold text-amber-400'
                                : 'text-neutral-400'
                          }
                        >
                          {f.severity.toUpperCase()} · {f.category}
                        </span>
                        <span className="text-neutral-500 tabular-nums">
                          Line {f.line} · {f.rule}
                        </span>
                      </div>
                      <p className="text-xs font-medium text-white">{f.message}</p>
                      <p className="text-xs leading-relaxed text-neutral-400">
                        {f.recommendation}
                      </p>
                      <pre className="mt-1 overflow-x-auto rounded bg-black/60 px-2.5 py-1.5 font-mono text-[11px] text-neutral-400">
                        {f.snippet}
                      </pre>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        ) : (
          <div className="space-y-5">
            {importedMsg && (
              <div className="flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-xs text-emerald-300">
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                <span>{importedMsg}</span>
              </div>
            )}

            <div className="grid gap-3 md:grid-cols-3">
              {templates.map((tpl) => {
                const active = tpl.id === selectedTpl?.id;
                return (
                  <button
                    key={tpl.id}
                    type="button"
                    onClick={() => {
                      setSelectedTplId(tpl.id);
                      setSelectedFileIdx(0);
                    }}
                    className={`rounded-xl border p-4 text-left transition-colors ${
                      active
                        ? 'border-white bg-white/[0.08]'
                        : 'border-white/[0.08] bg-white/[0.02] hover:border-white/25'
                    }`}
                  >
                    <div className="text-xs text-neutral-400">
                      {tpl.category} · {tpl.files.length} file{tpl.files.length === 1 ? '' : 's'}
                    </div>
                    <div className="mt-1 text-sm font-semibold text-white">{tpl.name}</div>
                    <p className="mt-1.5 text-xs leading-relaxed text-neutral-400">
                      {tpl.description}
                    </p>
                  </button>
                );
              })}
            </div>

            {selectedTpl && (
              <div className="glass-surface rounded-xl p-5 space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-4 border-b border-white/[0.08] pb-4">
                  <div>
                    <h2 className="text-base font-semibold text-white">{selectedTpl.name}</h2>
                    <ul className="mt-2 space-y-1 text-xs text-neutral-400 list-disc pl-4">
                      {selectedTpl.securityNotes.map((note, idx) => (
                        <li key={idx}>{note}</li>
                      ))}
                    </ul>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleImportTemplate(selectedTpl.id)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-white px-4 py-2 text-xs font-semibold text-black hover:bg-neutral-200 whitespace-nowrap shrink-0"
                  >
                    <FolderPlus className="h-3.5 w-3.5" />
                    <span>Load into Workspace</span>
                  </button>
                </div>

                <div className="flex flex-wrap gap-1.5">
                  {selectedTpl.files.map((f, idx) => (
                    <button
                      key={f.path}
                      type="button"
                      onClick={() => setSelectedFileIdx(idx)}
                      className={`rounded-md border px-3 py-1.5 font-mono text-xs transition-colors ${
                        idx === selectedFileIdx
                          ? 'border-white bg-white text-black font-medium'
                          : 'border-white/10 text-neutral-400 hover:text-white'
                      }`}
                    >
                      {f.path.split('/').pop()} · {f.scriptType}
                    </button>
                  ))}
                </div>

                {activeFile && (
                  <CodeBlock
                    code={activeFile.content}
                    language="luau"
                    filename={`${activeFile.location}/${activeFile.path.split('/').pop()}`}
                    showLineNumbers
                  />
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
