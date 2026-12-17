import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Ban,
  CheckCircle2,
  Cpu,
  RefreshCw,
  Save,
  Search,
  Server,
  Shield,
  ShieldAlert,
  UserCheck,
  Users,
} from 'lucide-react';
import type {
  AdapterKind,
  AdminOverviewResponse,
  AuthUserProfile,
  EngineHealthResult,
  SystemConfigPublic,
} from '../shared/types';
import { api, type AdapterMetadata } from '../lib/api';

interface AdminDashboardViewProps {
  currentUser: AuthUserProfile;
  onSystemConfigUpdated?: (cfg: SystemConfigPublic) => void;
  onHealthUpdated?: (health: EngineHealthResult) => void;
}

type AdminSection = 'users' | 'config' | 'usage';

export function AdminDashboardView({
  currentUser,
  onSystemConfigUpdated,
  onHealthUpdated,
}: AdminDashboardViewProps) {
  const [section, setSection] = useState<AdminSection>('users');
  const [overview, setOverview] = useState<AdminOverviewResponse | null>(null);
  const [adapters, setAdapters] = useState<AdapterMetadata[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [testingEngine, setTestingEngine] = useState(false);
  const [savingConfig, setSavingConfig] = useState(false);
  const [busyUserUid, setBusyUserUid] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [roleFilter, setRoleFilter] = useState<'all' | 'active' | 'banned' | 'admins'>('all');
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  // Super Admin Model & Security Config Form State
  const [adapter, setAdapter] = useState<AdapterKind>('openrouter_free');
  const [endpoint, setEndpoint] = useState('');
  const [modelName, setModelName] = useState('');
  const [groqFallbackEnabled, setGroqFallbackEnabled] = useState(true);
  const [groqModelName, setGroqModelName] = useState('');
  const [systemPrompt, setSystemPrompt] = useState('');
  const [maxContextTokens, setMaxContextTokens] = useState(8192);
  const [ragEnabledByDefault, setRagEnabledByDefault] = useState(true);
  const [ragTopK, setRagTopK] = useState(4);
  const [timeoutMs, setTimeoutMs] = useState(60000);
  const [autoVerifyCode, setAutoVerifyCode] = useState(true);
  const [autoRepairPass, setAutoRepairPass] = useState(true);
  const [rateLimitPerMinute, setRateLimitPerMinute] = useState(20);
  const [allowRegistrations, setAllowRegistrations] = useState(true);
  const [maintenanceMode, setMaintenanceMode] = useState(false);

  const onHealthUpdatedRef = useRef(onHealthUpdated);
  onHealthUpdatedRef.current = onHealthUpdated;

  const hydrateConfigForm = useCallback((cfg: SystemConfigPublic) => {
    setAdapter(cfg.adapter);
    setEndpoint(cfg.endpoint);
    setModelName(cfg.modelName);
    setGroqFallbackEnabled(cfg.groqFallbackEnabled ?? true);
    setGroqModelName(cfg.groqModelName ?? '');
    setSystemPrompt(cfg.systemPrompt);
    setMaxContextTokens(cfg.maxContextTokens);
    setRagEnabledByDefault(cfg.ragEnabledByDefault);
    setRagTopK(cfg.ragTopK);
    setTimeoutMs(cfg.timeoutMs);
    setAutoVerifyCode(cfg.autoVerifyCode);
    setAutoRepairPass(cfg.autoRepairPass);
    setRateLimitPerMinute(cfg.rateLimitPerMinute);
    setAllowRegistrations(cfg.allowRegistrations);
    setMaintenanceMode(cfg.maintenanceMode);
  }, []);

  const loadOverview = useCallback(
    async (silent = false) => {
      if (silent) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      try {
        const [data, adapterData] = await Promise.all([
          api.getAdminOverview(),
          api.getAdapters().catch(() => ({ adapters: [] as AdapterMetadata[] })),
        ]);
        setOverview(data);
        setAdapters(adapterData.adapters);
        hydrateConfigForm(data.systemConfig);
        onHealthUpdatedRef.current?.(data.engineHealth);
      } catch (err) {
        setFeedback({
          kind: 'err',
          text: err instanceof Error ? err.message : 'Failed to load Admin Dashboard.',
        });
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [hydrateConfigForm]
  );

  useEffect(() => {
    void loadOverview(false);
  }, [loadOverview]);

  const filteredUsers = useMemo(() => {
    const users = overview?.users ?? [];
    const q = searchQuery.trim().toLowerCase();
    return users.filter((u) => {
      if (roleFilter === 'active' && u.banned) return false;
      if (roleFilter === 'banned' && !u.banned) return false;
      if (roleFilter === 'admins' && u.role !== 'admin' && u.role !== 'super_admin') return false;
      if (!q) return true;
      return (
        u.email.toLowerCase().includes(q) ||
        u.displayName.toLowerCase().includes(q) ||
        u.uid.toLowerCase().includes(q)
      );
    });
  }, [overview?.users, roleFilter, searchQuery]);

  const activeAdapterMeta = adapters.find((a) => a.kind === adapter);

  const handleToggleBan = async (target: AuthUserProfile) => {
    setBusyUserUid(target.uid);
    setFeedback(null);
    try {
      const { user: updated } = await api.setUserBan(target.uid, !target.banned);
      setOverview((prev) => {
        if (!prev) return prev;
        const users = prev.users.map((u) => (u.uid === updated.uid ? updated : u));
        return {
          ...prev,
          users,
          stats: {
            ...prev.stats,
            bannedUsers: users.filter((u) => u.banned).length,
          },
        };
      });
      setFeedback({
        kind: 'ok',
        text: `${updated.email} has been ${updated.banned ? 'suspended' : 'restored'}.`,
      });
    } catch (err) {
      setFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Could not update user status.',
      });
    } finally {
      setBusyUserUid(null);
    }
  };

  const handleChangeRole = async (target: AuthUserProfile, nextRole: 'admin' | 'user') => {
    if (target.role === nextRole) return;
    setBusyUserUid(target.uid);
    setFeedback(null);
    try {
      const { user: updated } = await api.setUserRole(target.uid, nextRole);
      setOverview((prev) =>
        prev
          ? { ...prev, users: prev.users.map((u) => (u.uid === updated.uid ? updated : u)) }
          : prev
      );
      setFeedback({
        kind: 'ok',
        text: `${updated.email} role updated to ${updated.role}.`,
      });
    } catch (err) {
      setFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Failed to update user role.',
      });
    } finally {
      setBusyUserUid(null);
    }
  };

  const handleTestEngine = async () => {
    setTestingEngine(true);
    setFeedback(null);
    try {
      const health = await api.testAdminEngine(
        currentUser.isSuperAdmin ? { adapter, endpoint, modelName } : undefined
      );
      setOverview((prev) => (prev ? { ...prev, engineHealth: health } : prev));
      onHealthUpdated?.(health);
      setFeedback({
        kind: health.connected ? 'ok' : 'err',
        text: health.message,
      });
    } catch (err) {
      setFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Engine probe failed.',
      });
    } finally {
      setTestingEngine(false);
    }
  };

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentUser.isSuperAdmin) return;
    setSavingConfig(true);
    setFeedback(null);
    try {
      const { systemConfig } = await api.saveAdminConfig({
        adapter,
        endpoint,
        modelName,
        groqFallbackEnabled,
        groqModelName: groqModelName.trim(),
        systemPrompt,
        maxContextTokens: Number(maxContextTokens) || 8192,
        ragEnabledByDefault,
        ragTopK: Number(ragTopK) || 4,
        timeoutMs: Number(timeoutMs) || 60000,
        autoVerifyCode,
        autoRepairPass,
        rateLimitPerMinute: Number(rateLimitPerMinute) || 20,
        allowRegistrations,
        maintenanceMode,
      });
      onSystemConfigUpdated?.(systemConfig);
      const health = await api.testAdminEngine({
        adapter: systemConfig.adapter,
        endpoint: systemConfig.endpoint,
        modelName: systemConfig.modelName,
      });
      onHealthUpdated?.(health);
      setOverview((prev) =>
        prev ? { ...prev, systemConfig, engineHealth: health } : prev
      );
      setFeedback({
        kind: 'ok',
        text: 'Model configuration and security settings saved to Firestore.',
      });
    } catch (err) {
      setFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Failed to save configuration.',
      });
    } finally {
      setSavingConfig(false);
    }
  };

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
  };

  if (loading && !overview) {
    return (
      <div className="flex h-full items-center justify-center text-xs text-neutral-400">
        Loading Admin Dashboard...
      </div>
    );
  }

  const stats = overview?.stats;
  const health = overview?.engineHealth;

  return (
    <div className="h-full overflow-y-auto px-4 py-6 sm:px-8">
      <div className="mx-auto max-w-6xl space-y-6">
        {/* Header */}
        <div className="flex flex-wrap items-end justify-between gap-4 border-b border-white/[0.08] pb-5">
          <div>
            <p className="text-xs text-neutral-400">
              {currentUser.isSuperAdmin
                ? `Exclusive Super Admin · ${currentUser.email}`
                : `Administrator Console · ${currentUser.email}`}
            </p>
            <h1 className="mt-1 text-2xl font-semibold tracking-tight text-white">
              Admin &amp; Security Dashboard
            </h1>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleTestEngine()}
              disabled={testingEngine}
              className="btn-glass inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-medium whitespace-nowrap disabled:opacity-50"
            >
              <Server className={`h-3.5 w-3.5 ${testingEngine ? 'animate-pulse' : ''}`} />
              <span>{testingEngine ? 'Testing AI...' : 'Test AI Server'}</span>
            </button>
            <button
              type="button"
              onClick={() => void loadOverview(true)}
              disabled={refreshing}
              className="btn-primary-silver inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold whitespace-nowrap disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
          </div>
        </div>

        {/* Feedback Banner */}
        {feedback && (
          <div className="flex items-start justify-between gap-3 rounded-xl border border-white/15 bg-white/[0.04] px-4 py-3 text-xs text-neutral-100">
            <div className="flex items-start gap-2.5">
              {feedback.kind === 'ok' ? (
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-white" />
              ) : (
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-white" />
              )}
              <span>{feedback.text}</span>
            </div>
            <button
              type="button"
              onClick={() => setFeedback(null)}
              className="text-neutral-400 hover:text-white"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* 4 KPI Strip */}
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="glass-subtle rounded-xl p-4">
            <div className="flex items-center justify-between text-xs text-neutral-400">
              <span>Total Users</span>
              <Users className="h-4 w-4 text-neutral-400" />
            </div>
            <div className="mt-2 font-display text-2xl font-bold text-white tabular-nums">
              {stats?.totalUsers ?? 0}
            </div>
            <div className="mt-1 text-[11px] text-neutral-500 tabular-nums">
              {stats?.bannedUsers ?? 0} suspended
            </div>
          </div>

          <div className="glass-subtle rounded-xl p-4">
            <div className="flex items-center justify-between text-xs text-neutral-400">
              <span>Active Users (24h)</span>
              <UserCheck className="h-4 w-4 text-neutral-400" />
            </div>
            <div className="mt-2 font-display text-2xl font-bold text-white tabular-nums">
              {stats?.activeUsers ?? 0}
            </div>
            <div className="mt-1 text-[11px] text-neutral-500">
              Signed in within last 24 hours
            </div>
          </div>

          <div className="glass-subtle rounded-xl p-4">
            <div className="flex items-center justify-between text-xs text-neutral-400">
              <span>Total AI Requests</span>
              <Activity className="h-4 w-4 text-neutral-400" />
            </div>
            <div className="mt-2 font-display text-2xl font-bold text-white tabular-nums">
              {stats?.totalAiRequests ?? 0}
            </div>
            <div className="mt-1 text-[11px] text-neutral-500 tabular-nums">
              {stats?.requestsLast24h ?? 0} in last 24h
            </div>
          </div>

          <div className="glass-subtle rounded-xl p-4">
            <div className="flex items-center justify-between text-xs text-neutral-400">
              <span>AI Server Status</span>
              <Cpu className="h-4 w-4 text-neutral-400" />
            </div>
            <div className="mt-2 flex items-center gap-2 font-display text-xl font-bold text-white">
              <span>{health?.connected ? '●' : '○'}</span>
              <span>{health?.connected ? 'Online' : 'Attention'}</span>
            </div>
            <div className="mt-1 truncate font-mono text-[11px] text-neutral-500 tabular-nums">
              {health?.modelName || 'unconfigured'}
              {typeof health?.latencyMs === 'number' ? ` · ${health.latencyMs}ms` : ''}
            </div>
          </div>
        </div>

        {/* Sub-navigation */}
        <div className="flex flex-wrap items-center gap-2 border-b border-white/[0.08] pb-3">
          {(
            [
              { id: 'users', label: 'User Management', icon: Users },
              { id: 'config', label: 'Model & Security Settings', icon: Shield },
              { id: 'usage', label: 'AI Usage Logs', icon: Activity },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            const active = section === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setSection(item.id)}
                className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-medium whitespace-nowrap transition-colors ${
                  active
                    ? 'btn-primary-silver font-semibold'
                    : 'btn-glass text-neutral-300'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>

        {/* Section 1: User Management */}
        {section === 'users' && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="relative w-full max-w-xs">
                <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-neutral-500" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search by email or name..."
                  className="w-full rounded-lg border border-white/10 bg-black/50 py-2 pl-9 pr-3 text-xs text-white placeholder:text-neutral-500 focus:border-white/30 focus:outline-none"
                />
              </div>

              <div className="flex items-center gap-1 rounded-lg border border-white/10 bg-black/40 p-1">
                {(['all', 'active', 'banned', 'admins'] as const).map((f) => (
                  <button
                    key={f}
                    type="button"
                    onClick={() => setRoleFilter(f)}
                    className={`rounded-md px-3 py-1 text-xs capitalize transition-colors whitespace-nowrap ${
                      roleFilter === f
                        ? 'bg-white text-black font-semibold'
                        : 'text-neutral-400 hover:text-white'
                    }`}
                  >
                    {f}
                  </button>
                ))}
              </div>
            </div>

            <div className="overflow-x-auto rounded-xl border border-white/[0.08] bg-white/[0.015]">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-white/[0.08] text-neutral-400">
                    <th className="px-4 py-3 font-medium">User</th>
                    <th className="px-4 py-3 font-medium">Role</th>
                    <th className="px-4 py-3 font-medium">AI Requests</th>
                    <th className="px-4 py-3 font-medium">Last Active</th>
                    <th className="px-4 py-3 font-medium">Status</th>
                    <th className="px-4 py-3 font-medium text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.06]">
                  {filteredUsers.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-4 py-8 text-center text-neutral-500">
                        No users match the current filter.
                      </td>
                    </tr>
                  ) : (
                    filteredUsers.map((u) => {
                      const isSelf = u.uid === currentUser.uid;
                      const isTargetSuper = u.role === 'super_admin' || u.isSuperAdmin;
                      const canManageBan =
                        !isSelf &&
                        !isTargetSuper &&
                        (currentUser.isSuperAdmin || u.role === 'user');
                      const canManageRole = currentUser.isSuperAdmin && !isSelf && !isTargetSuper;
                      const busy = busyUserUid === u.uid;

                      return (
                        <tr key={u.uid} className="hover:bg-white/[0.02]">
                          <td className="px-4 py-3">
                            <div className="flex items-center gap-3 min-w-0">
                              {u.photoURL ? (
                                <img
                                  src={u.photoURL}
                                  alt={u.displayName}
                                  referrerPolicy="no-referrer"
                                  className="h-8 w-8 shrink-0 rounded-full border border-white/15 object-cover"
                                />
                              ) : (
                                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-white/15 bg-white/[0.06] font-mono text-xs font-semibold text-white">
                                  {(u.displayName || u.email).slice(0, 1).toUpperCase()}
                                </span>
                              )}
                              <div className="min-w-0">
                                <div className="truncate font-medium text-white">
                                  {u.displayName || 'Unnamed User'}
                                  {isSelf ? ' (You)' : ''}
                                </div>
                                <div className="truncate font-mono text-[11px] text-neutral-400">
                                  {u.email}
                                </div>
                              </div>
                            </div>
                          </td>

                          <td className="px-4 py-3">
                            {isTargetSuper ? (
                              <span className="font-mono text-[11px] font-semibold text-white">
                                super_admin
                              </span>
                            ) : canManageRole ? (
                              <select
                                value={u.role}
                                disabled={busy}
                                onChange={(e) =>
                                  void handleChangeRole(u, e.target.value as 'admin' | 'user')
                                }
                                aria-label={`Role for ${u.email}`}
                                className="rounded-md border border-white/15 bg-black/70 px-2.5 py-1 font-mono text-[11px] text-white focus:border-white/40 focus:outline-none"
                              >
                                <option value="user">user</option>
                                <option value="admin">admin</option>
                              </select>
                            ) : (
                              <span className="font-mono text-[11px] text-neutral-300">
                                {u.role}
                              </span>
                            )}
                          </td>

                          <td className="px-4 py-3 font-mono text-neutral-200 tabular-nums">
                            {u.requestCount}
                          </td>

                          <td className="px-4 py-3 text-neutral-400 tabular-nums">
                            {u.lastActiveAt
                              ? new Date(u.lastActiveAt).toLocaleString([], {
                                  dateStyle: 'short',
                                  timeStyle: 'short',
                                })
                              : '—'}
                          </td>

                          <td className="px-4 py-3">
                            <span
                              className={`font-mono text-[11px] ${
                                u.banned ? 'text-neutral-400 line-through' : 'text-white'
                              }`}
                            >
                              {u.banned ? 'Suspended' : 'Active'}
                            </span>
                          </td>

                          <td className="px-4 py-3 text-right">
                            {canManageBan ? (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void handleToggleBan(u)}
                                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium whitespace-nowrap ${
                                  u.banned ? 'btn-primary-silver' : 'btn-glass'
                                } disabled:opacity-40`}
                              >
                                <Ban className="h-3.5 w-3.5" />
                                <span>{u.banned ? 'Unban' : 'Ban'}</span>
                              </button>
                            ) : (
                              <span className="font-mono text-[11px] text-neutral-600">
                                {isTargetSuper ? 'Protected' : '—'}
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* Section 2: Model & Security Settings */}
        {section === 'config' && (
          <form onSubmit={(e) => void handleSaveConfig(e)} className="space-y-6">
            {!currentUser.isSuperAdmin && (
              <div className="flex items-start gap-2.5 rounded-xl border border-white/15 bg-white/[0.04] p-4 text-xs text-neutral-300">
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-white" />
                <span>
                  Read-only configuration view. Only the exclusive Super Admin can modify active AI
                  models, system prompts, or global security policies.
                </span>
              </div>
            )}

            <div className="grid gap-6 lg:grid-cols-2">
              {/* Model Configuration */}
              <div className="glass-surface rounded-xl p-5 space-y-4">
                <div className="border-b border-white/[0.08] pb-3">
                  <h2 className="text-sm font-semibold text-white">Active AI Model Configuration</h2>
                  <p className="mt-0.5 text-xs text-neutral-400">
                    Controls the shared server-side OpenRouter / inference engine for all users.
                  </p>
                </div>

                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-neutral-300">Provider Adapter</label>
                  <select
                    value={adapter}
                    disabled={!currentUser.isSuperAdmin}
                    onChange={(e) => handleSelectAdapter(e.target.value as AdapterKind)}
                    className="w-full rounded-lg border border-white/15 bg-black/70 px-3 py-2 text-xs text-white focus:border-white/40 focus:outline-none disabled:opacity-60"
                  >
                    {adapters.length > 0 ? (
                      adapters.map((a) => (
                        <option key={a.kind} value={a.kind}>
                          {a.label} ({a.hosting})
                        </option>
                      ))
                    ) : (
                      <option value={adapter}>{adapter}</option>
                    )}
                  </select>
                </div>

                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-neutral-300">Active Model ID</label>
                  <input
                    type="text"
                    value={modelName}
                    disabled={!currentUser.isSuperAdmin}
                    onChange={(e) => setModelName(e.target.value)}
                    placeholder="nvidia/nemotron-3.5-lightning:free"
                    className="w-full rounded-lg border border-white/15 bg-black/70 px-3 py-2 font-mono text-xs text-white focus:border-white/40 focus:outline-none disabled:opacity-60"
                  />
                  {activeAdapterMeta && activeAdapterMeta.recommendedModels.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {activeAdapterMeta.recommendedModels.slice(0, 4).map((m) => (
                        <button
                          key={m}
                          type="button"
                          disabled={!currentUser.isSuperAdmin}
                          onClick={() => setModelName(m)}
                          className={`rounded border px-2 py-1 font-mono text-[11px] transition-colors ${
                            modelName === m
                              ? 'border-white bg-white text-black font-semibold'
                              : 'border-white/15 text-neutral-400 hover:text-white'
                          } disabled:opacity-50`}
                        >
                          {m}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-neutral-300">Endpoint URL</label>
                  <input
                    type="url"
                    value={endpoint}
                    disabled={!currentUser.isSuperAdmin}
                    onChange={(e) => setEndpoint(e.target.value)}
                    className="w-full rounded-lg border border-white/15 bg-black/70 px-3 py-2 font-mono text-xs text-white focus:border-white/40 focus:outline-none disabled:opacity-60"
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <label className="block text-xs font-medium text-neutral-300">Max Context Tokens</label>
                    <input
                      type="number"
                      min={512}
                      max={262144}
                      value={maxContextTokens}
                      disabled={!currentUser.isSuperAdmin}
                      onChange={(e) => setMaxContextTokens(Number(e.target.value))}
                      className="w-full rounded-lg border border-white/15 bg-black/70 px-3 py-2 font-mono text-xs text-white tabular-nums focus:border-white/40 focus:outline-none disabled:opacity-60"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label className="block text-xs font-medium text-neutral-300">Timeout (ms)</label>
                    <input
                      type="number"
                      min={2000}
                      max={300000}
                      value={timeoutMs}
                      disabled={!currentUser.isSuperAdmin}
                      onChange={(e) => setTimeoutMs(Number(e.target.value))}
                      className="w-full rounded-lg border border-white/15 bg-black/70 px-3 py-2 font-mono text-xs text-white tabular-nums focus:border-white/40 focus:outline-none disabled:opacity-60"
                    />
                  </div>
                </div>

                <div className="space-y-2 rounded-lg border border-white/10 bg-black/40 p-3">
                  <label className="flex items-center justify-between gap-3 cursor-pointer">
                    <div>
                      <div className="text-xs font-medium text-white">Groq Free Tier Fallback</div>
                      <div className="text-[11px] text-neutral-400">
                        Auto-retry with Groq on OpenRouter HTTP 429, 502, 503, or 504.
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={groqFallbackEnabled}
                      disabled={!currentUser.isSuperAdmin}
                      onChange={(e) => setGroqFallbackEnabled(e.target.checked)}
                      className="h-4 w-4 accent-white"
                    />
                  </label>
                  <div className="space-y-1">
                    <label className="block text-[11px] text-neutral-400">
                      Groq Fallback Model (empty = Auto verified from /models)
                    </label>
                    <input
                      type="text"
                      value={groqModelName}
                      disabled={!currentUser.isSuperAdmin || !groqFallbackEnabled}
                      onChange={(e) => setGroqModelName(e.target.value)}
                      placeholder="Auto (verified from Groq /models)"
                      className="w-full rounded-lg border border-white/15 bg-black/70 px-3 py-1.5 font-mono text-xs text-white placeholder:text-neutral-500 focus:border-white/40 focus:outline-none disabled:opacity-50"
                    />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-neutral-300">Base System Prompt</label>
                  <textarea
                    rows={4}
                    value={systemPrompt}
                    disabled={!currentUser.isSuperAdmin}
                    onChange={(e) => setSystemPrompt(e.target.value)}
                    className="w-full rounded-lg border border-white/15 bg-black/70 px-3 py-2 font-mono text-xs text-white focus:border-white/40 focus:outline-none disabled:opacity-60"
                  />
                </div>
              </div>

              {/* Security & Guardrails */}
              <div className="glass-surface rounded-xl p-5 space-y-5">
                <div className="border-b border-white/[0.08] pb-3">
                  <h2 className="text-sm font-semibold text-white">Security &amp; Access Controls</h2>
                  <p className="mt-0.5 text-xs text-neutral-400">
                    Enforced server-side across all authenticated API routes.
                  </p>
                </div>

                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-neutral-300">
                    Per-User Rate Limit (requests / minute)
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={120}
                    value={rateLimitPerMinute}
                    disabled={!currentUser.isSuperAdmin}
                    onChange={(e) => setRateLimitPerMinute(Number(e.target.value))}
                    className="w-full rounded-lg border border-white/15 bg-black/70 px-3 py-2 font-mono text-xs text-white tabular-nums focus:border-white/40 focus:outline-none disabled:opacity-60"
                  />
                  <p className="text-[11px] text-neutral-500">
                    Protects shared OpenRouter free-tier quota from abuse (1–120 req/min).
                  </p>
                </div>

                <div className="space-y-3 border-t border-white/[0.08] pt-4">
                  <label className="flex items-start justify-between gap-4 cursor-pointer">
                    <div>
                      <div className="text-xs font-medium text-white">Allow New Google Sign-ups</div>
                      <div className="text-[11px] text-neutral-400">
                        Permit new Google accounts to register automatically on sign-in.
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={allowRegistrations}
                      disabled={!currentUser.isSuperAdmin}
                      onChange={(e) => setAllowRegistrations(e.target.checked)}
                      className="mt-0.5 h-4 w-4 accent-white"
                    />
                  </label>

                  <label className="flex items-start justify-between gap-4 cursor-pointer">
                    <div>
                      <div className="text-xs font-medium text-white">Maintenance Mode</div>
                      <div className="text-[11px] text-neutral-400">
                        Pause AI chat for regular users while preserving Super Admin access.
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={maintenanceMode}
                      disabled={!currentUser.isSuperAdmin}
                      onChange={(e) => setMaintenanceMode(e.target.checked)}
                      className="mt-0.5 h-4 w-4 accent-white"
                    />
                  </label>

                  <label className="flex items-start justify-between gap-4 cursor-pointer">
                    <div>
                      <div className="text-xs font-medium text-white">RAG Enabled by Default</div>
                      <div className="text-[11px] text-neutral-400">
                        Attach relevant local knowledge passages to new conversations.
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={ragEnabledByDefault}
                      disabled={!currentUser.isSuperAdmin}
                      onChange={(e) => setRagEnabledByDefault(e.target.checked)}
                      className="mt-0.5 h-4 w-4 accent-white"
                    />
                  </label>

                  <label className="flex items-start justify-between gap-4 cursor-pointer">
                    <div>
                      <div className="text-xs font-medium text-white">Automatic Code Verification</div>
                      <div className="text-[11px] text-neutral-400">
                        Run static Luau &amp; multi-language diagnostics on generated code blocks.
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={autoVerifyCode}
                      disabled={!currentUser.isSuperAdmin}
                      onChange={(e) => setAutoVerifyCode(e.target.checked)}
                      className="mt-0.5 h-4 w-4 accent-white"
                    />
                  </label>

                  <label className="flex items-start justify-between gap-4 cursor-pointer">
                    <div>
                      <div className="text-xs font-medium text-white">Auto-Repair Code Pass</div>
                      <div className="text-[11px] text-neutral-400">
                        Automatically ask the model to fix syntax errors flagged by the analyzer.
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={autoRepairPass}
                      disabled={!currentUser.isSuperAdmin}
                      onChange={(e) => setAutoRepairPass(e.target.checked)}
                      className="mt-0.5 h-4 w-4 accent-white"
                    />
                  </label>
                </div>

                <div className="border-t border-white/[0.08] pt-4 text-[11px] text-neutral-400 space-y-1">
                  <div>
                    Provider API Keys: <span className="font-mono text-neutral-200">Server Environment Only</span>
                  </div>
                  <div>
                    Super Admin Account: <span className="font-mono text-neutral-200">omermikayilov69@gmail.com</span>
                  </div>
                </div>
              </div>
            </div>

            {currentUser.isSuperAdmin && (
              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={savingConfig}
                  className="btn-primary-silver inline-flex items-center gap-2 rounded-lg px-5 py-2.5 text-xs font-semibold whitespace-nowrap disabled:opacity-50"
                >
                  <Save className="h-3.5 w-3.5" />
                  <span>{savingConfig ? 'Saving Configuration...' : 'Save & Verify Engine'}</span>
                </button>
              </div>
            )}
          </form>
        )}

        {/* Section 3: Recent AI Usage Logs */}
        {section === 'usage' && (
          <div className="overflow-x-auto rounded-xl border border-white/[0.08] bg-white/[0.015]">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-white/[0.08] text-neutral-400">
                  <th className="px-4 py-3 font-medium">Timestamp</th>
                  <th className="px-4 py-3 font-medium">User</th>
                  <th className="px-4 py-3 font-medium">Model</th>
                  <th className="px-4 py-3 font-medium">Mode</th>
                  <th className="px-4 py-3 font-medium">Latency</th>
                  <th className="px-4 py-3 font-medium">Outcome</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.06]">
                {(overview?.recentUsage ?? []).length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-8 text-center text-neutral-500">
                      No AI requests recorded yet.
                    </td>
                  </tr>
                ) : (
                  (overview?.recentUsage ?? []).map((log) => (
                    <tr key={log.id} className="hover:bg-white/[0.02]">
                      <td className="px-4 py-2.5 text-neutral-400 tabular-nums whitespace-nowrap">
                        {new Date(log.createdAt).toLocaleString([], {
                          dateStyle: 'short',
                          timeStyle: 'short',
                        })}
                      </td>
                      <td className="px-4 py-2.5 font-mono text-[11px] text-neutral-200">
                        {log.userEmail}
                      </td>
                      <td className="px-4 py-2.5 font-mono text-[11px] text-neutral-300">
                        {log.modelName}
                      </td>
                      <td className="px-4 py-2.5 capitalize text-neutral-400">{log.mode}</td>
                      <td className="px-4 py-2.5 font-mono text-neutral-300 tabular-nums">
                        {log.latencyMs}ms
                      </td>
                      <td className="px-4 py-2.5 font-mono text-[11px] text-white">
                        {log.success ? 'Success' : 'Failed'}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
