import { useEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  AlertTriangle,
  ArrowUp,
  BookOpen,
  Brain,
  ChevronDown,
  ChevronRight,
  Download,
  FileCode2,
  Loader2,
  Paperclip,
  Plus,
  RotateCcw,
  Search,
  Server,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import type {
  AdapterKind,
  AssistantMode,
  ChatMessage,
  Conversation,
  ConversationSummary,
  EngineConfigPublic,
  EngineHealthResult,
  MemoryCategory,
  MessageAttachment,
  RetrievedChunk,
} from '../shared/types';
import { api, triggerDownload } from '../lib/api';
import { CodeBlock } from './CodeBlock';

interface ChatViewProps {
  engineConfig: EngineConfigPublic | null;
  engineHealth: EngineHealthResult | null;
  canManageEngine?: boolean;
  memoryEnabled?: boolean;
  onOpenSmartMemory?: () => void;
  onOpenEngineSetup: () => void;
  onSendCodeToWorkspace: (code: string, language: string) => void;
  onDataChanged: () => void;
  onRefreshHealth?: () => void;
  onProviderActivity?: () => void;
}

const STARTER_PROMPTS: Array<{ label: string; mode: AssistantMode; prompt: string }> = [
  {
    label: 'Roblox RemoteEvent security',
    mode: 'roblox',
    prompt: 'How should I validate OnServerEvent parameters in Roblox Luau to prevent purchase exploits?',
  },
  {
    label: 'DataStore UpdateAsync pattern',
    mode: 'roblox',
    prompt: 'Show the recommended DataStore UpdateAsync retry and BindToClose persistence pattern in Luau.',
  },
  {
    label: 'Luau strict typing & task library',
    mode: 'coding',
    prompt: 'Summarize Luau strict mode directives and replacing legacy wait/spawn with the task library.',
  },
  {
    label: 'QLoRA fine-tuning checklist',
    mode: 'general',
    prompt: 'What are the key steps for fine-tuning an independent open-weight model with QLoRA in PyTorch?',
  },
];

export function ChatView({
  engineConfig,
  engineHealth,
  canManageEngine = false,
  memoryEnabled = true,
  onOpenSmartMemory,
  onOpenEngineSetup,
  onSendCodeToWorkspace,
  onDataChanged,
  onRefreshHealth,
  onProviderActivity,
}: ChatViewProps) {
  const [summaries, setSummaries] = useState<ConversationSummary[]>([]);
  const [activeConv, setActiveConv] = useState<Conversation | null>(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [draft, setDraft] = useState('');
  const [mode, setMode] = useState<AssistantMode>('general');
  const [ragEnabled, setRagEnabled] = useState(true);
  const [attachments, setAttachments] = useState<MessageAttachment[]>([]);
  const [streaming, setStreaming] = useState(false);
  const [streamingText, setStreamingText] = useState('');
  const [streamingChunks, setStreamingChunks] = useState<RetrievedChunk[]>([]);
  const [streamingMemories, setStreamingMemories] = useState<
    Array<{ id: string; category: MemoryCategory; content: string }>
  >([]);
  const [streamProviderInfo, setStreamProviderInfo] = useState<{
    adapter: AdapterKind;
    modelName: string;
    fallbackUsed: boolean;
    reason?: string;
  } | null>(null);
  const [memoryBanner, setMemoryBanner] = useState<string | null>(null);
  const [repairNotice, setRepairNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [expandedPromptIds, setExpandedPromptIds] = useState<Record<string, boolean>>({});
  const [expandedRagIds, setExpandedRagIds] = useState<Record<string, boolean>>({});
  const [showHistoryMobile, setShowHistoryMobile] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const endOfMessagesRef = useRef<HTMLDivElement | null>(null);

  const isEngineConfigured =
    Boolean(engineConfig) &&
    engineConfig!.adapter !== 'unconfigured' &&
    Boolean(engineConfig!.endpoint.trim()) &&
    (engineConfig!.adapter === 'custom' || Boolean(engineConfig!.modelName.trim()));

  const effectiveHasApiKey =
    engineHealth && engineHealth.adapter === engineConfig?.adapter
      ? engineHealth.hasApiKey
      : Boolean(engineConfig?.hasApiKey);

  const needsProviderSecret =
    isEngineConfigured && Boolean(engineConfig?.requiresApiKey && !effectiveHasApiKey);

  const adapterDisplayName =
    engineConfig?.adapter === 'huggingface'
      ? 'Hugging Face Router'
      : engineConfig?.adapter === 'openrouter_free'
        ? 'OpenRouter (:free)'
        : engineConfig?.adapter === 'groq_free'
          ? 'Groq Free'
          : engineConfig?.adapter || 'configured endpoint';

  const loadConversations = async (selectId?: string) => {
    try {
      const { conversations } = await api.listConversations();
      setSummaries(conversations);
      const targetId = selectId ?? activeConv?.id ?? conversations[0]?.id;
      if (targetId) {
        const { conversation } = await api.getConversation(targetId);
        setActiveConv(conversation);
        setMode(conversation.mode);
        setRagEnabled(conversation.ragEnabled);
      } else {
        setActiveConv(null);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load conversation history.');
    }
  };

  useEffect(() => {
    void loadConversations();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    endOfMessagesRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [activeConv?.messages.length, streamingText]);

  const handleNewConversation = async (initialMode?: AssistantMode) => {
    try {
      setErrorMsg(null);
      const { conversation } = await api.createConversation({
        mode: initialMode ?? mode,
        ragEnabled,
      });
      setActiveConv(conversation);
      setMode(conversation.mode);
      setRagEnabled(conversation.ragEnabled);
      const { conversations } = await api.listConversations();
      setSummaries(conversations);
      onDataChanged();
      setShowHistoryMobile(false);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not create conversation.');
    }
  };

  const handleSelectConversation = async (id: string) => {
    if (streaming) return;
    try {
      const { conversation } = await api.getConversation(id);
      setActiveConv(conversation);
      setMode(conversation.mode);
      setRagEnabled(conversation.ragEnabled);
      setErrorMsg(null);
      setShowHistoryMobile(false);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not load conversation.');
    }
  };

  const handleDeleteConversation = async (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (streaming) return;
    try {
      await api.deleteConversation(id);
      const { conversations } = await api.listConversations();
      setSummaries(conversations);
      if (activeConv?.id === id) {
        if (conversations[0]) {
          const { conversation } = await api.getConversation(conversations[0].id);
          setActiveConv(conversation);
        } else {
          setActiveConv(null);
        }
      }
      onDataChanged();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to delete conversation.');
    }
  };

  const handleFileAttach = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    setErrorMsg(null);

    const next: MessageAttachment[] = [];
    for (const file of Array.from(files).slice(0, 4)) {
      const isImage = file.type.startsWith('image/');
      if (isImage) {
        if (file.size > 1024 * 1024) {
          setErrorMsg(`Image "${file.name}" exceeds the 1 MB limit.`);
          continue;
        }
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result || ''));
          reader.onerror = () => reject(new Error('Failed to read image.'));
          reader.readAsDataURL(file);
        });
        next.push({
          id: `att_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          name: file.name,
          mimeType: file.type,
          size: file.size,
          kind: 'image',
          content: dataUrl,
        });
      } else {
        if (file.size > 2 * 1024 * 1024) {
          setErrorMsg(`File "${file.name}" exceeds the 2 MB limit.`);
          continue;
        }
        const text = await file.text();
        if (text.includes('\0')) {
          setErrorMsg(`Binary file "${file.name}" is not supported.`);
          continue;
        }
        next.push({
          id: `att_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          name: file.name,
          mimeType: file.type || 'text/plain',
          size: file.size,
          kind: 'text',
          content: text,
        });
      }
    }

    setAttachments((prev) => [...prev, ...next].slice(0, 5));
    e.target.value = '';
  };

  const runStream = async (options: {
    promptText: string;
    overrideMode?: AssistantMode;
    regenerate?: boolean;
  }) => {
    if (streaming) return;
    const text = options.promptText.trim();
    if (!options.regenerate && !text && attachments.length === 0) return;

    setErrorMsg(null);
    let targetConv = activeConv;
    const useMode = options.overrideMode ?? mode;

    try {
      if (!targetConv) {
        const created = await api.createConversation({
          mode: useMode,
          ragEnabled,
        });
        targetConv = created.conversation;
        setActiveConv(targetConv);
      }

      const outgoingAttachments = options.regenerate ? [] : attachments;
      if (!options.regenerate) {
        setDraft('');
        setAttachments([]);
        const optimisticUser: ChatMessage = {
          id: `temp_${Date.now()}`,
          role: 'user',
          content: text,
          createdAt: new Date().toISOString(),
          mode: useMode,
          attachments: outgoingAttachments.length > 0 ? outgoingAttachments : undefined,
        };
        setActiveConv((prev) =>
          prev
            ? { ...prev, messages: [...prev.messages, optimisticUser] }
            : targetConv
              ? { ...targetConv, messages: [optimisticUser] }
              : null
        );
      }

      setStreaming(true);
      setStreamingText('');
      setStreamingChunks([]);
      setStreamingMemories([]);
      setStreamProviderInfo(null);
      setMemoryBanner(null);
      setRepairNotice(null);

      const controller = new AbortController();
      abortRef.current = controller;

      let recalledCount = 0;
      let receivedDone = false;
      const streamResult = await api.streamChat(
        {
          conversationId: targetConv.id,
          message: text,
          mode: useMode,
          ragEnabled,
          attachments: outgoingAttachments,
          regenerate: options.regenerate,
        },
        {
          signal: controller.signal,
          onMemory: (info) => {
            const list = info.recalled ?? [];
            recalledCount = list.length;
            setStreamingMemories(list);
          },
          onRetrieval: (chunks) => setStreamingChunks(chunks),
          onProviderSwitch: (info) => {
            setStreamProviderInfo(info);
            onProviderActivity?.();
          },
          onRepairStart: (info) => {
            setRepairNotice(info.message);
            setStreamingText('');
          },
          onToken: (token) => setStreamingText((prev) => prev + token),
          onNotice: (noticeMsg) => {
            if (noticeMsg) {
              setActiveConv((prev) =>
                prev ? { ...prev, messages: [...prev.messages, noticeMsg] } : prev
              );
            }
            onRefreshHealth?.();
            onProviderActivity?.();
          },
          onDone: ({ conversation, savedMemories, provider }) => {
            receivedDone = true;
            setActiveConv(conversation);
            setStreamingText('');
            setStreamingChunks([]);
            setStreamingMemories([]);
            setStreamProviderInfo(null);
            setRepairNotice(null);
            if (provider) {
              onProviderActivity?.();
            }
            if (savedMemories && savedMemories.length > 0) {
              setMemoryBanner(
                `Saved ${savedMemories.length} new personal memor${savedMemories.length === 1 ? 'y' : 'ies'}: "${savedMemories[0].content}"`
              );
            } else if (recalledCount > 0) {
              setMemoryBanner(
                `Used ${recalledCount} relevant personal memor${recalledCount === 1 ? 'y' : 'ies'} for context`
              );
            }
          },
        }
      );

      if (!receivedDone && !streamResult.receivedNotice) {
        const refreshed = await api.getConversation(targetConv.id).catch(() => null);
        if (refreshed?.conversation) {
          setActiveConv(refreshed.conversation);
          const last = refreshed.conversation.messages[refreshed.conversation.messages.length - 1];
          if (!last || last.role === 'user') {
            setErrorMsg(
              'The chat stream closed before receiving a model response. Check your provider status in Engine & Models and retry.'
            );
          }
        } else {
          setErrorMsg('The chat stream ended unexpectedly without a response.');
        }
      }

      const { conversations } = await api.listConversations();
      setSummaries(conversations);
      onDataChanged();
    } catch (err) {
      if ((err as Error).name === 'AbortError') {
        if (targetConv) {
          const { conversation } = await api.getConversation(targetConv.id);
          setActiveConv(conversation);
        }
      } else {
        if (targetConv) {
          const refreshed = await api.getConversation(targetConv.id).catch(() => null);
          if (refreshed?.conversation) {
            setActiveConv(refreshed.conversation);
          }
        }
        setErrorMsg(err instanceof Error ? err.message : 'Streaming failed.');
      }
    } finally {
      setStreaming(false);
      setStreamingText('');
      setStreamingChunks([]);
      setStreamingMemories([]);
      setStreamProviderInfo(null);
      abortRef.current = null;
    }
  };

  const handleStop = () => {
    abortRef.current?.abort();
  };

  const handleExportMarkdown = () => {
    if (!activeConv) return;
    const lines = [
      `# ${activeConv.title}`,
      `Mode: ${activeConv.mode} | Created: ${new Date(activeConv.createdAt).toLocaleString()}`,
      '',
    ];
    for (const msg of activeConv.messages) {
      const label =
        msg.role === 'user'
          ? 'User'
          : msg.role === 'assistant'
            ? `CBBOSS AI (${msg.modelName || msg.adapter || 'local'})`
            : 'System Notice';
      lines.push(`## ${label}`, '', msg.content, '');
    }
    triggerDownload(
      `${activeConv.title.toLowerCase().replace(/[^a-z0-9]+/g, '_') || 'conversation'}.md`,
      lines.join('\n'),
      'text/markdown;charset=utf-8'
    );
  };

  const filteredSummaries = summaries.filter((s) =>
    s.title.toLowerCase().includes(searchTerm.toLowerCase()) ||
    s.lastMessagePreview.toLowerCase().includes(searchTerm.toLowerCase())
  );

  const canRegenerate =
    !streaming &&
    Boolean(activeConv?.messages.some((m) => m.role === 'user'));

  return (
    <div className="relative flex h-full min-h-0 flex-1 overflow-hidden">
      {/* Persistent Conversation Memory Rail */}
      <aside
        className={`${
          showHistoryMobile ? 'absolute inset-y-0 left-0 z-40 flex w-72 bg-[#0a0a0a]' : 'hidden'
        } lg:static lg:flex lg:w-64 xl:w-72 shrink-0 flex-col border-r border-white/[0.08] bg-white/[0.015]`}
      >
        <div className="flex items-center justify-between gap-2 border-b border-white/[0.08] px-4 py-3">
          <span className="text-xs font-medium text-neutral-400">
            Memory · {summaries.length} thread{summaries.length === 1 ? '' : 's'}
          </span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => void handleNewConversation()}
              className="inline-flex items-center gap-1 rounded-md border border-white/15 bg-white/5 px-2.5 py-1 text-xs font-medium text-white transition-colors hover:bg-white hover:text-black whitespace-nowrap shrink-0"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>New</span>
            </button>
            <button
              type="button"
              onClick={() => setShowHistoryMobile(false)}
              className="rounded p-1 text-neutral-400 hover:text-white lg:hidden"
              aria-label="Close history"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="p-3">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-neutral-500" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Search memory..."
              className="w-full rounded-md border border-white/10 bg-black/40 py-1.5 pl-8 pr-3 text-xs text-neutral-100 placeholder:text-neutral-500 focus:border-white/30 focus:outline-none"
            />
          </div>
        </div>

        <div className="flex-1 overflow-y-auto px-2 pb-4">
          {filteredSummaries.length === 0 ? (
            <p className="px-3 py-6 text-center text-xs text-neutral-500">
              {summaries.length === 0
                ? 'No saved conversations yet.'
                : 'No threads match your search.'}
            </p>
          ) : (
            <div className="space-y-0.5">
              {filteredSummaries.map((item) => {
                const isActive = item.id === activeConv?.id;
                return (
                  <div
                    key={item.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => void handleSelectConversation(item.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        void handleSelectConversation(item.id);
                      }
                    }}
                    className={`group flex w-full cursor-pointer items-start justify-between gap-2 rounded-md px-3 py-2.5 text-left transition-colors ${
                      isActive
                        ? 'bg-white/10 text-white'
                        : 'text-neutral-400 hover:bg-white/[0.04] hover:text-neutral-200'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-xs font-medium text-inherit">
                        {item.title}
                      </div>
                      <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-neutral-500 tabular-nums">
                        <span className="capitalize">{item.mode}</span>
                        <span aria-hidden="true">·</span>
                        <span>{item.messageCount} msg</span>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={(e) => void handleDeleteConversation(item.id, e)}
                      className="rounded p-1 text-neutral-500 opacity-0 transition-opacity hover:bg-white/10 hover:text-white group-hover:opacity-100 focus:opacity-100"
                      title="Delete conversation"
                      aria-label={`Delete ${item.title}`}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </aside>

      {/* Main Chat Column */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Compact Conversation Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] px-4 py-2.5 sm:px-6">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setShowHistoryMobile(true)}
              className="rounded-md border border-white/10 px-2.5 py-1 text-xs text-neutral-300 hover:bg-white/5 lg:hidden whitespace-nowrap shrink-0"
            >
              History ({summaries.length})
            </button>

            <div className="flex items-center gap-1 rounded-md border border-white/10 bg-black/40 p-0.5">
              {(['general', 'coding', 'roblox'] as AssistantMode[]).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setMode(m)}
                  className={`rounded px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    mode === m
                      ? 'bg-white text-black'
                      : 'text-neutral-400 hover:text-white'
                  }`}
                >
                  {m === 'general' ? 'General' : m === 'coding' ? 'Code' : 'Roblox Luau'}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => setRagEnabled((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs transition-colors whitespace-nowrap shrink-0 ${
                ragEnabled
                  ? 'border-white/25 bg-white/[0.07] text-white'
                  : 'border-white/10 text-neutral-500 hover:text-neutral-300'
              }`}
              title="Retrieve relevant passages from the local custom knowledge base"
            >
              <BookOpen className="h-3.5 w-3.5" />
              <span>RAG {ragEnabled ? 'On' : 'Off'}</span>
            </button>

            {onOpenSmartMemory && (
              <button
                type="button"
                onClick={onOpenSmartMemory}
                className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs transition-colors whitespace-nowrap shrink-0 ${
                  memoryEnabled
                    ? 'border-white/25 bg-white/[0.07] text-white hover:bg-white/[0.12]'
                    : 'border-white/10 text-neutral-500 hover:text-neutral-300'
                }`}
                title="Manage personal Smart Memory in Settings"
              >
                <Brain className="h-3.5 w-3.5" />
                <span>Memory {memoryEnabled ? 'On' : 'Paused'}</span>
              </button>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {activeConv && activeConv.messages.length > 0 && (
              <button
                type="button"
                onClick={handleExportMarkdown}
                className="inline-flex items-center gap-1.5 rounded-md border border-white/10 px-2.5 py-1 text-xs text-neutral-300 transition-colors hover:bg-white/10 hover:text-white whitespace-nowrap shrink-0"
              >
                <Download className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Export</span>
              </button>
            )}
          </div>
        </div>

        {/* Honest Engine Status Banner when unconfigured or disconnected */}
        {(!isEngineConfigured || (engineHealth && !engineHealth.connected)) && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 bg-white/[0.03] px-4 py-2.5 sm:px-6">
            <div className="flex items-center gap-2.5 text-xs text-neutral-300 min-w-0">
              <AlertTriangle className="h-4 w-4 shrink-0 text-neutral-200" />
              <span className="truncate">
                {!isEngineConfigured
                  ? 'Offline mode. Messages still save to memory and run real local RAG retrieval—zero fake AI answers are generated.'
                  : needsProviderSecret
                    ? canManageEngine
                      ? `${engineConfig?.modelName || engineConfig?.adapter} (${adapterDisplayName}) requires ${engineConfig?.envVarName || 'a provider token'} in server environment variables.`
                      : 'AI server credentials are not configured yet. Please contact the administrator.'
                    : engineHealth?.message ||
                      `Model server disconnected (${engineConfig?.modelName || engineConfig?.adapter}).`}
              </span>
            </div>
            {canManageEngine ? (
              <button
                type="button"
                onClick={onOpenEngineSetup}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-white underline underline-offset-4 hover:text-neutral-300 whitespace-nowrap shrink-0"
              >
                <Server className="h-3.5 w-3.5" />
                <span>{needsProviderSecret ? 'Setup Instructions' : 'Configure Engine'}</span>
              </button>
            ) : (
              <span className="text-[11px] font-mono text-neutral-400 whitespace-nowrap shrink-0">
                Managed by Admin
              </span>
            )}
          </div>
        )}

        {/* Messages Viewport */}
        <div className="flex-1 overflow-y-auto px-4 py-6 sm:px-8">
          <div className="mx-auto max-w-3xl space-y-6">
            {(!activeConv || activeConv.messages.length === 0) && !streaming ? (
              <div className="py-10 sm:py-16">
                <div className="flex items-center gap-3.5">
                  <div className="flex h-10 w-10 items-center justify-center rounded-lg border border-white/20 bg-white/[0.04]">
                    <svg
                      viewBox="0 0 24 24"
                      fill="none"
                      className="h-5 w-5 text-white"
                      aria-hidden="true"
                    >
                      <path
                        d="M12 2.75L20.25 7.5V16.5L12 21.25L3.75 16.5V7.5L12 2.75Z"
                        stroke="currentColor"
                        strokeWidth="1.5"
                      />
                      <circle cx="12" cy="12" r="2" fill="currentColor" />
                    </svg>
                  </div>
                  <div>
                    <p className="text-xs font-medium text-neutral-400">
                      Independent Open-Source Architecture ·{' '}
                      {engineConfig?.modelName
                        ? `${adapterDisplayName} · ${engineConfig.modelName}`
                        : 'Offline Mode'}
                    </p>
                    <h2 className="cbboss-wordmark mt-0.5 text-3xl font-bold tracking-tight sm:text-4xl">
                      CBBOSS AI
                    </h2>
                  </div>
                </div>
                <p className="mt-4 max-w-xl text-sm leading-relaxed text-neutral-400">
                  Powered by replaceable zero-cost open-source coding models (OpenRouter{' '}
                  <code className="font-mono text-neutral-200">:free</code>, Groq Free Tier, optional
                  Hugging Face, or self-hosted runtimes) with zero paid APIs. Every message uses
                  persistent memory and live hybrid BM25 knowledge retrieval.
                </p>

                <div className="mt-8 grid gap-2.5 sm:grid-cols-2">
                  {STARTER_PROMPTS.map((item) => (
                    <button
                      key={item.label}
                      type="button"
                      onClick={() => {
                        setMode(item.mode);
                        void runStream({ promptText: item.prompt, overrideMode: item.mode });
                      }}
                      className="group rounded-lg border border-white/[0.09] bg-white/[0.02] p-4 text-left transition-colors hover:border-white/25 hover:bg-white/[0.05]"
                    >
                      <div className="text-xs font-medium text-neutral-400 capitalize">
                        {item.mode === 'roblox' ? 'Roblox Luau' : item.mode}
                      </div>
                      <div className="mt-1 text-sm font-medium text-white">{item.label}</div>
                      <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-neutral-400">
                        {item.prompt}
                      </p>
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <>
                {activeConv?.messages.map((msg) => (
                  <div key={msg.id} className="space-y-2">
                    <div className="flex items-center gap-2 text-xs text-neutral-500">
                      <span className="font-medium text-neutral-300">
                        {msg.role === 'user'
                          ? 'You'
                          : msg.role === 'assistant'
                            ? 'CBBOSS AI'
                            : 'Engine Notice'}
                      </span>
                      {msg.modelName && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono text-[11px]">{msg.modelName}</span>
                        </>
                      )}
                      {msg.mode && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="capitalize">{msg.mode}</span>
                        </>
                      )}
                      <span aria-hidden="true">·</span>
                      <span className="tabular-nums">
                        {new Date(msg.createdAt).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </span>
                    </div>

                    {msg.role === 'user' ? (
                      <div className="rounded-lg border border-white/10 bg-white/[0.05] px-4 py-3 text-sm leading-relaxed text-white whitespace-pre-wrap">
                        {msg.content}
                        {msg.attachments && msg.attachments.length > 0 && (
                          <div className="mt-3 flex flex-wrap gap-2 border-t border-white/10 pt-2.5">
                            {msg.attachments.map((att) => (
                              <div
                                key={att.id}
                                className="flex items-center gap-2 rounded border border-white/10 bg-black/40 px-2.5 py-1.5 text-xs text-neutral-300"
                              >
                                {att.kind === 'image' ? (
                                  <img
                                    src={att.content}
                                    alt={att.name}
                                    className="h-6 w-6 rounded object-cover"
                                  />
                                ) : (
                                  <FileCode2 className="h-3.5 w-3.5 text-neutral-400" />
                                )}
                                <span className="max-w-[160px] truncate font-mono text-[11px]">
                                  {att.name}
                                </span>
                                <span className="text-[11px] text-neutral-500 tabular-nums">
                                  {Math.max(1, Math.round(att.size / 1024))} KB
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    ) : msg.role === 'system_notice' ? (
                      <div className="glass-surface rounded-xl p-4">
                        <div className="flex items-start justify-between gap-3">
                          <div className="flex items-start gap-2.5">
                            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-white" />
                            <div className="space-y-1.5">
                              <p className="text-sm font-medium text-white">
                                {msg.noticeCode === 'engine_auth_required'
                                  ? 'Free Provider Token Required'
                                  : msg.noticeCode === 'engine_unconfigured'
                                    ? 'AI Engine Not Configured'
                                    : msg.noticeCode === 'engine_error'
                                      ? 'Model Request Failed'
                                      : 'Model Server Unreachable'}
                              </p>
                              <p className="text-xs leading-relaxed text-neutral-300">
                                {msg.content}
                              </p>
                            </div>
                          </div>
                          {canManageEngine && (
                            <button
                              type="button"
                              onClick={onOpenEngineSetup}
                              className="btn-primary-silver rounded-lg px-3 py-1.5 text-xs font-semibold whitespace-nowrap shrink-0"
                            >
                              {msg.noticeCode === 'engine_auth_required' || msg.noticeCode === 'engine_error'
                                ? 'Engine Settings'
                                : 'Connect Model'}
                            </button>
                          )}
                        </div>

                        {msg.retrievedChunks && msg.retrievedChunks.length > 0 && (
                          <div className="mt-4 border-t border-white/10 pt-3">
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedRagIds((prev) => ({
                                  ...prev,
                                  [msg.id]: !(prev[msg.id] ?? true),
                                }))
                              }
                              className="inline-flex items-center gap-1.5 text-xs font-medium text-neutral-200 hover:text-white"
                            >
                              {(expandedRagIds[msg.id] ?? true) ? (
                                <ChevronDown className="h-3.5 w-3.5" />
                              ) : (
                                <ChevronRight className="h-3.5 w-3.5" />
                              )}
                              <span>
                                Retrieved Local Knowledge ({msg.retrievedChunks.length} passage
                                {msg.retrievedChunks.length === 1 ? '' : 's'})
                              </span>
                            </button>

                            {(expandedRagIds[msg.id] ?? true) && (
                              <div className="mt-2.5 space-y-2">
                                {msg.retrievedChunks.map((chunk) => (
                                  <div
                                    key={chunk.chunkId}
                                    className="rounded border border-white/[0.08] bg-black/50 p-3"
                                  >
                                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                                      <span className="font-medium text-neutral-200">
                                        {chunk.docTitle} · {chunk.section}
                                      </span>
                                      <span className="font-mono text-[11px] text-neutral-400 tabular-nums">
                                        {chunk.domain} · score {chunk.score.toFixed(2)}
                                      </span>
                                    </div>
                                    <p className="mt-1.5 whitespace-pre-wrap font-mono text-[12px] leading-relaxed text-neutral-400 line-clamp-5">
                                      {chunk.content}
                                    </p>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        )}

                        {msg.assembledPromptPreview && (
                          <div className="mt-3 border-t border-white/10 pt-2.5">
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedPromptIds((prev) => ({
                                  ...prev,
                                  [msg.id]: !prev[msg.id],
                                }))
                              }
                              className="inline-flex items-center gap-1.5 text-xs text-neutral-400 hover:text-white"
                            >
                              {expandedPromptIds[msg.id] ? (
                                <ChevronDown className="h-3.5 w-3.5" />
                              ) : (
                                <ChevronRight className="h-3.5 w-3.5" />
                              )}
                              <span>Inspect assembled prompt payload</span>
                            </button>
                            {expandedPromptIds[msg.id] && (
                              <pre className="mt-2 max-h-60 overflow-auto rounded border border-white/10 bg-black/70 p-3 font-mono text-[11px] leading-relaxed text-neutral-400 whitespace-pre-wrap">
                                {msg.assembledPromptPreview}
                              </pre>
                            )}
                          </div>
                        )}
                      </div>
                    ) : (
                      <div className="space-y-3">
                        {msg.retrievedChunks && msg.retrievedChunks.length > 0 && (
                          <div className="text-xs text-neutral-400">
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedRagIds((prev) => ({
                                  ...prev,
                                  [msg.id]: !prev[msg.id],
                                }))
                              }
                              className="inline-flex items-center gap-1.5 hover:text-white"
                            >
                              {expandedRagIds[msg.id] ? (
                                <ChevronDown className="h-3.5 w-3.5" />
                              ) : (
                                <ChevronRight className="h-3.5 w-3.5" />
                              )}
                              <span>
                                Grounded with {msg.retrievedChunks.length} local knowledge source
                                {msg.retrievedChunks.length === 1 ? '' : 's'}
                              </span>
                            </button>
                            {expandedRagIds[msg.id] && (
                              <div className="mt-2 space-y-1.5 border-t border-white/10 pt-2">
                                {msg.retrievedChunks.map((c) => (
                                  <div key={c.chunkId} className="font-mono text-[11px] text-neutral-400">
                                    {c.docTitle} · {c.section} (score {c.score.toFixed(2)})
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        )}

                        <div className="cbboss-prose">
                          <ReactMarkdown
                            remarkPlugins={[remarkGfm]}
                            components={{
                              code({ className, children, ...props }) {
                                const match = /language-([\w-]+)/.exec(className || '');
                                const text = String(children).replace(/\n$/, '');
                                if (match || text.includes('\n')) {
                                  return (
                                    <CodeBlock
                                      code={text}
                                      language={match?.[1] || 'plaintext'}
                                      onSendToWorkspace={onSendCodeToWorkspace}
                                    />
                                  );
                                }
                                return (
                                  <code className={className} {...props}>
                                    {children}
                                  </code>
                                );
                              },
                            }}
                          >
                            {msg.content}
                          </ReactMarkdown>
                        </div>

                        {msg.codeVerification && msg.codeVerification.blocksChecked > 0 && (
                          <div className="rounded-lg border border-white/10 bg-white/[0.025] p-3 text-xs space-y-2">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="font-medium text-white tabular-nums">
                                Static Code Review · {msg.codeVerification.blocksChecked} block
                                {msg.codeVerification.blocksChecked === 1 ? '' : 's'} checked
                                {msg.codeVerification.repairedAutomatically
                                  ? ' · Auto-repaired'
                                  : msg.codeVerification.repairAttempted
                                    ? ' · Repair attempted'
                                    : ''}
                              </span>
                              <span className="font-mono text-[11px] text-neutral-400">
                                Static check only · Not executed at runtime
                              </span>
                            </div>
                            <div className="space-y-1.5">
                              {msg.codeVerification.results.map((r) => (
                                <div
                                  key={r.index}
                                  className="rounded border border-white/[0.07] bg-black/40 px-2.5 py-1.5 font-mono text-[11px] text-neutral-300 tabular-nums"
                                >
                                  <span className="text-white">
                                    #{r.index} {r.language}
                                  </span>{' '}
                                  ·{' '}
                                  <span
                                    className={
                                      r.errors > 0
                                        ? 'text-white font-semibold'
                                        : r.warnings > 0
                                          ? 'text-neutral-200 font-medium'
                                          : 'text-neutral-400'
                                    }
                                  >
                                    {r.errors} errors, {r.warnings} warnings
                                  </span>{' '}
                                  · <span className="text-neutral-500">{r.analyzerEngine}</span>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                ))}

                {streaming && (
                  <div className="space-y-2 rounded-lg border border-white/[0.08] bg-white/[0.02] p-4">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-neutral-400">
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-white" />
                      <span className="font-medium text-white">CBBOSS AI</span>
                      <span aria-hidden="true">·</span>
                      <span>
                        {repairNotice
                          ? repairNotice
                          : streamProviderInfo?.fallbackUsed
                            ? streamingText
                              ? `Streaming via Groq Fallback (${streamProviderInfo.modelName})`
                              : `Switched to Groq Fallback (${streamProviderInfo.modelName})`
                            : streamingText
                              ? `Streaming from ${engineConfig?.modelName || 'configured model'}`
                              : streamingChunks.length > 0
                                ? `Retrieved ${streamingChunks.length} passages, awaiting model response...`
                                : `Querying ${engineConfig?.modelName || 'configured engine'}...`}
                      </span>
                      {streamProviderInfo?.reason && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono text-[11px] text-neutral-300">
                            {streamProviderInfo.reason}
                          </span>
                        </>
                      )}
                      {streamingMemories.length > 0 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="text-neutral-300 tabular-nums">
                            {streamingMemories.length} personal memor
                            {streamingMemories.length === 1 ? 'y' : 'ies'} recalled
                          </span>
                        </>
                      )}
                    </div>
                    {streamingText && (
                      <div className="cbboss-prose whitespace-pre-wrap pt-1">{streamingText}</div>
                    )}
                  </div>
                )}
              </>
            )}

            <div ref={endOfMessagesRef} />
          </div>
        </div>

        {/* Composer */}
        <div className="border-t border-white/[0.08] bg-black/50 px-4 py-3.5 sm:px-8">
          <div className="mx-auto max-w-3xl">
            {memoryBanner && !streaming && (
              <div className="mb-2.5 flex items-center justify-between gap-2 rounded-lg border border-white/15 bg-white/[0.03] px-3 py-1.5 text-xs text-neutral-300">
                <div className="flex items-center gap-2 min-w-0">
                  <Brain className="h-3.5 w-3.5 shrink-0 text-white" />
                  <span className="truncate">{memoryBanner}</span>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {onOpenSmartMemory && (
                    <button
                      type="button"
                      onClick={onOpenSmartMemory}
                      className="text-white underline underline-offset-4 hover:text-neutral-300"
                    >
                      Manage
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setMemoryBanner(null)}
                    className="text-neutral-400 hover:text-white"
                    aria-label="Dismiss memory notice"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            )}

            {errorMsg && (
              <div className="mb-2.5 flex items-center justify-between gap-2 rounded-lg border border-white/25 bg-white/[0.06] px-3 py-2 text-xs text-neutral-100">
                <span>{errorMsg}</span>
                <button
                  type="button"
                  onClick={() => setErrorMsg(null)}
                  className="text-neutral-300 transition-colors hover:text-white"
                  aria-label="Dismiss error"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            )}

            {attachments.length > 0 && (
              <div className="mb-2.5 flex flex-wrap gap-2">
                {attachments.map((att) => (
                  <div
                    key={att.id}
                    className="inline-flex items-center gap-2 rounded-md border border-white/15 bg-white/[0.04] px-2.5 py-1 text-xs text-neutral-200"
                  >
                    <span className="max-w-[180px] truncate font-mono text-[11px]">{att.name}</span>
                    <button
                      type="button"
                      onClick={() =>
                        setAttachments((prev) => prev.filter((item) => item.id !== att.id))
                      }
                      className="text-neutral-400 hover:text-white"
                      aria-label={`Remove ${att.name}`}
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            <div className="glass-surface rounded-xl p-2.5">
              <textarea
                rows={2}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    void runStream({ promptText: draft });
                  }
                }}
                placeholder={
                  needsProviderSecret
                    ? canManageEngine
                      ? `Configure ${engineConfig?.envVarName || 'token'} on the server to stream from ${engineConfig?.modelName}...`
                      : 'AI engine awaiting server configuration by administrator...'
                    : isEngineConfigured
                      ? `Message ${engineConfig?.modelName || engineConfig?.adapter}... (Enter to send, Shift+Enter for newline)`
                      : 'Message CBBOSS AI...'
                }
                className="max-h-48 w-full resize-none bg-transparent px-2 py-1 text-sm text-white placeholder:text-neutral-500 focus:outline-none"
              />

              <div className="mt-2 flex items-center justify-between gap-2 border-t border-white/[0.06] pt-2">
                <div className="flex items-center gap-1">
                  <input
                    ref={fileInputRef}
                    type="file"
                    multiple
                    accept=".txt,.md,.lua,.luau,.py,.js,.jsx,.ts,.tsx,.json,.yaml,.yml,.html,.css,.sql,.sh,.rs,.go,.cpp,.c,.h,image/png,image/jpeg,image/webp,image/gif"
                    onChange={(e) => void handleFileAttach(e)}
                    className="hidden"
                  />
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs text-neutral-400 transition-colors hover:bg-white/10 hover:text-white whitespace-nowrap shrink-0"
                    title="Attach code, document, or image"
                  >
                    <Paperclip className="h-3.5 w-3.5" />
                    <span className="hidden sm:inline">Attach</span>
                  </button>

                  {canRegenerate && (
                    <button
                      type="button"
                      onClick={() => void runStream({ promptText: '', regenerate: true })}
                      className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs text-neutral-400 transition-colors hover:bg-white/10 hover:text-white whitespace-nowrap shrink-0"
                      title="Regenerate last turn"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      <span className="hidden sm:inline">Regenerate</span>
                    </button>
                  )}
                </div>

                {streaming ? (
                  <button
                    type="button"
                    onClick={handleStop}
                    className="btn-glass inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-medium whitespace-nowrap shrink-0"
                  >
                    <Square className="h-3 w-3 fill-current" />
                    <span>Stop</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => void runStream({ promptText: draft })}
                    disabled={!draft.trim() && attachments.length === 0}
                    className="btn-primary-silver inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-semibold disabled:cursor-not-allowed disabled:opacity-35 disabled:shadow-none whitespace-nowrap shrink-0"
                  >
                    <ArrowUp className="h-3.5 w-3.5" />
                    <span>Send</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
