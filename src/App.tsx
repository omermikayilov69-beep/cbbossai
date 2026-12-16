/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import {
  Ban,
  BookOpen,
  Brain,
  Code2,
  Cpu,
  Gamepad2,
  Loader2,
  LogOut,
  Menu,
  MessageSquare,
  Server,
  Shield,
  X,
} from 'lucide-react';
import type {
  AuthUserProfile,
  EngineHealthResult,
  SystemConfigPublic,
} from './shared/types';
import { api, type SystemStatus } from './lib/api';
import {
  auth,
  signInWithGoogle,
  signOutGoogle,
  testFirestoreConnection,
} from './lib/firebase';
import { ChatView } from './components/ChatView';
import { EngineView } from './components/EngineView';
import { KnowledgeView } from './components/KnowledgeView';
import { WorkspaceView } from './components/WorkspaceView';
import { RobloxView } from './components/RobloxView';
import { TrainingView } from './components/TrainingView';
import { LoginView } from './components/LoginView';
import { AdminDashboardView } from './components/AdminDashboardView';
import { SmartMemoryView } from './components/SmartMemoryView';

type NavTab =
  | 'chat'
  | 'memory'
  | 'workspace'
  | 'knowledge'
  | 'roblox'
  | 'training'
  | 'admin'
  | 'engine';

const BASE_NAV_ITEMS: Array<{
  id: NavTab;
  label: string;
  breadcrumb: string;
  icon: typeof MessageSquare;
  requiresAdmin?: boolean;
  requiresSuperAdmin?: boolean;
}> = [
  { id: 'chat', label: 'Chat & Memory', breadcrumb: 'Console / Chat & Memory', icon: MessageSquare },
  { id: 'memory', label: 'Smart Memory', breadcrumb: 'Console / Settings / Smart Memory', icon: Brain },
  { id: 'workspace', label: 'Code Workspace', breadcrumb: 'Console / Code Workspace', icon: Code2 },
  { id: 'knowledge', label: 'Knowledge Base', breadcrumb: 'Console / Knowledge Base', icon: BookOpen },
  { id: 'roblox', label: 'Roblox Specialist', breadcrumb: 'Console / Roblox Specialist', icon: Gamepad2 },
  { id: 'training', label: 'Training Pipeline', breadcrumb: 'Console / Training Pipeline', icon: Cpu },
  {
    id: 'admin',
    label: 'Admin Dashboard',
    breadcrumb: 'Console / Admin Dashboard',
    icon: Shield,
    requiresAdmin: true,
  },
  {
    id: 'engine',
    label: 'Engine & Models',
    breadcrumb: 'Console / Engine & Models',
    icon: Server,
    requiresSuperAdmin: true,
  },
];

export default function App() {
  const [authReady, setAuthReady] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [currentUser, setCurrentUser] = useState<AuthUserProfile | null>(null);

  const [activeTab, setActiveTab] = useState<NavTab>('chat');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [status, setStatus] = useState<SystemStatus | null>(null);
  const [engineConfig, setEngineConfig] = useState<SystemConfigPublic | null>(null);
  const [engineHealth, setEngineHealth] = useState<EngineHealthResult | null>(null);
  const [workspaceRefresh, setWorkspaceRefresh] = useState(0);

  const isAdmin = Boolean(
    currentUser && (currentUser.isSuperAdmin || currentUser.role === 'admin')
  );
  const isSuperAdmin = Boolean(currentUser?.isSuperAdmin);

  const navItems = useMemo(
    () =>
      BASE_NAV_ITEMS.filter((item) => {
        if (item.requiresSuperAdmin && !isSuperAdmin) return false;
        if (item.requiresAdmin && !isAdmin) return false;
        return true;
      }),
    [isAdmin, isSuperAdmin]
  );

  // Enforce allowed tabs if role changes
  useEffect(() => {
    if (!navItems.some((item) => item.id === activeTab)) {
      setActiveTab('chat');
    }
  }, [activeTab, navItems]);

  // Listen to Firebase Auth state & verify identity with backend server
  useEffect(() => {
    void testFirestoreConnection();

    const unsubscribe = onAuthStateChanged(auth, async (firebaseUser) => {
      if (!firebaseUser) {
        setCurrentUser(null);
        setStatus(null);
        setEngineConfig(null);
        setEngineHealth(null);
        setAuthReady(true);
        return;
      }

      try {
        setAuthError(null);
        const idToken = await firebaseUser.getIdToken();
        const { user } = await api.createSession(idToken);
        setCurrentUser(user);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Unable to verify Google account.';
        setAuthError(msg);
        setCurrentUser(null);
        if (/suspended|disabled/i.test(msg)) {
          await signOutGoogle().catch(() => {});
        }
      } finally {
        setAuthReady(true);
      }
    });

    return () => unsubscribe();
  }, []);

  const refreshStatus = useCallback(async () => {
    if (!currentUser || currentUser.banned) return;
    try {
      const data = await api.getStatus();
      setStatus(data);
      setEngineConfig(data.engine);
      if (data.user) {
        setCurrentUser(data.user);
      }
    } catch {
      // Backend still starting or session invalidated
    }
  }, [currentUser]);

  useEffect(() => {
    if (!currentUser || currentUser.banned) return;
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
  }, [currentUser, refreshStatus]);

  // Check active model server health once authenticated & config loads
  useEffect(() => {
    if (!currentUser || currentUser.banned || !engineConfig) return;
    void api
      .checkEngineHealth()
      .then((res) => setEngineHealth(res))
      .catch(() => {});
  }, [
    currentUser,
    engineConfig?.adapter,
    engineConfig?.endpoint,
    engineConfig?.modelName,
    engineConfig?.hasApiKey,
  ]);

  const handleGoogleLogin = async () => {
    setAuthError(null);
    const fbUser = await signInWithGoogle();
    const idToken = await fbUser.getIdToken(true);
    const { user } = await api.createSession(idToken);
    setCurrentUser(user);
  };

  const handleLogout = async () => {
    await api.logout().catch(() => {});
    await signOutGoogle().catch(() => {});
    setCurrentUser(null);
    setStatus(null);
    setEngineConfig(null);
    setEngineHealth(null);
    setActiveTab('chat');
  };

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

  // Loading gate while Firebase Auth initializes
  if (!authReady) {
    return (
      <div className="cbboss-stage text-neutral-100">
        <div className="cbboss-frame">
          <div className="cbboss-core flex flex-col items-center justify-center gap-3 bg-[#050505]">
            <Loader2 className="h-5 w-5 animate-spin text-white" />
            <span className="text-xs text-neutral-400">Initializing CBBOSS AI session...</span>
          </div>
        </div>
      </div>
    );
  }

  // Require Google Sign-In
  if (!currentUser) {
    return <LoginView onGoogleLogin={handleGoogleLogin} externalError={authError} />;
  }

  // Suspended Account Guard
  if (currentUser.banned && !currentUser.isSuperAdmin) {
    return (
      <div className="cbboss-stage text-neutral-100">
        <div className="cbboss-frame">
          <div className="cbboss-core flex flex-col items-center justify-center bg-[#050505] px-4">
            <div className="glass-surface max-w-md rounded-2xl p-7 text-center space-y-4">
              <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-xl border border-white/20 bg-white/[0.06]">
                <Ban className="h-5 w-5 text-white" />
              </div>
              <div className="space-y-1.5">
                <h1 className="text-lg font-semibold text-white">Account Suspended</h1>
                <p className="text-xs leading-relaxed text-neutral-400">
                  Access for <span className="font-mono text-neutral-200">{currentUser.email}</span>{' '}
                  has been suspended by an administrator.
                </p>
              </div>
              <button
                type="button"
                onClick={() => void handleLogout()}
                className="btn-primary-silver inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-semibold"
              >
                <LogOut className="h-3.5 w-3.5" />
                <span>Sign out</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const currentNav = navItems.find((n) => n.id === activeTab) ?? navItems[0];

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

  const roleLabel = currentUser.isSuperAdmin
    ? 'Super Admin'
    : currentUser.role === 'admin'
      ? 'Administrator'
      : 'Member';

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
              {navItems.map((item) => {
                const Icon = item.icon;
                const active = activeTab === item.id;
                const count =
                  item.id === 'chat'
                    ? status?.counts.conversations
                    : item.id === 'memory'
                      ? status?.counts.memories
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

            {/* Authenticated Google User Account Panel */}
            <div className="border-t border-white/[0.08] p-3.5 space-y-3">
              <div className="flex items-center gap-2.5 min-w-0">
                {currentUser.photoURL ? (
                  <img
                    src={currentUser.photoURL}
                    alt={currentUser.displayName}
                    referrerPolicy="no-referrer"
                    className="h-8 w-8 shrink-0 rounded-full border border-white/20 object-cover"
                  />
                ) : (
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-white/20 bg-white/[0.06] font-mono text-xs font-semibold text-white">
                    {(currentUser.displayName || currentUser.email).slice(0, 1).toUpperCase()}
                  </span>
                )}
                <div className="min-w-0 flex-1">
                  <div className="truncate text-xs font-medium text-white">
                    {currentUser.displayName}
                  </div>
                  <div className="truncate font-mono text-[10px] text-neutral-400">
                    {roleLabel} · {currentUser.email}
                  </div>
                </div>
              </div>

              <button
                type="button"
                onClick={() => void handleLogout()}
                className="btn-glass flex w-full items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium whitespace-nowrap"
              >
                <LogOut className="h-3.5 w-3.5" />
                <span>Sign out</span>
              </button>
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

              {isSuperAdmin ? (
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
              ) : (
                <div className="inline-flex items-center gap-2 rounded-lg border border-white/10 bg-white/[0.03] px-3 py-1.5 text-xs font-medium text-neutral-300 whitespace-nowrap shrink-0">
                  <span className={engineHealth?.connected ? 'text-white' : 'text-neutral-500'}>
                    {engineHealth?.connected ? '●' : '○'}
                  </span>
                  <span className="max-w-[280px] truncate">{engineLabel}</span>
                </div>
              )}
            </header>

            {/* Active View */}
            <main className="min-h-0 flex-1 overflow-hidden">
              {activeTab === 'chat' && (
                <ChatView
                  engineConfig={engineConfig}
                  engineHealth={engineHealth}
                  canManageEngine={isSuperAdmin}
                  memoryEnabled={status?.memoryEnabled ?? true}
                  onOpenSmartMemory={() => setActiveTab('memory')}
                  onOpenEngineSetup={() => {
                    if (isSuperAdmin) setActiveTab('engine');
                  }}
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
              {activeTab === 'memory' && (
                <SmartMemoryView onDataChanged={() => void refreshStatus()} />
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
              {activeTab === 'admin' && isAdmin && (
                <AdminDashboardView
                  currentUser={currentUser}
                  onSystemConfigUpdated={(cfg) => {
                    setEngineConfig(cfg);
                    void refreshStatus();
                  }}
                  onHealthUpdated={(res) => {
                    setEngineHealth(res);
                    void refreshStatus();
                  }}
                />
              )}
              {activeTab === 'engine' && isSuperAdmin && (
                <EngineView
                  config={engineConfig}
                  health={engineHealth}
                  onConfigUpdated={(cfg) => {
                    setEngineConfig({
                      ...cfg,
                      rateLimitPerMinute: engineConfig?.rateLimitPerMinute ?? 20,
                      allowRegistrations: engineConfig?.allowRegistrations ?? true,
                      maintenanceMode: engineConfig?.maintenanceMode ?? false,
                    });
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
