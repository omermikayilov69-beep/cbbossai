import { useEffect, useRef, useState } from 'react';
import {
  BookOpen,
  Plus,
  RotateCcw,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type {
  KnowledgeDocument,
  KnowledgeDomain,
  RetrievedChunk,
} from '../shared/types';
import { api } from '../lib/api';

interface KnowledgeViewProps {
  onDataChanged: () => void;
}

const DOMAINS: Array<{ value: KnowledgeDomain | 'all'; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'roblox', label: 'Roblox' },
  { value: 'luau', label: 'Luau' },
  { value: 'lua', label: 'Lua' },
  { value: 'python', label: 'Python' },
  { value: 'javascript', label: 'JavaScript' },
  { value: 'typescript', label: 'TypeScript' },
  { value: 'cpp', label: 'C++' },
  { value: 'csharp', label: 'C#' },
  { value: 'java', label: 'Java' },
  { value: 'web', label: 'HTML & CSS' },
  { value: 'architecture', label: 'Architecture' },
  { value: 'general', label: 'General' },
];

export function KnowledgeView({ onDataChanged }: KnowledgeViewProps) {
  const [docs, setDocs] = useState<KnowledgeDocument[]>([]);
  const [totalChunks, setTotalChunks] = useState(0);
  const [domainFilter, setDomainFilter] = useState<KnowledgeDomain | 'all'>('all');
  const [selectedDoc, setSelectedDoc] = useState<KnowledgeDocument | null>(null);

  // Add document modal/panel state
  const [showComposer, setShowComposer] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newDomain, setNewDomain] = useState<KnowledgeDomain>('luau');
  const [newTags, setNewTags] = useState('');
  const [newContent, setNewContent] = useState('');

  // Live retrieval sandbox
  const [query, setQuery] = useState('RemoteEvent OnServerEvent typeof validation');
  const [topK, setTopK] = useState(4);
  const [searchResults, setSearchResults] = useState<RetrievedChunk[]>([]);
  const [searchElapsed, setSearchElapsed] = useState<number | null>(null);
  const [searching, setSearching] = useState(false);

  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const uploadRef = useRef<HTMLInputElement | null>(null);

  const loadDocs = async (domain = domainFilter) => {
    try {
      const data = await api.listKnowledge(domain);
      setDocs(data.documents);
      setTotalChunks(data.totalChunks);
      if (selectedDoc && !data.documents.some((d) => d.id === selectedDoc.id)) {
        setSelectedDoc(null);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load knowledge base.');
    }
  };

  useEffect(() => {
    void loadDocs(domainFilter);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [domainFilter]);

  const handleSearch = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!query.trim()) return;
    setSearching(true);
    setErrorMsg(null);
    try {
      const res = await api.searchKnowledge({
        query: query.trim(),
        topK,
        domain: domainFilter,
      });
      setSearchResults(res.chunks);
      setSearchElapsed(res.elapsedMs);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Retrieval query failed.');
    } finally {
      setSearching(false);
    }
  };

  const handleCreateDoc = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTitle.trim() || !newContent.trim()) return;
    setErrorMsg(null);
    try {
      const { document } = await api.addKnowledge({
        title: newTitle.trim(),
        domain: newDomain,
        tags: newTags
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean),
        content: newContent,
        source: 'user',
      });
      setNewTitle('');
      setNewTags('');
      setNewContent('');
      setShowComposer(false);
      await loadDocs(domainFilter);
      setSelectedDoc(document);
      onDataChanged();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not add document.');
    }
  };

  const handleUploadFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setErrorMsg(null);
    try {
      const content = await file.text();
      const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
      const inferredDomain: KnowledgeDomain =
        ext === 'luau'
          ? 'luau'
          : ext === 'lua'
            ? 'lua'
            : ext === 'py'
              ? 'python'
              : ext === 'ts' || ext === 'tsx'
                ? 'typescript'
                : ext === 'js' || ext === 'jsx'
                  ? 'javascript'
                  : 'general';

      const { document } = await api.addKnowledge({
        title: file.name,
        domain: inferredDomain,
        tags: [ext || 'doc', 'uploaded'],
        content,
        source: 'upload',
        filename: file.name,
      });
      await loadDocs(domainFilter);
      setSelectedDoc(document);
      onDataChanged();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'File upload failed.');
    } finally {
      e.target.value = '';
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await api.deleteKnowledge(id);
      if (selectedDoc?.id === id) setSelectedDoc(null);
      await loadDocs(domainFilter);
      onDataChanged();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to delete document.');
    }
  };

  const handleRestoreBuiltins = async () => {
    try {
      await api.resetBuiltinKnowledge();
      await loadDocs(domainFilter);
      onDataChanged();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to restore built-in references.');
    }
  };

  return (
    <div className="h-full overflow-y-auto px-4 py-6 sm:px-8">
      <div className="mx-auto max-w-6xl space-y-6">
        <div className="flex flex-wrap items-end justify-between gap-4 border-b border-white/[0.08] pb-5">
          <div>
            <p className="text-xs text-neutral-400 tabular-nums">
              Local Hybrid BM25 Retriever · {docs.length} document{docs.length === 1 ? '' : 's'} ·{' '}
              {totalChunks} indexed chunks
            </p>
            <h1 className="mt-1 text-2xl font-semibold tracking-tight text-white">
              Custom Knowledge Base
            </h1>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <input
              ref={uploadRef}
              type="file"
              accept=".md,.txt,.lua,.luau,.py,.js,.ts,.tsx,.jsx,.json,.yaml,.yml,.sql,.sh,.rs,.go,.cpp,.c,.h"
              onChange={(e) => void handleUploadFile(e)}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => void handleRestoreBuiltins()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 px-3 py-2 text-xs text-neutral-300 transition-colors hover:bg-white/10 hover:text-white whitespace-nowrap shrink-0"
              title="Restore built-in programming & Roblox references"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>Restore Built-ins</span>
            </button>
            <button
              type="button"
              onClick={() => uploadRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 px-3 py-2 text-xs text-white transition-colors hover:bg-white/10 whitespace-nowrap shrink-0"
            >
              <Upload className="h-3.5 w-3.5" />
              <span>Upload File</span>
            </button>
            <button
              type="button"
              onClick={() => setShowComposer((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-white px-3.5 py-2 text-xs font-semibold text-black transition-colors hover:bg-neutral-200 whitespace-nowrap shrink-0"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Add Document</span>
            </button>
          </div>
        </div>

        {errorMsg && (
          <div className="flex items-center justify-between rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-2.5 text-xs text-red-200">
            <span>{errorMsg}</span>
            <button type="button" onClick={() => setErrorMsg(null)} aria-label="Dismiss error">
              <X className="h-4 w-4" />
            </button>
          </div>
        )}

        {/* New Document Form */}
        {showComposer && (
          <form onSubmit={(e) => void handleCreateDoc(e)} className="glass-surface rounded-xl p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-white">Index New Knowledge Document</h2>
              <button
                type="button"
                onClick={() => setShowComposer(false)}
                className="text-neutral-400 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="grid gap-3 sm:grid-cols-3">
              <input
                type="text"
                required
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                placeholder="Document title"
                className="rounded-lg border border-white/15 bg-black/50 px-3 py-2 text-xs text-white placeholder:text-neutral-500 focus:border-white/40 focus:outline-none"
              />
              <select
                value={newDomain}
                onChange={(e) => setNewDomain(e.target.value as KnowledgeDomain)}
                className="rounded-lg border border-white/15 bg-[#0d0d0d] px-3 py-2 text-xs text-white focus:border-white/40 focus:outline-none"
              >
                {DOMAINS.filter((d) => d.value !== 'all').map((d) => (
                  <option key={d.value} value={d.value}>
                    {d.label}
                  </option>
                ))}
              </select>
              <input
                type="text"
                value={newTags}
                onChange={(e) => setNewTags(e.target.value)}
                placeholder="Tags (comma-separated)"
                className="rounded-lg border border-white/15 bg-black/50 px-3 py-2 text-xs text-white placeholder:text-neutral-500 focus:border-white/40 focus:outline-none"
              />
            </div>
            <textarea
              required
              rows={6}
              value={newContent}
              onChange={(e) => setNewContent(e.target.value)}
              placeholder="Paste Markdown documentation, Luau API notes, or source code..."
              className="w-full rounded-lg border border-white/15 bg-black/50 p-3 font-mono text-xs leading-relaxed text-white placeholder:text-neutral-500 focus:border-white/40 focus:outline-none"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowComposer(false)}
                className="rounded-lg border border-white/15 px-3.5 py-2 text-xs text-neutral-300 hover:bg-white/10"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="rounded-lg bg-white px-4 py-2 text-xs font-semibold text-black hover:bg-neutral-200"
              >
                Save & Index
              </button>
            </div>
          </form>
        )}

        {/* Domain Filter Bar */}
        <div className="flex flex-wrap items-center gap-1 rounded-lg border border-white/10 bg-black/40 p-1">
          {DOMAINS.map((d) => (
            <button
              key={d.value}
              type="button"
              onClick={() => setDomainFilter(d.value)}
              className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                domainFilter === d.value
                  ? 'bg-white text-black'
                  : 'text-neutral-400 hover:text-white'
              }`}
            >
              {d.label}
            </button>
          ))}
        </div>

        {/* Live Retrieval Sandbox */}
        <section className="glass-surface rounded-xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-white">Live Retrieval Sandbox</h2>
            {searchElapsed !== null && (
              <span className="font-mono text-xs text-neutral-400 tabular-nums">
                {searchResults.length} hit{searchResults.length === 1 ? '' : 's'} · {searchElapsed} ms
              </span>
            )}
          </div>

          <form onSubmit={(e) => void handleSearch(e)} className="flex flex-wrap gap-2">
            <div className="relative min-w-[220px] flex-1">
              <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-neutral-500" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Query the local BM25 knowledge index..."
                className="w-full rounded-lg border border-white/15 bg-black/50 py-2 pl-9 pr-3 text-xs text-white placeholder:text-neutral-500 focus:border-white/40 focus:outline-none"
              />
            </div>
            <select
              value={topK}
              onChange={(e) => setTopK(Number(e.target.value))}
              className="rounded-lg border border-white/15 bg-[#0d0d0d] px-3 py-2 font-mono text-xs text-white"
              aria-label="Top K chunks"
            >
              {[2, 4, 6, 8].map((k) => (
                <option key={k} value={k}>
                  Top {k}
                </option>
              ))}
            </select>
            <button
              type="submit"
              disabled={searching}
              className="rounded-lg bg-white px-4 py-2 text-xs font-semibold text-black transition-colors hover:bg-neutral-200 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              {searching ? 'Searching...' : 'Run Retrieval'}
            </button>
          </form>

          {searchResults.length > 0 && (
            <div className="space-y-2.5 pt-1">
              {searchResults.map((chunk, i) => (
                <div
                  key={chunk.chunkId}
                  className="rounded-lg border border-white/[0.08] bg-black/50 p-3.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-medium text-white">
                      {i + 1}. {chunk.docTitle} · {chunk.section}
                    </span>
                    <span className="font-mono text-[11px] text-neutral-400 tabular-nums">
                      {chunk.domain} · score {chunk.score.toFixed(3)} · matched:{' '}
                      {chunk.matchedTerms.join(', ')}
                    </span>
                  </div>
                  <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap font-mono text-[12px] leading-relaxed text-neutral-300">
                    {chunk.content}
                  </pre>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Document Index & Viewer Split */}
        <div className="grid gap-5 lg:grid-cols-12 pb-8">
          <div className="lg:col-span-5 divide-y divide-white/[0.07] rounded-xl border border-white/[0.09] bg-white/[0.015]">
            {docs.length === 0 ? (
              <div className="p-8 text-center text-xs text-neutral-500">
                No documents in this domain yet.
              </div>
            ) : (
              docs.map((doc) => {
                const active = selectedDoc?.id === doc.id;
                return (
                  <div
                    key={doc.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => setSelectedDoc(doc)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setSelectedDoc(doc);
                      }
                    }}
                    className={`flex cursor-pointer items-start justify-between gap-3 p-4 transition-colors ${
                      active ? 'bg-white/[0.08]' : 'hover:bg-white/[0.03]'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-medium text-white">{doc.title}</div>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-neutral-400 tabular-nums">
                        <span className="capitalize">{doc.domain}</span>
                        <span aria-hidden="true">·</span>
                        <span>{doc.chunkCount} chunks</span>
                        <span aria-hidden="true">·</span>
                        <span>{(doc.charCount / 1000).toFixed(1)}k chars</span>
                        <span aria-hidden="true">·</span>
                        <span className="capitalize">{doc.source}</span>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleDelete(doc.id);
                      }}
                      className="rounded p-1.5 text-neutral-500 transition-colors hover:bg-white/10 hover:text-white"
                      title="Delete document"
                      aria-label={`Delete ${doc.title}`}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                );
              })
            )}
          </div>

          <div className="lg:col-span-7 rounded-xl border border-white/[0.09] bg-[#0a0a0a] p-5">
            {selectedDoc ? (
              <div className="space-y-3">
                <div className="border-b border-white/[0.08] pb-3">
                  <h3 className="text-base font-semibold text-white">{selectedDoc.title}</h3>
                  <p className="mt-1 text-xs text-neutral-400">
                    {selectedDoc.domain} · {selectedDoc.source} · {selectedDoc.chunkCount} chunks
                    {selectedDoc.tags.length > 0 ? ` · ${selectedDoc.tags.join(', ')}` : ''}
                  </p>
                </div>
                <pre className="max-h-[520px] overflow-auto whitespace-pre-wrap font-mono text-xs leading-6 text-neutral-300">
                  {selectedDoc.content}
                </pre>
              </div>
            ) : (
              <div className="flex h-64 flex-col items-center justify-center text-center text-neutral-500">
                <BookOpen className="h-6 w-6 text-neutral-600" />
                <p className="mt-2 text-xs">Select a document to inspect its indexed contents.</p>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
