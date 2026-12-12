/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useState } from 'react';
import {
  BookOpen,
  Code2,
  Cpu,
  Gamepad2,
  Menu,
  MessageSquare,
  Server,
  X,
} from 'lucide-react';
import type { EngineConfigPublic, EngineHealthResult } from './shared/types';
import { api, type SystemStatus } from './lib/api';
import { ChatView } from './components/ChatView';
import { EngineView } from './components/EngineView';
import { KnowledgeView } from './components/KnowledgeView';
import { WorkspaceView } from './components/WorkspaceView';
import { RobloxView } from './components/RobloxView';
import { TrainingView } from './components/TrainingView';

type NavTab = 'chat' | 'workspace' | 'knowledge' | 'roblox' | 'training' | 'engine';

const NAV_ITEMS: Array<{
  id: NavTab;
  label: string;
  breadcrumb: string;
  icon: typeof MessageSquare;
}> = [
  { id: 'chat', label: 'Chat & Memory', breadcrumb: 'Console / Chat & Memory', icon: MessageSquare },
  { id: 'workspace', label: 'Code Workspace', breadcrumb: 'Console / Code Workspace', icon: Code2 },
  { id: 'knowledge', label: 'Knowledge Base', breadcrumb: 'Console / Knowledge Base', icon: BookOpen },
  { id: 'roblox', label: 'Roblox Specialist', breadcrumb: 'Console / Roblox Specialist', icon: Gamepad2 },
  { id: 'training', label: 'Training Pipeline', breadcrumb: 'Console / Training Pipeline', icon: Cpu },
  { id: 'engine', label: 'Engine & Models', breadcrumb: 'Console / Engine & Models', icon: Server },
];

export default function App() {
  const [activeTab, setActiveTab] = useState<NavTab>('chat');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [status, setStatus] = useState<SystemStatus | null>(null);
  const [engineConfig, setEngineConfig] = useState<EngineConfigPublic | null>(null);
  const [engineHealth, setEngineHealth] = useState<EngineHealthResult | null>(null);
  const [workspaceRefresh, setWorkspaceRefresh] = useState(0);

  const refreshStatus = useCallback(async () => {
    try {
      const data = await api.getStatus();
      setStatus(data);
      setEngineConfig(data.engine);
    } catch {
      // Backend still starting or unreachable
    }
  }, []);

  useEffect(() => {
    void refreshStatus();
    const onFocus = () => {
      void refreshStatus();
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void refreshStatus();
      }
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [refreshStatus]);

  // Run an initial honest health check once engine config loads or secret availability changes
  useEffect(() => {
    if (!engineConfig) return;
    void api
      .checkEngineHealth()
      .then((res) => setEngineHealth(res))
      .catch(() => {});
  }, [engineConfig?.adapter, engineConfig?.endpoint, engineConfig?.modelName, engineConfig?.hasApiKey]);

  const handleSendCodeToWorkspace = async (code: string, language: string) => {
    const extMap: Record<string, string> = {
      luau: 'luau',
      lua: 'lua',
      python: 'py',
      py: 'py',
      javascript: 'js',
      js: 'js',
      typescript: 'ts',
      ts: 'ts',
      json: 'json',
      yaml: 'yaml',
      yml: 'yaml',
    };
    const ext = extMap[language.toLowerCase()] ?? 'txt';
    const stamp = new Date().toTimeString().slice(0, 8).replace(/:/g, '');
    await api.createWorkspaceFile({
      path: `snippets/snippet_${stamp}.${ext}`,
      content: code,
    });
    setWorkspaceRefresh((n) => n + 1);
    setActiveTab('workspace');
    void refreshStatus();
  };

  const currentNav = NAV_ITEMS.find((n) => n.id === activeTab) ?? NAV_ITEMS[0];

  const providerLabel =
    engineConfig?.adapter === 'openrouter_free'
      ? 'OpenRouter (:free)'
      : engineConfig?.adapter === 'groq_free'
        ? 'Groq Free'
        : engineConfig?.adapter === 'huggingface'
          ? 'Hugging Face'
          : engineConfig?.adapter || '';

  const effectiveHasApiKey =
    engineHealth && engineHealth.adapter === engineConfig?.adapter
      ? engineHealth.hasApiKey
      : Boolean(engineConfig?.hasApiKey);

  const engineLabel = engineHealth?.connected
    ? `Connected · ${providerLabel} · ${engineConfig?.modelName || ''}`
    : engineConfig?.adapter && engineConfig.adapter !== 'unconfigured'
      ? engineConfig.requiresApiKey && !effectiveHasApiKey
        ? `Needs ${engineConfig.envVarName || 'Token'} · ${providerLabel} · ${engineConfig.modelName || ''}`
        : engineHealth?.endpointReachable && effectiveHasApiKey
          ? `Provider Limit · ${providerLabel} · ${engineConfig.modelName || ''}`
          : `Disconnected · ${providerLabel} · ${engineConfig.modelName || ''}`
      : 'Offline Mode';

  return (
    <div className="cbboss-stage text-neutral-100">
      <div className="cbboss-frame">
        <div className="cbboss-core flex min-w-0 flex-1 overflow-hidden text-neutral-100">
          {/* Mobile Sidebar Backdrop */}
          {mobileNavOpen && (
            <div
              className="absolute inset-0 z-40 bg-black/70 backdrop-blur-sm md:hidden"
              onClick={() => setMobileNavOpen(false)}
            />
          )}

          {/* Primary Sidebar Navigation */}
          <aside
            className={`${
              mobileNavOpen ? 'translate-x-0' : '-translate-x-full'
            } absolute inset-y-0 left-0 z-50 flex w-60 shrink-0 flex-col border-r border-white/[0.08] bg-[#080808] transition-transform duration-200 md:static md:translate-x-0`}
          >
        <div className="flex h-14 items-center justify-between border-b border-white/[0.08] px-5">
          <button
            type="button"
            onClick={() => {
              setActiveTab('chat');
              setMobileNavOpen(false);
            }}
            className="flex items-center gap-2.5 text-left whitespace-nowrap shrink-0 transition-opacity hover:opacity-90"
          >
            <span className="flex h-7 w-7 items-center justify-center rounded-md border border-white/25 bg-white/[0.06]">
              <svg
                viewBox="0 0 24 24"
                fill="none"
                className="h-3.5 w-3.5 text-white"
                aria-hidden="true"
              >
                <path
                  d="M12 2.75L20.25 7.5V16.5L12 21.25L3.75 16.5V7.5L12 2.75Z"
                  stroke="currentColor"
                  strokeWidth="1.6"
                />
                <circle cx="12" cy="12" r="2" fill="currentColor" />
              </svg>
            </span>
            <span className="cbboss-wordmark font-display text-sm font-bold tracking-tight">
              CBBOSS AI
            </span>
          </button>
          <button
            type="button"
            onClick={() => setMobileNavOpen(false)}
            className="rounded-md p-1 text-neutral-400 transition-colors hover:bg-white/10 hover:text-white md:hidden"
            aria-label="Close navigation"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <nav className="flex-1 space-y-0.5 overflow-y-auto px-3 py-4">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            const count =
              item.id === 'chat'
                ? status?.counts.conversations
                : item.id === 'workspace'
                  ? status?.counts.workspaceFiles
                  : item.id === 'knowledge'
                    ? status?.counts.knowledgeDocs
                    : item.id === 'training'
                      ? status?.counts.trainingSamples
                      : undefined;

            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setActiveTab(item.id);
                  setMobileNavOpen(false);
                }}
                className={`flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  active
                    ? 'btn-primary-silver font-semibold'
                    : 'text-neutral-400 hover:bg-white/[0.05] hover:text-white'
                }`}
              >
                <span className="flex items-center gap-2.5">
                  <Icon className="h-4 w-4 shrink-0" />
                  <span>{item.label}</span>
                </span>
                {typeof count === 'number' && (
                  <span
                    className={`font-mono text-[11px] tabular-nums ${
                      active ? 'text-black/70' : 'text-neutral-500'
                    }`}
                  >
                    {count}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="border-t border-white/[0.08] px-4 py-3.5 text-[11px] text-neutral-500 space-y-1">
          <div className="font-medium text-neutral-300">Independent Architecture</div>
          <div>Open-source models · No paid APIs</div>
        </div>
      </aside>

      {/* Main Content Shell */}
      <div className="flex min-w-0 flex-1 flex-col bg-[#050505]">
        {/* Clean Single-Row Top Bar */}
        <header className="flex h-14 shrink-0 items-center justify-between gap-8 border-b border-white/[0.08] bg-[#070707] px-4 sm:px-6">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              className="rounded-md p-1.5 text-neutral-300 transition-colors hover:bg-white/10 hover:text-white md:hidden"
              aria-label="Open navigation"
            >
              <Menu className="h-5 w-5" />
            </button>
            <span className="truncate text-xs font-medium text-neutral-400 whitespace-nowrap">
              {currentNav.breadcrumb}
            </span>
          </div>

          <button
            type="button"
            onClick={() => setActiveTab('engine')}
            className="btn-glass inline-flex items-center gap-2 rounded-lg px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0"
          >
            <span className={engineHealth?.connected ? 'text-white' : 'text-neutral-500'}>
              {engineHealth?.connected ? '●' : '○'}
            </span>
            <span className="max-w-[280px] truncate">{engineLabel}</span>
          </button>
        </header>

        {/* Active View */}
        <main className="min-h-0 flex-1 overflow-hidden">
          {activeTab === 'chat' && (
            <ChatView
              engineConfig={engineConfig}
              engineHealth={engineHealth}
              onOpenEngineSetup={() => setActiveTab('engine')}
              onSendCodeToWorkspace={(code, lang) => void handleSendCodeToWorkspace(code, lang)}
              onDataChanged={() => void refreshStatus()}
              onRefreshHealth={() =>
                void api
                  .checkEngineHealth({ force: true })
                  .then((res) => setEngineHealth(res))
                  .catch(() => {})
              }
            />
          )}
          {activeTab === 'workspace' && (
            <WorkspaceView
              onDataChanged={() => void refreshStatus()}
              refreshSignal={workspaceRefresh}
            />
          )}
          {activeTab === 'knowledge' && (
            <KnowledgeView onDataChanged={() => void refreshStatus()} />
          )}
          {activeTab === 'roblox' && (
            <RobloxView
              onImportedToWorkspace={() => {
                setWorkspaceRefresh((n) => n + 1);
                void refreshStatus();
              }}
            />
          )}
          {activeTab === 'training' && (
            <TrainingView onDataChanged={() => void refreshStatus()} />
          )}
          {activeTab === 'engine' && (
            <EngineView
              config={engineConfig}
              health={engineHealth}
              onConfigUpdated={(cfg) => {
                setEngineConfig(cfg);
                void refreshStatus();
              }}
              onHealthUpdated={(res) => {
                setEngineHealth(res);
                void refreshStatus();
              }}
            />
          )}
            </main>
          </div>
        </div>
      </div>
    </div>
  );
}
