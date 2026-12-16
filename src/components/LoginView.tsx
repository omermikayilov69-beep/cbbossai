import { useState } from 'react';
import { AlertTriangle, Loader2, Lock, ShieldCheck } from 'lucide-react';
import { ApiRequestError } from '../lib/api';

export interface AuthErrorDisplay {
  message: string;
  code?: string;
  stage?: string;
  projectId?: string | null;
  upstreamStatus?: number;
}

interface LoginViewProps {
  onGoogleLogin: () => Promise<void>;
  externalError?: AuthErrorDisplay | string | null;
}

export function formatAuthErrorDisplay(err: unknown): AuthErrorDisplay {
  if (err instanceof ApiRequestError) {
    return {
      message: err.message,
      code: err.code || `http/${err.status}`,
      stage: err.stage,
      projectId: err.diagnostics?.projectId ?? null,
      upstreamStatus: err.upstreamStatus,
    };
  }

  const fbCode =
    err && typeof err === 'object' && typeof (err as { code?: unknown }).code === 'string'
      ? (err as { code: string }).code
      : undefined;
  const raw = err instanceof Error ? err.message : 'Google Sign-In failed.';

  if (fbCode === 'auth/popup-closed-by-user' || raw.includes('auth/popup-closed-by-user')) {
    return {
      message: 'Sign-in popup was closed before completing authentication.',
      code: 'auth/popup-closed-by-user',
      stage: 'google_popup',
    };
  }
  if (fbCode === 'auth/popup-blocked' || raw.includes('auth/popup-blocked')) {
    return {
      message: 'Browser blocked the Google Sign-In popup. Allow popups for this site and try again.',
      code: 'auth/popup-blocked',
      stage: 'google_popup',
    };
  }
  if (fbCode === 'auth/unauthorized-domain' || raw.includes('auth/unauthorized-domain')) {
    return {
      message:
        'This domain is not yet listed in Firebase Authorized Domains. Add it in Firebase Console > Authentication > Settings > Authorized domains.',
      code: 'auth/unauthorized-domain',
      stage: 'google_popup',
    };
  }

  return {
    message: raw,
    code: fbCode,
    stage: fbCode ? 'firebase_client_auth' : undefined,
  };
}

export function LoginView({ onGoogleLogin, externalError }: LoginViewProps) {
  const [loading, setLoading] = useState(false);
  const [localError, setLocalError] = useState<AuthErrorDisplay | null>(null);

  const errorDisplay: AuthErrorDisplay | null =
    typeof externalError === 'string'
      ? { message: externalError }
      : (externalError ?? localError);

  const handleClick = async () => {
    setLoading(true);
    setLocalError(null);
    try {
      await onGoogleLogin();
    } catch (err) {
      setLocalError(formatAuthErrorDisplay(err));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="cbboss-stage text-neutral-100">
      <div className="cbboss-frame">
        <div className="cbboss-core flex min-w-0 flex-1 flex-col items-center justify-center bg-[#050505] px-4 py-10">
          <div className="glass-surface w-full max-w-md rounded-2xl p-7 sm:p-9">
            <div className="flex items-center gap-3">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-white/25 bg-white/[0.06]">
                <svg
                  viewBox="0 0 24 24"
                  fill="none"
                  className="h-5 w-5 text-white"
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
              <div>
                <h1 className="cbboss-wordmark font-display text-2xl font-bold tracking-tight">
                  CBBOSS AI
                </h1>
                <p className="text-xs text-neutral-400">
                  Coding, Roblox Luau &amp; Persistent Memory Console
                </p>
              </div>
            </div>

            <div className="mt-6 space-y-2 border-t border-white/[0.08] pt-6">
              <h2 className="text-base font-semibold text-white">
                Sign in with your Google account
              </h2>
              <p className="text-xs leading-relaxed text-neutral-400">
                Access CBBOSS AI chat, Luau &amp; multi-language code generation, your private
                conversation history, and code workspace. No personal API keys required.
              </p>
            </div>

            {errorDisplay && (
              <div className="mt-5 flex items-start gap-2.5 rounded-lg border border-white/20 bg-white/[0.05] px-3.5 py-2.5 text-xs text-neutral-200">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-white" />
                <div className="min-w-0 space-y-1 leading-relaxed">
                  <div>{errorDisplay.message}</div>
                  {(errorDisplay.code || errorDisplay.stage || errorDisplay.projectId) && (
                    <div className="font-mono text-[10px] text-neutral-400 break-all">
                      {[
                        errorDisplay.code ? `code: ${errorDisplay.code}` : null,
                        errorDisplay.stage ? `stage: ${errorDisplay.stage}` : null,
                        errorDisplay.projectId ? `project: ${errorDisplay.projectId}` : null,
                        errorDisplay.upstreamStatus ? `upstream: HTTP ${errorDisplay.upstreamStatus}` : null,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </div>
                  )}
                </div>
              </div>
            )}

            <button
              type="button"
              onClick={() => void handleClick()}
              disabled={loading}
              className="btn-primary-silver mt-6 flex w-full items-center justify-center gap-3 rounded-lg px-5 py-2.5 text-sm font-semibold whitespace-nowrap disabled:opacity-50"
            >
              {loading ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>Verifying Google session...</span>
                </>
              ) : (
                <>
                  <svg className="h-4 w-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                    <path
                      fill="#111111"
                      d="M21.35 11.1H12v3.2h5.35c-.25 1.5-1.7 4.4-5.35 4.4-3.22 0-5.85-2.66-5.85-5.95s2.63-5.95 5.85-5.95c1.83 0 3.06.78 3.76 1.45l2.56-2.47C16.68 4.25 14.55 3.3 12 3.3 7.03 3.3 3 7.33 3 12.3s4.03 9 9 9c5.2 0 8.65-3.65 8.65-8.8 0-.6-.07-1.05-.15-1.4z"
                    />
                  </svg>
                  <span>Continue with Google</span>
                </>
              )}
            </button>

            <div className="mt-6 grid grid-cols-2 gap-3 border-t border-white/[0.08] pt-5 text-[11px] text-neutral-400">
              <div className="flex items-start gap-2">
                <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-neutral-300" />
                <span>Server-verified identity &amp; role enforcement</span>
              </div>
              <div className="flex items-start gap-2">
                <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-neutral-300" />
                <span>Shared server-side AI engine access</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
