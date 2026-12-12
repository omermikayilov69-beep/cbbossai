import { useEffect, useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Copy,
  Download,
  Eye,
  FileCode2,
  FolderGit2,
  Play,
  Plus,
  Save,
  ShieldAlert,
  Trash2,
  Upload,
  Wrench,
  X,
} from 'lucide-react';
import type {
  CodeAnalysisResult,
  ProjectScaffold,
  WorkspaceFile,
} from '../shared/types';
import { api, triggerDownload } from '../lib/api';
import { tokenizeLine } from './CodeBlock';

interface WorkspaceViewProps {
  onDataChanged: () => void;
  refreshSignal: number;
}

interface TestCaseOutcome {
  name: string;
  passed: boolean;
  error?: string;
}

interface SandboxRunResult {
  status: 'ok' | 'error' | 'timeout';
  runtimeLabel: string;
  logs: string[];
  tests: TestCaseOutcome[];
  elapsedMs: number;
}

/**
 * Executes JavaScript strictly inside an ephemeral, isolated browser Web Worker
 * with a hard 2-second timeout and real unit test assertions (`test`, `expect`).
 * Zero access to DOM, cookies, window, localStorage, or backend filesystem.
 */
function runJavaScriptInWorker(
  code: string,
  runtimeLabel: string,
  timeoutMs = 2000
): Promise<SandboxRunResult> {
  return new Promise((resolve) => {
    const started = performance.now();
    const workerSource = `
      const logs = [];
      const tests = [];
      const format = (v) => {
        if (typeof v === 'string') return v;
        try { return JSON.stringify(v); } catch { return String(v); }
      };
      const console = {
        log: (...args) => logs.push(args.map(format).join(' ')),
        warn: (...args) => logs.push('[warn] ' + args.map(format).join(' ')),
        error: (...args) => logs.push('[error] ' + args.map(format).join(' ')),
        info: (...args) => logs.push(args.map(format).join(' ')),
      };
      const expect = (actual) => ({
        toBe: (expected) => {
          if (!Object.is(actual, expected)) {
            throw new Error('Expected ' + format(expected) + ', received ' + format(actual));
          }
        },
        toEqual: (expected) => {
          if (JSON.stringify(actual) !== JSON.stringify(expected)) {
            throw new Error('Expected ' + format(expected) + ', received ' + format(actual));
          }
        },
        toBeTruthy: () => {
          if (!actual) throw new Error('Expected truthy value, received ' + format(actual));
        },
      });
      const test = (name, fn) => {
        try {
          fn();
          tests.push({ name: String(name), passed: true });
        } catch (err) {
          tests.push({ name: String(name), passed: false, error: err && err.message ? err.message : String(err) });
        }
      };
      self.onmessage = (e) => {
        try {
          const fn = new Function('console', 'test', 'expect', '"use strict";\\n' + e.data);
          const ret = fn(console, test, expect);
          if (ret !== undefined) logs.push('=> ' + format(ret));
          const anyFailed = tests.some((t) => !t.passed);
          self.postMessage({ status: anyFailed ? 'error' : 'ok', logs, tests });
        } catch (err) {
          logs.push('[runtime error] ' + (err && err.message ? err.message : String(err)));
          self.postMessage({ status: 'error', logs, tests });
        }
      };
    `;

    const blob = new Blob([workerSource], { type: 'application/javascript' });
    const url = URL.createObjectURL(blob);
    const worker = new Worker(url);

    const cleanup = () => {
      worker.terminate();
      URL.revokeObjectURL(url);
    };

    const timer = setTimeout(() => {
      cleanup();
      resolve({
        status: 'timeout',
        runtimeLabel,
        logs: [`Execution terminated after ${timeoutMs} ms timeout.`],
        tests: [],
        elapsedMs: timeoutMs,
      });
    }, timeoutMs);

    worker.onmessage = (ev) => {
      clearTimeout(timer);
      cleanup();
      const data = ev.data as {
        status: 'ok' | 'error';
        logs: string[];
        tests: TestCaseOutcome[];
      };
      resolve({
        status: data.status,
        runtimeLabel,
        logs: data.logs,
        tests: data.tests ?? [],
        elapsedMs: Math.round(performance.now() - started),
      });
    };

    worker.onerror = (ev) => {
      clearTimeout(timer);
      cleanup();
      resolve({
        status: 'error',
        runtimeLabel,
        logs: [ev.message || 'Worker execution error.'],
        tests: [],
        elapsedMs: Math.round(performance.now() - started),
      });
    };

    worker.postMessage(code);
  });
}

export function WorkspaceView({ onDataChanged, refreshSignal }: WorkspaceViewProps) {
  const [files, setFiles] = useState<WorkspaceFile[]>([]);
  const [scaffolds, setScaffolds] = useState<ProjectScaffold[]>([]);
  const [showScaffolds, setShowScaffolds] = useState(false);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [editorValue, setEditorValue] = useState('');
  const [dirty, setDirty] = useState(false);
  const [viewMode, setViewMode] = useState<'edit' | 'highlight' | 'preview'>('edit');

  const [creatingFile, setCreatingFile] = useState(false);
  const [newFilePath, setNewFilePath] = useState('');
  const [copied, setCopied] = useState(false);
  const [saving, setSaving] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const [running, setRunning] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [runResult, setRunResult] = useState<SandboxRunResult | null>(null);
  const [analysisResult, setAnalysisResult] = useState<CodeAnalysisResult | null>(null);
  const [autoFixChanges, setAutoFixChanges] = useState<string[] | null>(null);

  const uploadRef = useRef<HTMLInputElement | null>(null);
  const activeFile = files.find((f) => f.id === activeId) ?? null;

  const loadFiles = async (preferredId?: string) => {
    try {
      const { files: list } = await api.listWorkspaceFiles();
      setFiles(list);
      const next =
        list.find((f) => f.id === (preferredId ?? activeId)) ?? list[0] ?? null;
      if (next) {
        setActiveId(next.id);
        setEditorValue(next.content);
        setDirty(false);
      } else {
        setActiveId(null);
        setEditorValue('');
        setDirty(false);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load workspace files.');
    }
  };

  useEffect(() => {
    void loadFiles();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshSignal]);

  useEffect(() => {
    void api
      .listProjectScaffolds()
      .then(({ scaffolds: list }) => setScaffolds(list))
      .catch(() => {});
  }, []);

  const selectFile = (file: WorkspaceFile) => {
    setActiveId(file.id);
    setEditorValue(file.content);
    setDirty(false);
    setRunResult(null);
    setAnalysisResult(null);
    setAutoFixChanges(null);
    setStatusMsg(null);
    if (viewMode === 'preview' && file.language !== 'html') {
      setViewMode('edit');
    }
  };

  const handleSave = async () => {
    if (!activeFile) return;
    setSaving(true);
    setErrorMsg(null);
    try {
      const { file } = await api.updateWorkspaceFile(activeFile.id, {
        content: editorValue,
      });
      setFiles((prev) => prev.map((f) => (f.id === file.id ? file : f)));
      setDirty(false);
      setStatusMsg('Saved');
      setTimeout(() => setStatusMsg(null), 1500);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save file.');
    } finally {
      setSaving(false);
    }
  };

  const handleCreateFile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newFilePath.trim()) return;
    setErrorMsg(null);
    try {
      const { file } = await api.createWorkspaceFile({
        path: newFilePath.trim(),
        content: newFilePath.trim().endsWith('.luau') ? '--!strict\n' : '',
      });
      setNewFilePath('');
      setCreatingFile(false);
      await loadFiles(file.id);
      onDataChanged();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not create file.');
    }
  };

  const handleImportScaffold = async (scaffold: ProjectScaffold) => {
    setErrorMsg(null);
    try {
      const res = await api.importProjectScaffold(scaffold.id);
      setShowScaffolds(false);
      await loadFiles(res.imported[0]?.id);
      onDataChanged();
      setStatusMsg(`Loaded ${scaffold.name} (${res.imported.length} file${res.imported.length === 1 ? '' : 's'})`);
      setTimeout(() => setStatusMsg(null), 3000);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not import project scaffold.');
    }
  };

  const handleDeleteFile = async (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      await api.deleteWorkspaceFile(id);
      await loadFiles(id === activeId ? undefined : activeId ?? undefined);
      onDataChanged();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not delete file.');
    }
  };

  const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setErrorMsg(null);
    try {
      const content = await file.text();
      const { file: saved } = await api.createWorkspaceFile({
        path: file.name,
        content,
      });
      await loadFiles(saved.id);
      onDataChanged();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Upload failed.');
    } finally {
      e.target.value = '';
    }
  };

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(editorValue);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Ignore clipboard failure
    }
  };

  const handleExportBundle = () => {
    triggerDownload(
      'cbboss_workspace_bundle.json',
      JSON.stringify({ exportedAt: new Date().toISOString(), files }, null, 2),
      'application/json;charset=utf-8'
    );
  };

  const handleAnalyze = async () => {
    if (!activeFile) return;
    setAnalyzing(true);
    setRunResult(null);
    setAutoFixChanges(null);
    setErrorMsg(null);
    try {
      const res = await api.analyzeCode({
        code: editorValue,
        language: activeFile.language,
        filePath: activeFile.path,
      });
      setAnalysisResult(res);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Code analysis failed.');
    } finally {
      setAnalyzing(false);
    }
  };

  const handleAutoFix = async () => {
    if (!activeFile) return;
    setErrorMsg(null);
    try {
      const res = await api.autoFixCode({
        code: editorValue,
        language: activeFile.language,
        filePath: activeFile.path,
      });
      if (res.changes.length > 0) {
        setEditorValue(res.fixedCode);
        setDirty(true);
      }
      setAutoFixChanges(
        res.changes.length > 0
          ? res.changes
          : ['No deterministic safe auto-fixes apply to this file.']
      );
      setAnalysisResult(res.after);
      setRunResult(null);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Auto-fix failed.');
    }
  };

  const handleRunSandbox = async () => {
    if (!activeFile) return;
    setRunning(true);
    setAnalysisResult(null);
    setAutoFixChanges(null);
    setErrorMsg(null);
    try {
      if (activeFile.language === 'javascript') {
        const res = await runJavaScriptInWorker(editorValue, 'JavaScript (Isolated Browser Worker)');
        setRunResult(res);
      } else if (activeFile.language === 'typescript') {
        const transpiled = await api.transpileTs(editorValue);
        if (!transpiled.ok) {
          setRunResult({
            status: 'error',
            runtimeLabel: 'TypeScript Compiler (Transpile Failed — Not Executed)',
            logs: transpiled.errors.map((e) => `[ts error] ${e}`),
            tests: [],
            elapsedMs: 0,
          });
        } else {
          const res = await runJavaScriptInWorker(
            transpiled.js,
            'TypeScript -> ES2022 JS (Isolated Browser Worker)'
          );
          setRunResult(res);
        }
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Sandbox run failed.');
    } finally {
      setRunning(false);
    }
  };

  const canAutoFix =
    activeFile &&
    (activeFile.language === 'luau' ||
      activeFile.language === 'python' ||
      activeFile.language === 'json');

  const canRunWorker =
    activeFile &&
    (activeFile.language === 'javascript' || activeFile.language === 'typescript');

  const lines = editorValue.split('\n');

  return (
    <div className="flex h-full min-h-0 flex-1 overflow-hidden">
      {/* File Explorer */}
      <aside className="flex w-60 xl:w-68 shrink-0 flex-col border-r border-white/[0.08] bg-white/[0.015]">
        <div className="flex items-center justify-between gap-2 border-b border-white/[0.08] px-3.5 py-3">
          <span className="text-xs font-medium text-neutral-400 tabular-nums">
            Files · {files.length}
          </span>
          <div className="flex items-center gap-1">
            <input
              ref={uploadRef}
              type="file"
              onChange={(e) => void handleUpload(e)}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => setShowScaffolds((v) => !v)}
              className={`rounded p-1 transition-colors ${
                showScaffolds
                  ? 'bg-white text-black'
                  : 'text-neutral-400 hover:bg-white/10 hover:text-white'
              }`}
              title="Project scaffolds (10 languages)"
              aria-label="Project scaffolds"
            >
              <FolderGit2 className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => uploadRef.current?.click()}
              className="rounded p-1 text-neutral-400 hover:bg-white/10 hover:text-white"
              title="Upload file"
              aria-label="Upload file"
            >
              <Upload className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setCreatingFile((v) => !v)}
              className="rounded p-1 text-neutral-400 hover:bg-white/10 hover:text-white"
              title="New file"
              aria-label="New file"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {showScaffolds && (
          <div className="max-h-72 overflow-y-auto border-b border-white/[0.08] bg-black/60 p-2.5 space-y-1.5">
            <div className="flex items-center justify-between px-1 text-[11px] font-medium text-neutral-300">
              <span>Load Project Scaffold</span>
              <button type="button" onClick={() => setShowScaffolds(false)}>
                <X className="h-3 w-3 text-neutral-400 hover:text-white" />
              </button>
            </div>
            {scaffolds.map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => void handleImportScaffold(s)}
                className="w-full rounded-md border border-white/10 bg-white/[0.02] p-2 text-left transition-colors hover:border-white/30 hover:bg-white/[0.06]"
              >
                <div className="text-xs font-medium text-white">{s.name}</div>
                <div className="mt-0.5 text-[10px] text-neutral-400">
                  {s.category} · {s.files.length} file{s.files.length === 1 ? '' : 's'}
                  {s.runnableInBrowser ? ' · Runnable' : ' · Static check'}
                </div>
              </button>
            ))}
          </div>
        )}

        {creatingFile && (
          <form onSubmit={(e) => void handleCreateFile(e)} className="border-b border-white/[0.08] p-2.5 space-y-2">
            <input
              type="text"
              autoFocus
              value={newFilePath}
              onChange={(e) => setNewFilePath(e.target.value)}
              placeholder="e.g. src/app.ts, main.py, Main.java"
              className="w-full rounded border border-white/20 bg-black/60 px-2.5 py-1.5 font-mono text-xs text-white placeholder:text-neutral-500 focus:outline-none"
            />
            <div className="flex justify-end gap-1.5">
              <button
                type="button"
                onClick={() => setCreatingFile(false)}
                className="rounded px-2 py-1 text-[11px] text-neutral-400 hover:text-white"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="rounded bg-white px-2.5 py-1 text-[11px] font-semibold text-black"
              >
                Create
              </button>
            </div>
          </form>
        )}

        <div className="flex-1 overflow-y-auto p-2 space-y-0.5">
          {files.map((f) => {
            const active = f.id === activeId;
            return (
              <div
                key={f.id}
                role="button"
                tabIndex={0}
                onClick={() => selectFile(f)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    selectFile(f);
                  }
                }}
                className={`group flex cursor-pointer items-center justify-between gap-2 rounded-md px-2.5 py-2 text-left transition-colors ${
                  active
                    ? 'bg-white/10 text-white'
                    : 'text-neutral-400 hover:bg-white/[0.04] hover:text-neutral-200'
                }`}
              >
                <div className="flex min-w-0 items-center gap-2">
                  <FileCode2 className="h-3.5 w-3.5 shrink-0 text-neutral-500" />
                  <span className="truncate font-mono text-xs">{f.path}</span>
                </div>
                <button
                  type="button"
                  onClick={(e) => void handleDeleteFile(f.id, e)}
                  className="rounded p-1 text-neutral-500 opacity-0 hover:bg-white/10 hover:text-white group-hover:opacity-100"
                  aria-label={`Delete ${f.path}`}
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </div>
            );
          })}
        </div>

        <div className="border-t border-white/[0.08] p-2.5">
          <button
            type="button"
            onClick={handleExportBundle}
            disabled={files.length === 0}
            className="flex w-full items-center justify-center gap-1.5 rounded-md border border-white/15 py-1.5 text-xs text-neutral-300 transition-colors hover:bg-white/10 hover:text-white disabled:opacity-40"
          >
            <Download className="h-3.5 w-3.5" />
            <span>Export Project JSON</span>
          </button>
        </div>
      </aside>

      {/* Editor + Output Pane */}
      <div className="flex min-w-0 flex-1 flex-col">
        {activeFile ? (
          <>
            {/* Editor Toolbar */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.08] px-4 py-2.5">
              <div className="flex items-center gap-2 min-w-0">
                <span className="truncate font-mono text-xs font-medium text-white">
                  {activeFile.path}
                </span>
                <span className="text-xs text-neutral-500 whitespace-nowrap shrink-0 tabular-nums">
                  · {activeFile.language} · {lines.length} lines
                  {dirty ? ' · Unsaved' : statusMsg ? ` · ${statusMsg}` : ''}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                <div className="flex items-center rounded-md border border-white/10 bg-black/40 p-0.5">
                  <button
                    type="button"
                    onClick={() => setViewMode('edit')}
                    className={`rounded px-2 py-1 text-[11px] font-medium ${
                      viewMode === 'edit' ? 'bg-white text-black' : 'text-neutral-400 hover:text-white'
                    }`}
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    onClick={() => setViewMode('highlight')}
                    className={`rounded px-2 py-1 text-[11px] font-medium ${
                      viewMode === 'highlight' ? 'bg-white text-black' : 'text-neutral-400 hover:text-white'
                    }`}
                  >
                    Syntax
                  </button>
                  {activeFile.language === 'html' && (
                    <button
                      type="button"
                      onClick={() => setViewMode('preview')}
                      className={`inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium ${
                        viewMode === 'preview'
                          ? 'bg-white text-black'
                          : 'text-neutral-400 hover:text-white'
                      }`}
                    >
                      <Eye className="h-3 w-3" />
                      <span>Preview</span>
                    </button>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => void handleAnalyze()}
                  disabled={analyzing}
                  className="inline-flex items-center gap-1.5 rounded-md border border-white/15 px-2.5 py-1.5 text-xs text-neutral-200 hover:bg-white/10 disabled:opacity-50 whitespace-nowrap shrink-0"
                  title="Run real static syntax, logic, security, and dependency check"
                >
                  <ShieldAlert className="h-3.5 w-3.5" />
                  <span>{analyzing ? 'Checking...' : 'Analyze'}</span>
                </button>

                {canAutoFix && (
                  <button
                    type="button"
                    onClick={() => void handleAutoFix()}
                    className="inline-flex items-center gap-1.5 rounded-md border border-white/15 px-2.5 py-1.5 text-xs text-neutral-200 hover:bg-white/10 whitespace-nowrap shrink-0"
                    title="Apply safe, deterministic mechanical fixes"
                  >
                    <Wrench className="h-3.5 w-3.5" />
                    <span>Auto-Fix</span>
                  </button>
                )}

                {canRunWorker && (
                  <button
                    type="button"
                    onClick={() => void handleRunSandbox()}
                    disabled={running}
                    className="inline-flex items-center gap-1.5 rounded-md border border-white/20 bg-white/[0.06] px-2.5 py-1.5 text-xs text-white hover:bg-white/15 disabled:opacity-50 whitespace-nowrap shrink-0"
                  >
                    <Play className="h-3.5 w-3.5" />
                    <span>{running ? 'Running...' : 'Run & Test'}</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => void handleCopy()}
                  className="inline-flex items-center gap-1 rounded-md border border-white/10 px-2 py-1.5 text-xs text-neutral-300 hover:bg-white/10 hover:text-white whitespace-nowrap shrink-0"
                >
                  {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                  <span className="hidden sm:inline">{copied ? 'Copied' : 'Copy'}</span>
                </button>

                <button
                  type="button"
                  onClick={() =>
                    triggerDownload(
                      activeFile.path.split('/').pop() || 'file.txt',
                      editorValue
                    )
                  }
                  className="inline-flex items-center gap-1 rounded-md border border-white/10 px-2 py-1.5 text-xs text-neutral-300 hover:bg-white/10 hover:text-white whitespace-nowrap shrink-0"
                  title="Download file"
                >
                  <Download className="h-3.5 w-3.5" />
                </button>

                <button
                  type="button"
                  onClick={() => void handleSave()}
                  disabled={!dirty || saving}
                  className="inline-flex items-center gap-1.5 rounded-md bg-white px-3 py-1.5 text-xs font-semibold text-black hover:bg-neutral-200 disabled:opacity-35 whitespace-nowrap shrink-0"
                >
                  <Save className="h-3.5 w-3.5" />
                  <span>{saving ? 'Saving...' : 'Save'}</span>
                </button>
              </div>
            </div>

            {errorMsg && (
              <div className="flex items-center justify-between border-b border-white/20 bg-white/[0.06] px-4 py-2 text-xs text-white">
                <span>{errorMsg}</span>
                <button type="button" onClick={() => setErrorMsg(null)}>
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            )}

            {/* Editor / Syntax / Sandboxed HTML Preview Surface */}
            <div className="relative min-h-0 flex-1 overflow-auto bg-[#080808]">
              {viewMode === 'preview' && activeFile.language === 'html' ? (
                <div className="flex h-full flex-col">
                  <div className="border-b border-white/[0.08] bg-black/60 px-4 py-1.5 text-[11px] text-neutral-400">
                    Sandboxed HTML Preview · Isolated iframe (no parent origin, cookies, or storage access)
                  </div>
                  <iframe
                    title={activeFile.path}
                    sandbox="allow-scripts"
                    srcDoc={editorValue}
                    className="h-full w-full flex-1 bg-white"
                  />
                </div>
              ) : viewMode === 'edit' ? (
                <div className="flex min-h-full font-mono text-[13px] leading-6">
                  <div
                    aria-hidden="true"
                    className="select-none border-r border-white/[0.06] bg-black/40 px-3 py-4 text-right text-xs text-neutral-600 tabular-nums"
                  >
                    {lines.map((_, i) => (
                      <div key={i}>{i + 1}</div>
                    ))}
                  </div>
                  <textarea
                    value={editorValue}
                    spellCheck={false}
                    onChange={(e) => {
                      setEditorValue(e.target.value);
                      setDirty(true);
                    }}
                    onKeyDown={(e) => {
                      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
                        e.preventDefault();
                        void handleSave();
                      }
                    }}
                    className="min-h-full w-full flex-1 resize-none bg-transparent p-4 text-neutral-100 focus:outline-none whitespace-pre"
                  />
                </div>
              ) : (
                <pre className="m-0 p-4 font-mono text-[13px] leading-6">
                  <code>
                    {lines.map((line, idx) => (
                      <div key={idx} className="table-row">
                        <span className="table-cell select-none pr-4 text-right text-xs text-neutral-600 tabular-nums">
                          {idx + 1}
                        </span>
                        <span className="table-cell whitespace-pre">
                          {tokenizeLine(line, activeFile.language).map((t, ti) => (
                            <span
                              key={ti}
                              className={
                                t.type === 'keyword'
                                  ? 'font-semibold text-white'
                                  : t.type === 'comment'
                                    ? 'italic text-neutral-500'
                                    : t.type === 'string'
                                      ? 'text-neutral-300'
                                      : 'text-neutral-200'
                              }
                            >
                              {t.value}
                            </span>
                          ))}
                        </span>
                      </div>
                    ))}
                  </code>
                </pre>
              )}
            </div>

            {/* Output Drawer (Real Execution Sandbox or Real Static Analysis) */}
            {(runResult || analysisResult) && (
              <div className="max-h-64 overflow-y-auto border-t border-white/10 bg-[#0d0d0d] p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-white tabular-nums">
                    {runResult
                      ? `${runResult.runtimeLabel} · ${runResult.status.toUpperCase()} · ${runResult.elapsedMs} ms`
                      : `${analysisResult?.analyzerEngine} · ${analysisResult?.summary.errors} errors · ${analysisResult?.summary.warnings} warnings · ${analysisResult?.summary.info} info`}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setRunResult(null);
                      setAnalysisResult(null);
                      setAutoFixChanges(null);
                    }}
                    className="text-neutral-400 hover:text-white"
                    aria-label="Close output"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>

                {autoFixChanges && (
                  <div className="rounded border border-white/15 bg-white/[0.04] p-2.5 text-xs text-neutral-200">
                    <div className="font-medium text-white">Deterministic Auto-Fix Summary:</div>
                    <ul className="mt-1 list-disc pl-4 space-y-0.5 text-neutral-300">
                      {autoFixChanges.map((c, idx) => (
                        <li key={idx}>{c}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {runResult && (
                  <div className="space-y-2.5">
                    {runResult.tests.length > 0 && (
                      <div className="space-y-1">
                        <div className="text-[11px] font-medium text-neutral-400 tabular-nums">
                          Unit Tests: {runResult.tests.filter((t) => t.passed).length} /{' '}
                          {runResult.tests.length} passed (real execution)
                        </div>
                        {runResult.tests.map((t, idx) => (
                          <div
                            key={idx}
                            className="flex items-start justify-between gap-2 rounded border border-white/[0.08] bg-black/50 px-2.5 py-1.5 font-mono text-xs"
                          >
                            <span className={t.passed ? 'text-white' : 'text-neutral-300 font-semibold'}>
                              {t.passed ? 'PASS' : 'FAIL'} · {t.name}
                            </span>
                            {t.error && <span className="text-neutral-300">{t.error}</span>}
                          </div>
                        ))}
                      </div>
                    )}
                    <pre className="font-mono text-xs leading-5 text-neutral-300 whitespace-pre-wrap">
                      {runResult.logs.length > 0
                        ? runResult.logs.join('\n')
                        : runResult.tests.length > 0
                          ? '(No extra console.log output)'
                          : '(Completed with no console output)'}
                    </pre>
                  </div>
                )}

                {analysisResult && (
                  <div className="space-y-2">
                    {analysisResult.findings.length === 0 ? (
                      <div className="flex items-center gap-2 text-xs text-white">
                        <CheckCircle2 className="h-4 w-4 shrink-0" />
                        <span>
                          No static issues detected
                          {analysisResult.strictMode ? ` (mode: ${analysisResult.strictMode})` : ''}.
                        </span>
                      </div>
                    ) : (
                      analysisResult.findings.map((f) => (
                        <div
                          key={f.id}
                          className="rounded border border-white/[0.08] bg-black/50 p-2.5 text-xs"
                        >
                          <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
                            <span
                              className={
                                f.severity === 'error'
                                  ? 'text-white font-semibold'
                                  : f.severity === 'warning'
                                    ? 'text-neutral-200 font-medium'
                                    : 'text-neutral-400'
                              }
                            >
                              {f.severity.toUpperCase()} · {f.category}
                            </span>
                            <span className="text-neutral-500 tabular-nums">
                              · line {f.line}
                              {f.column ? `:${f.column}` : ''} · {f.rule}
                            </span>
                          </div>
                          <p className="mt-1 text-neutral-200">{f.message}</p>
                          <p className="mt-0.5 text-neutral-400">{f.recommendation}</p>
                        </div>
                      ))
                    )}

                    {analysisResult.limitations.length > 0 && (
                      <div className="border-t border-white/[0.08] pt-2 text-[11px] text-neutral-500">
                        <span className="font-medium text-neutral-400">Verification scope: </span>
                        {analysisResult.limitations.join(' ')}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </>
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center p-8 text-center text-neutral-500">
            <FileCode2 className="h-7 w-7 text-neutral-600" />
            <p className="mt-2 text-sm text-neutral-300">No workspace file selected</p>
            <div className="mt-4 flex gap-2">
              <button
                type="button"
                onClick={() => setCreatingFile(true)}
                className="rounded-lg bg-white px-4 py-2 text-xs font-semibold text-black hover:bg-neutral-200"
              >
                New File
              </button>
              <button
                type="button"
                onClick={() => setShowScaffolds(true)}
                className="rounded-lg border border-white/15 px-4 py-2 text-xs text-white hover:bg-white/10"
              >
                Load Scaffold
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
