import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { NextFunction, Request, Response } from 'express';
import { cert, getApp, getApps, initializeApp, type ServiceAccount } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import type { AuthUserProfile, UserRole } from '../../src/shared/types.ts';

export const SUPER_ADMIN_EMAIL = 'omermikayilov69@gmail.com';
export const SESSION_COOKIE_NAME = 'cbboss_session';
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7; // 7 days
const ADMIN_APP_NAME = 'cbboss-admin';

export interface FirebaseRuntimeConfig {
  projectId: string;
  appId: string;
  apiKey: string;
  authDomain: string;
  firestoreDatabaseId: string;
  storageBucket: string;
  messagingSenderId: string;
  oAuthClientId: string;
  configSource: 'env_and_file' | 'file' | 'env';
}

export interface FirebaseDiagnostics {
  projectId: string | null;
  firestoreDatabaseId: string | null;
  configSource: string;
  hasServiceAccountEnv: boolean;
  serviceAccountProjectMatch: boolean | null;
}

export class AuthVerificationError extends Error {
  readonly code: string;
  readonly stage:
    | 'request_validation'
    | 'config_resolution'
    | 'token_verification'
    | 'account_access'
    | 'firestore_sync';
  readonly httpStatus: number;
  readonly upstreamStatus?: number;

  constructor(
    message: string,
    options: {
      code: string;
      stage:
        | 'request_validation'
        | 'config_resolution'
        | 'token_verification'
        | 'account_access'
        | 'firestore_sync';
      httpStatus?: number;
      upstreamStatus?: number;
    }
  ) {
    super(message);
    this.name = 'AuthVerificationError';
    this.code = options.code;
    this.stage = options.stage;
    this.httpStatus = options.httpStatus ?? 401;
    this.upstreamStatus = options.upstreamStatus;
  }
}

export interface VerifiedSessionUser {
  uid: string;
  email: string;
  emailVerified: boolean;
  displayName: string;
  photoURL: string;
  role: UserRole;
  banned: boolean;
  isSuperAdmin: boolean;
  idToken?: string;
  profile?: AuthUserProfile;
}

declare global {
  namespace Express {
    interface Request {
      authUser?: VerifiedSessionUser;
    }
  }
}

let cachedConfig: FirebaseRuntimeConfig | null = null;
let fallbackSessionSecret: string | null = null;
let parsedServiceAccount: { account: ServiceAccount; projectId?: string } | null | undefined;

function findFirebaseConfigPath(): string | null {
  const moduleDir = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(process.cwd(), 'firebase-applet-config.json'),
    path.resolve(moduleDir, '../../firebase-applet-config.json'),
    path.resolve(moduleDir, '../firebase-applet-config.json'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

function getOptionalServiceAccount(): { account: ServiceAccount; projectId?: string } | null {
  if (parsedServiceAccount !== undefined) return parsedServiceAccount;
  const rawJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim();
  if (!rawJson) {
    parsedServiceAccount = null;
    return null;
  }
  try {
    const parsed = JSON.parse(rawJson) as ServiceAccount & { project_id?: string };
    const projectId =
      typeof parsed.projectId === 'string'
        ? parsed.projectId
        : typeof parsed.project_id === 'string'
          ? parsed.project_id
          : undefined;
    parsedServiceAccount = { account: parsed, projectId };
    return parsedServiceAccount;
  } catch {
    throw new AuthVerificationError(
      'Server FIREBASE_SERVICE_ACCOUNT_JSON environment variable is not valid JSON.',
      {
        code: 'config/invalid-service-account-json',
        stage: 'config_resolution',
        httpStatus: 500,
      }
    );
  }
}

export function getFirebaseRuntimeConfig(): FirebaseRuntimeConfig {
  if (cachedConfig) return cachedConfig;
  const configPath = findFirebaseConfigPath();
  let raw: Partial<FirebaseRuntimeConfig> = {};
  if (configPath) {
    try {
      raw = JSON.parse(fs.readFileSync(configPath, 'utf8')) as Partial<FirebaseRuntimeConfig>;
    } catch {
      throw new AuthVerificationError(
        'Failed to parse firebase-applet-config.json on the server.',
        {
          code: 'config/invalid-firebase-config',
          stage: 'config_resolution',
          httpStatus: 500,
        }
      );
    }
  }

  const envProjectId = (process.env.FIREBASE_PROJECT_ID || '').trim();
  const fileProjectId = (raw.projectId || '').trim();
  const projectId = envProjectId || fileProjectId;
  const firestoreDatabaseId = (
    process.env.FIREBASE_FIRESTORE_DB_ID ||
    raw.firestoreDatabaseId ||
    '(default)'
  ).trim();

  if (!projectId || projectId === 'remixed-project-id') {
    throw new AuthVerificationError(
      'Firebase project configuration is missing or not provisioned.',
      {
        code: 'config/missing-project-id',
        stage: 'config_resolution',
        httpStatus: 500,
      }
    );
  }

  const configSource =
    envProjectId && configPath ? 'env_and_file' : configPath ? 'file' : 'env';

  cachedConfig = {
    projectId,
    appId: raw.appId || '',
    apiKey: raw.apiKey || '',
    authDomain: raw.authDomain || `${projectId}.firebaseapp.com`,
    firestoreDatabaseId: firestoreDatabaseId || '(default)',
    storageBucket: raw.storageBucket || '',
    messagingSenderId: raw.messagingSenderId || '',
    oAuthClientId: raw.oAuthClientId || '',
    configSource,
  };
  return cachedConfig;
}

export function getFirebaseDiagnostics(): FirebaseDiagnostics {
  let cfg: FirebaseRuntimeConfig | null = null;
  try {
    cfg = getFirebaseRuntimeConfig();
  } catch {
    cfg = null;
  }

  let svc: { account: ServiceAccount; projectId?: string } | null = null;
  try {
    svc = getOptionalServiceAccount();
  } catch {
    svc = null;
  }

  return {
    projectId: cfg?.projectId ?? null,
    firestoreDatabaseId: cfg?.firestoreDatabaseId ?? null,
    configSource: cfg?.configSource ?? 'missing',
    hasServiceAccountEnv: Boolean(process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim()),
    serviceAccountProjectMatch:
      svc && cfg ? (svc.projectId ? svc.projectId === cfg.projectId : null) : null,
  };
}

function getFirebaseAdminAuth() {
  const { projectId } = getFirebaseRuntimeConfig();
  const existing = getApps().find((a) => a.name === ADMIN_APP_NAME);
  if (existing) {
    if (existing.options.projectId === projectId) {
      return getAuth(existing);
    }
  }

  const svc = getOptionalServiceAccount();
  if (svc) {
    if (svc.projectId && svc.projectId !== projectId) {
      throw new AuthVerificationError(
        `Firebase service account project (${svc.projectId}) does not match configured project (${projectId}).`,
        {
          code: 'config/project-id-mismatch',
          stage: 'config_resolution',
          httpStatus: 500,
        }
      );
    }
    const app = existing
      ? getApp(ADMIN_APP_NAME)
      : initializeApp({ credential: cert(svc.account), projectId }, ADMIN_APP_NAME);
    return getAuth(app);
  }

  const app = existing ?? initializeApp({ projectId }, ADMIN_APP_NAME);
  return getAuth(app);
}

export function normalizeEmail(email: string | undefined | null): string {
  return typeof email === 'string' ? email.trim().toLowerCase() : '';
}

export function isSuperAdminEmail(email: string | undefined | null): boolean {
  return normalizeEmail(email) === SUPER_ADMIN_EMAIL;
}

function getSessionSigningSecret(): string {
  const envSecret = process.env.SESSION_SECRET?.trim();
  if (envSecret && envSecret.length >= 16) {
    return envSecret;
  }
  if (!fallbackSessionSecret) {
    fallbackSessionSecret = crypto.randomBytes(32).toString('hex');
  }
  return fallbackSessionSecret;
}

interface SessionTokenPayload {
  uid: string;
  email: string;
  displayName: string;
  photoURL: string;
  iat: number;
  exp: number;
}

export function signSessionCookieValue(user: {
  uid: string;
  email: string;
  displayName: string;
  photoURL: string;
}): string {
  const now = Math.floor(Date.now() / 1000);
  const payload: SessionTokenPayload = {
    uid: user.uid,
    email: normalizeEmail(user.email),
    displayName: user.displayName.slice(0, 120),
    photoURL: user.photoURL.slice(0, 500),
    iat: now,
    exp: now + SESSION_TTL_SECONDS,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSessionSigningSecret())
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifySessionCookieValue(token: string): SessionTokenPayload | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  if (!encoded || !sig) return null;

  const expected = crypto
    .createHmac('sha256', getSessionSigningSecret())
    .update(encoded)
    .digest('base64url');

  const sigBuf = Buffer.from(sig, 'utf8');
  const expBuf = Buffer.from(expected, 'utf8');
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as SessionTokenPayload;
    if (!parsed.uid || !parsed.email || typeof parsed.exp !== 'number') return null;
    if (parsed.exp < Math.floor(Date.now() / 1000)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

function isHttpsRequest(req: Request): boolean {
  const proto = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
  return Boolean(req.secure || proto.includes('https'));
}

export function setSessionCookie(req: Request, res: Response, value: string): void {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(value)}`,
    'Path=/',
    `Max-Age=${SESSION_TTL_SECONDS}`,
    'HttpOnly',
  ];
  if (isHttpsRequest(req)) {
    parts.push('SameSite=None', 'Secure', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

export function clearSessionCookie(req: Request, res: Response): void {
  const parts = [`${SESSION_COOKIE_NAME}=`, 'Path=/', 'Max-Age=0', 'HttpOnly'];
  if (isHttpsRequest(req)) {
    parts.push('SameSite=None', 'Secure', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

export interface VerifiedFirebaseToken {
  uid: string;
  email: string;
  emailVerified: boolean;
  displayName: string;
  photoURL: string;
  idToken: string;
}

export async function verifyGoogleFirebaseIdToken(idToken: string): Promise<VerifiedFirebaseToken> {
  const trimmed = idToken.trim();
  if (!trimmed || trimmed.length > 8192) {
    throw new AuthVerificationError('Missing or invalid Firebase ID token.', {
      code: 'auth/invalid-id-token',
      stage: 'token_verification',
      httpStatus: 401,
    });
  }

  const auth = getFirebaseAdminAuth();
  let decoded;
  try {
    decoded = await auth.verifyIdToken(trimmed);
  } catch (err) {
    const firebaseCode =
      err && typeof err === 'object' && typeof (err as { code?: unknown }).code === 'string'
        ? (err as { code: string }).code
        : 'auth/verification-failed';
    const rawMsg = err instanceof Error ? err.message : 'Firebase ID token verification failed.';
    const safeMsg = rawMsg.replace(/Bearer\s+\S+/gi, 'Bearer [redacted]').slice(0, 320);
    throw new AuthVerificationError(safeMsg, {
      code: firebaseCode,
      stage: 'token_verification',
      httpStatus: 401,
    });
  }

  const email = normalizeEmail(decoded.email);
  if (!email) {
    throw new AuthVerificationError('Google account did not provide an email address.', {
      code: 'auth/missing-email',
      stage: 'token_verification',
      httpStatus: 401,
    });
  }
  if (decoded.email_verified !== true) {
    throw new AuthVerificationError('Google email address must be verified.', {
      code: 'auth/email-unverified',
      stage: 'token_verification',
      httpStatus: 403,
    });
  }

  return {
    uid: decoded.uid,
    email,
    emailVerified: true,
    displayName:
      typeof decoded.name === 'string' && decoded.name.trim()
        ? decoded.name.trim().slice(0, 120)
        : email.split('@')[0],
    photoURL: typeof decoded.picture === 'string' ? decoded.picture.slice(0, 500) : '',
    idToken: trimmed,
  };
}

export function extractBearerToken(req: Request): string | undefined {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) return undefined;
  const token = authHeader.slice(7).trim();
  return token || undefined;
}

export function validateMutationOrigin(req: Request): boolean {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method.toUpperCase())) {
    return true;
  }
  // Bearer-token authenticated requests are immune to browser CSRF
  if (extractBearerToken(req)) {
    return true;
  }
  const origin = req.headers.origin;
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  if (origin && host) {
    try {
      const originHost = new URL(origin).host;
      if (originHost === host) return true;
    } catch {
      return false;
    }
  }
  return req.headers['x-requested-with'] === 'XMLHttpRequest';
}

export function createAuthMiddlewares(deps: {
  resolveUserProfile: (idToken: string, uid: string, email: string) => Promise<AuthUserProfile | null>;
}) {
  const authenticate = async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (!validateMutationOrigin(req)) {
        res.status(403).json({
          error: 'Cross-origin mutation blocked.',
          code: 'auth/csrf-blocked',
        });
        return;
      }

      const bearer = extractBearerToken(req);
      if (bearer) {
        const verified = await verifyGoogleFirebaseIdToken(bearer);
        const profile = await deps.resolveUserProfile(verified.idToken, verified.uid, verified.email);
        const superAdmin = isSuperAdminEmail(verified.email);
        const role: UserRole = superAdmin ? 'super_admin' : profile?.role === 'admin' ? 'admin' : 'user';
        const banned = superAdmin ? false : Boolean(profile?.banned);

        req.authUser = {
          uid: verified.uid,
          email: verified.email,
          emailVerified: true,
          displayName: profile?.displayName || verified.displayName,
          photoURL: profile?.photoURL || verified.photoURL,
          role,
          banned,
          isSuperAdmin: superAdmin,
          idToken: verified.idToken,
          profile: profile ?? undefined,
        };
        next();
        return;
      }

      const cookies = parseCookies(req.headers.cookie);
      const rawSession = cookies[SESSION_COOKIE_NAME];
      if (rawSession) {
        const session = verifySessionCookieValue(rawSession);
        if (session) {
          const superAdmin = isSuperAdminEmail(session.email);
          req.authUser = {
            uid: session.uid,
            email: session.email,
            emailVerified: true,
            displayName: session.displayName,
            photoURL: session.photoURL,
            role: superAdmin ? 'super_admin' : 'user',
            banned: false,
            isSuperAdmin: superAdmin,
          };
          next();
          return;
        }
      }

      res.status(401).json({
        error: 'Authentication required. Sign in with Google to continue.',
        code: 'auth/unauthenticated',
      });
    } catch (err) {
      if (err instanceof AuthVerificationError) {
        res.status(err.httpStatus).json({
          error: err.message,
          code: err.code,
          stage: err.stage,
          diagnostics: getFirebaseDiagnostics(),
        });
        return;
      }
      const msg = err instanceof Error ? err.message : 'Invalid or expired authentication session.';
      res.status(401).json({
        error: msg,
        code: 'auth/verification-failed',
        diagnostics: getFirebaseDiagnostics(),
      });
    }
  };

  const requireVerifiedToken = (req: Request, res: Response, next: NextFunction) => {
    if (!req.authUser?.idToken) {
      res.status(401).json({
        error: 'Verified Google session token required. Please refresh or sign in again.',
        code: 'auth/token-required',
      });
      return;
    }
    if (req.authUser.banned) {
      res.status(403).json({
        error: 'Your account has been suspended by an administrator.',
        code: 'auth/account-suspended',
      });
      return;
    }
    next();
  };

  const requireAdmin = (req: Request, res: Response, next: NextFunction) => {
    if (!req.authUser || !req.authUser.idToken) {
      res.status(401).json({ error: 'Authentication required.', code: 'auth/unauthenticated' });
      return;
    }
    if (req.authUser.banned) {
      res.status(403).json({ error: 'Your account has been suspended.', code: 'auth/account-suspended' });
      return;
    }
    if (!req.authUser.isSuperAdmin && req.authUser.role !== 'admin') {
      res.status(403).json({ error: 'Administrator privileges required.', code: 'auth/forbidden' });
      return;
    }
    next();
  };

  const requireSuperAdmin = (req: Request, res: Response, next: NextFunction) => {
    if (!req.authUser || !req.authUser.idToken) {
      res.status(401).json({ error: 'Authentication required.', code: 'auth/unauthenticated' });
      return;
    }
    if (!req.authUser.isSuperAdmin || !isSuperAdminEmail(req.authUser.email)) {
      res.status(403).json({ error: 'Only the Super Admin can perform this action.', code: 'auth/forbidden' });
      return;
    }
    next();
  };

  return {
    authenticate,
    requireVerifiedToken,
    requireAdmin,
    requireSuperAdmin,
  };
}
