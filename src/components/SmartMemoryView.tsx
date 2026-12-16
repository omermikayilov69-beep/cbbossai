import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Brain,
  Check,
  Loader2,
  Pencil,
  Plus,
  Search,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import type { MemoryCategory, UserMemory } from '../shared/types';
import { api } from '../lib/api';

interface SmartMemoryViewProps {
  onDataChanged: () => void;
}

const CATEGORY_LABELS: Record<MemoryCategory, string> = {
  preference: 'Preference',
  project: 'Project',
  language: 'Language / Stack',
  goal: 'Goal',
  fact: 'Fact',
  other: 'Other',
};

const FILTER_OPTIONS: Array<{ value: MemoryCategory | 'all'; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'preference', label: 'Preferences' },
  { value: 'project', label: 'Projects' },
  { value: 'language', label: 'Languages' },
  { value: 'goal', label: 'Goals' },
  { value: 'fact', label: 'Facts' },
  { value: 'other', label: 'Other' },
];

export function SmartMemoryView({ onDataChanged }: SmartMemoryViewProps) {
  const [memories, setMemories] = useState<UserMemory[]>([]);
  const [memoryEnabled, setMemoryEnabled] = useState(true);
  const [loading, setLoading] = useState(true);
  const [togglingSetting, setTogglingSetting] = useState(false);

  const [newContent, setNewContent] = useState('');
  const [newCategory, setNewCategory] = useState<MemoryCategory>('preference');
  const [creating, setCreating] = useState(false);

  const [searchTerm, setSearchTerm] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<MemoryCategory | 'all'>('all');

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editContent, setEditContent] = useState('');
  const [editCategory, setEditCategory] = useState<MemoryCategory>('fact');
  const [savingEdit, setSavingEdit] = useState(false);

  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const [clearingAll, setClearingAll] = useState(false);

  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const loadMemories = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const data = await api.getMemories();
      setMemories(data.memories);
      setMemoryEnabled(data.memoryEnabled);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load Smart Memory.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadMemories();
  }, [loadMemories]);

  const handleToggleEnabled = async () => {
    if (togglingSetting) return;
    setTogglingSetting(true);
    setErrorMsg(null);
    setStatusMsg(null);
    const next = !memoryEnabled;
    try {
      const saved = await api.setMemoryEnabled(next);
      setMemoryEnabled(saved.memoryEnabled);
      setStatusMsg(
        saved.memoryEnabled
          ? 'Smart Memory enabled. Relevant memories will be retrieved for new messages.'
          : 'Smart Memory paused. New messages will not retrieve or auto-save memories.'
      );
      onDataChanged();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not update Smart Memory preference.');
    } finally {
      setTogglingSetting(false);
    }
  };

  const handleAddMemory = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newContent.trim();
    if (trimmed.length < 2 || creating) return;
    setCreating(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const { memory } = await api.addMemory({
        content: trimmed,
        category: newCategory,
      });
      setMemories((prev) => [memory, ...prev]);
      setNewContent('');
      setStatusMsg('Saved memory to your private profile.');
      onDataChanged();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save memory.');
    } finally {
      setCreating(false);
    }
  };

  const startEditing = (mem: UserMemory) => {
    setEditingId(mem.id);
    setEditContent(mem.content);
    setEditCategory(mem.category);
    setErrorMsg(null);
    setStatusMsg(null);
  };

  const handleSaveEdit = async (id: string) => {
    const trimmed = editContent.trim();
    if (trimmed.length < 2 || savingEdit) return;
    setSavingEdit(true);
    setErrorMsg(null);
    try {
      const { memory } = await api.updateMemory(id, {
        content: trimmed,
        category: editCategory,
      });
      setMemories((prev) => prev.map((item) => (item.id === id ? memory : item)));
      setEditingId(null);
      setStatusMsg('Updated saved memory.');
      onDataChanged();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to update memory.');
    } finally {
      setSavingEdit(false);
    }
  };

  const handleDeleteMemory = async (id: string) => {
    if (deletingId) return;
    setDeletingId(id);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      await api.deleteMemory(id);
      setMemories((prev) => prev.filter((item) => item.id !== id));
      if (editingId === id) setEditingId(null);
      setStatusMsg('Deleted memory.');
      onDataChanged();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to delete memory.');
    } finally {
      setDeletingId(null);
    }
  };

  const handleClearAll = async () => {
    if (clearingAll) return;
    setClearingAll(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await api.clearAllMemories();
      setMemories([]);
      setConfirmClearAll(false);
      setEditingId(null);
      setStatusMsg(`Cleared ${res.deleted} personal memor${res.deleted === 1 ? 'y' : 'ies'}.`);
      onDataChanged();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to clear Smart Memory.');
    } finally {
      setClearingAll(false);
    }
  };

  const filteredMemories = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return memories.filter((item) => {
      if (categoryFilter !== 'all' && item.category !== categoryFilter) return false;
      if (!q) return true;
      return (
        item.content.toLowerCase().includes(q) ||
        CATEGORY_LABELS[item.category].toLowerCase().includes(q) ||
        item.keywords.some((k) => k.toLowerCase().includes(q))
      );
    });
  }, [memories, searchTerm, categoryFilter]);

  const formatTimestamp = (iso: string) => {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return 'Just now';
    return d.toLocaleString([], {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  };

  return (
    <div className="h-full overflow-y-auto px-4 py-6 sm:px-8">
      <div className="mx-auto max-w-4xl space-y-6">
        {/* Header */}
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-white/[0.08] pb-5">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-white/20 bg-white/[0.05]">
              <Brain className="h-5 w-5 text-white" />
            </div>
            <div>
              <h1 className="text-xl font-semibold tracking-tight text-white">Smart Memory</h1>
              <p className="mt-1 text-xs leading-relaxed text-neutral-400">
                Persistent personal preferences, projects, coding languages, and recurring goals
                recalled automatically across sessions and devices.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleToggleEnabled()}
              disabled={togglingSetting}
              className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-medium whitespace-nowrap ${
                memoryEnabled ? 'btn-primary-silver font-semibold' : 'btn-glass'
              }`}
            >
              {togglingSetting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <span>{memoryEnabled ? '●' : '○'}</span>
              )}
              <span>{memoryEnabled ? 'Memory Enabled' : 'Memory Paused'}</span>
            </button>

            {memories.length > 0 && !confirmClearAll && (
              <button
                type="button"
                onClick={() => setConfirmClearAll(true)}
                className="btn-glass inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium whitespace-nowrap"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>Clear All</span>
              </button>
            )}

            {confirmClearAll && (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void handleClearAll()}
                  disabled={clearingAll}
                  className="btn-primary-silver inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold whitespace-nowrap"
                >
                  {clearingAll ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Check className="h-3.5 w-3.5" />
                  )}
                  <span>Confirm Clear ({memories.length})</span>
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmClearAll(false)}
                  disabled={clearingAll}
                  className="btn-glass rounded-lg px-3 py-2 text-xs font-medium"
                >
                  Cancel
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Privacy & Isolation Notice */}
        <div className="glass-subtle flex items-start gap-3 rounded-xl px-4 py-3 text-xs text-neutral-300">
          <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-white" />
          <div className="space-y-0.5">
            <p className="font-medium text-white">Private & Scoped to Your Google Account</p>
            <p className="leading-relaxed text-neutral-400">
              Memories are stored privately under your user ID in Firestore, never shared with other
              users, and filtered per prompt so unrelated items are not injected. Passwords, API
              keys, tokens, and payment numbers are automatically blocked.
            </p>
          </div>
        </div>

        {errorMsg && (
          <div className="flex items-center justify-between gap-3 rounded-lg border border-white/25 bg-white/[0.06] px-3.5 py-2.5 text-xs text-white">
            <span>{errorMsg}</span>
            <button
              type="button"
              onClick={() => setErrorMsg(null)}
              className="text-neutral-300 hover:text-white"
              aria-label="Dismiss error"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {statusMsg && (
          <div className="flex items-center justify-between gap-3 rounded-lg border border-white/15 bg-white/[0.03] px-3.5 py-2.5 text-xs text-neutral-200">
            <span>{statusMsg}</span>
            <button
              type="button"
              onClick={() => setStatusMsg(null)}
              className="text-neutral-400 hover:text-white"
              aria-label="Dismiss notice"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Add Memory Manually */}
        <form onSubmit={(e) => void handleAddMemory(e)} className="glass-surface rounded-xl p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-medium text-white">Add a Memory Manually</span>
            <span className="font-mono text-[11px] text-neutral-500 tabular-nums">
              {newContent.trim().length} / 500
            </span>
          </div>

          <textarea
            rows={2}
            maxLength={500}
            value={newContent}
            onChange={(e) => setNewContent(e.target.value)}
            placeholder="e.g. I prefer strict TypeScript with modular functional components and concise responses."
            className="w-full resize-none rounded-lg border border-white/10 bg-black/50 px-3 py-2 text-sm text-white placeholder:text-neutral-500 focus:border-white/30 focus:outline-none"
          />

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <label htmlFor="memory-category-select" className="text-xs text-neutral-400">
                Category
              </label>
              <select
                id="memory-category-select"
                value={newCategory}
                onChange={(e) => setNewCategory(e.target.value as MemoryCategory)}
                className="rounded-lg border border-white/15 bg-[#0c0c0e] px-2.5 py-1.5 text-xs text-white focus:border-white/35 focus:outline-none"
              >
                {(Object.keys(CATEGORY_LABELS) as MemoryCategory[]).map((cat) => (
                  <option key={cat} value={cat}>
                    {CATEGORY_LABELS[cat]}
                  </option>
                ))}
              </select>
            </div>

            <button
              type="submit"
              disabled={creating || newContent.trim().length < 2}
              className="btn-primary-silver inline-flex items-center gap-1.5 rounded-lg px-4 py-1.5 text-xs font-semibold disabled:cursor-not-allowed disabled:opacity-40"
            >
              {creating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
              <span>Save Memory</span>
            </button>
          </div>
        </form>

        {/* Search & Filters */}
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap items-center gap-1">
            {FILTER_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                onClick={() => setCategoryFilter(opt.value)}
                className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                  categoryFilter === opt.value
                    ? 'bg-white text-black'
                    : 'text-neutral-400 hover:bg-white/[0.06] hover:text-white'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div className="relative w-full sm:w-64">
            <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-neutral-500" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Search memories..."
              className="w-full rounded-lg border border-white/10 bg-black/50 py-1.5 pl-8 pr-3 text-xs text-white placeholder:text-neutral-500 focus:border-white/30 focus:outline-none"
            />
          </div>
        </div>

        {/* Saved Memories List */}
        {loading ? (
          <div className="flex items-center justify-center gap-2 py-12 text-xs text-neutral-400">
            <Loader2 className="h-4 w-4 animate-spin text-white" />
            <span>Loading saved memories...</span>
          </div>
        ) : filteredMemories.length === 0 ? (
          <div className="glass-subtle rounded-xl px-6 py-10 text-center space-y-2">
            <p className="text-sm font-medium text-white">
              {memories.length === 0 ? 'No saved memories yet' : 'No memories match your filter'}
            </p>
            <p className="mx-auto max-w-md text-xs leading-relaxed text-neutral-400">
              {memories.length === 0
                ? 'CBBOSS AI automatically extracts long-term preferences, projects, coding languages, and goals from your chats when enabled, or you can add items manually above.'
                : 'Try clearing the search box or selecting a different category.'}
            </p>
          </div>
        ) : (
          <div className="space-y-2.5 pb-6">
            <div className="text-xs text-neutral-500 tabular-nums">
              Showing {filteredMemories.length} of {memories.length} saved memor
              {memories.length === 1 ? 'y' : 'ies'}
            </div>

            {filteredMemories.map((mem) => {
              const isEditing = editingId === mem.id;
              const isDeleting = deletingId === mem.id;
              return (
                <div key={mem.id} className="glass-subtle rounded-xl p-4 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5 text-xs text-neutral-400 tabular-nums">
                      <span className="font-medium text-neutral-200">
                        {CATEGORY_LABELS[mem.category]}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{mem.source === 'auto' ? 'Auto-extracted' : 'Manual'}</span>
                      <span aria-hidden="true">·</span>
                      <span>Created {formatTimestamp(mem.createdAt)}</span>
                      {mem.updatedAt && mem.updatedAt !== mem.createdAt && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>Edited {formatTimestamp(mem.updatedAt)}</span>
                        </>
                      )}
                    </div>

                    {!isEditing && (
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => startEditing(mem)}
                          className="rounded-md p-1.5 text-neutral-400 transition-colors hover:bg-white/10 hover:text-white"
                          title="Edit memory"
                          aria-label="Edit memory"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteMemory(mem.id)}
                          disabled={isDeleting}
                          className="rounded-md p-1.5 text-neutral-400 transition-colors hover:bg-white/10 hover:text-white disabled:opacity-40"
                          title="Delete memory"
                          aria-label="Delete memory"
                        >
                          {isDeleting ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Trash2 className="h-3.5 w-3.5" />
                          )}
                        </button>
                      </div>
                    )}
                  </div>

                  {isEditing ? (
                    <div className="space-y-3 pt-1">
                      <textarea
                        rows={2}
                        maxLength={500}
                        value={editContent}
                        onChange={(e) => setEditContent(e.target.value)}
                        className="w-full resize-none rounded-lg border border-white/20 bg-black/60 px-3 py-2 text-sm text-white focus:border-white/40 focus:outline-none"
                      />
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <select
                          value={editCategory}
                          onChange={(e) => setEditCategory(e.target.value as MemoryCategory)}
                          className="rounded-lg border border-white/15 bg-[#0c0c0e] px-2.5 py-1.5 text-xs text-white focus:border-white/35 focus:outline-none"
                        >
                          {(Object.keys(CATEGORY_LABELS) as MemoryCategory[]).map((cat) => (
                            <option key={cat} value={cat}>
                              {CATEGORY_LABELS[cat]}
                            </option>
                          ))}
                        </select>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setEditingId(null)}
                            disabled={savingEdit}
                            className="btn-glass rounded-lg px-3 py-1.5 text-xs font-medium"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleSaveEdit(mem.id)}
                            disabled={savingEdit || editContent.trim().length < 2}
                            className="btn-primary-silver inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-semibold disabled:opacity-40"
                          >
                            {savingEdit ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Check className="h-3.5 w-3.5" />
                            )}
                            <span>Save</span>
                          </button>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <p className="text-sm leading-relaxed text-neutral-100">{mem.content}</p>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
