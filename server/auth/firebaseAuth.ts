import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { NextFunction, Request, Response } from 'express';
import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import type { AuthUserProfile, UserRole } from '../../src/shared/types.ts';

export const SUPER_ADMIN_EMAIL = 'omermikayilov69@gmail.com';
export const SESSION_COOKIE_NAME = 'cbboss_session';
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7; // 7 days

export interface FirebaseRuntimeConfig {
  projectId: string;
  appId: string;
  apiKey: string;
  authDomain: string;
  firestoreDatabaseId: string;
  storageBucket: string;
  messagingSenderId: string;
  oAuthClientId: string;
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

export function getFirebaseRuntimeConfig(): FirebaseRuntimeConfig {
  if (cachedConfig) return cachedConfig;
  const configPath = findFirebaseConfigPath();
  let raw: Partial<FirebaseRuntimeConfig> = {};
  if (configPath) {
    raw = JSON.parse(fs.readFileSync(configPath, 'utf8')) as Partial<FirebaseRuntimeConfig>;
  }
  const projectId = (process.env.FIREBASE_PROJECT_ID || raw.projectId || '').trim();
  const firestoreDatabaseId = (
    process.env.FIREBASE_FIRESTORE_DB_ID ||
    raw.firestoreDatabaseId ||
    '(default)'
  ).trim();

  if (!projectId || projectId === 'remixed-project-id') {
    throw new Error('Firebase project configuration is missing or not provisioned.');
  }

  cachedConfig = {
    projectId,
    appId: raw.appId || '',
    apiKey: raw.apiKey || '',
    authDomain: raw.authDomain || `${projectId}.firebaseapp.com`,
    firestoreDatabaseId: firestoreDatabaseId || '(default)',
    storageBucket: raw.storageBucket || '',
    messagingSenderId: raw.messagingSenderId || '',
    oAuthClientId: raw.oAuthClientId || '',
  };
  return cachedConfig;
}

function getFirebaseAdminAuth() {
  const { projectId } = getFirebaseRuntimeConfig();
  const app = getApps().length ? getApp() : initializeApp({ projectId });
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
    throw new Error('Missing or invalid Firebase ID token.');
  }
  const auth = getFirebaseAdminAuth();
  const decoded = await auth.verifyIdToken(trimmed);

  const email = normalizeEmail(decoded.email);
  if (!email) {
    throw new Error('Google account did not provide an email address.');
  }
  if (decoded.email_verified !== true) {
    throw new Error('Google email address must be verified.');
  }

  return {
    uid: decoded.uid,
    email,
    emailVerified: true,
    displayName: typeof decoded.name === 'string' && decoded.name.trim() ? decoded.name.trim().slice(0, 120) : email.split('@')[0],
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
        res.status(403).json({ error: 'Cross-origin mutation blocked.' });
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

      res.status(401).json({ error: 'Authentication required. Sign in with Google to continue.' });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Invalid or expired authentication session.';
      res.status(401).json({ error: msg });
    }
  };

  const requireVerifiedToken = (req: Request, res: Response, next: NextFunction) => {
    if (!req.authUser?.idToken) {
      res.status(401).json({ error: 'Verified Google session token required. Please refresh or sign in again.' });
      return;
    }
    if (req.authUser.banned) {
      res.status(403).json({ error: 'Your account has been suspended by an administrator.' });
      return;
    }
    next();
  };

  const requireAdmin = (req: Request, res: Response, next: NextFunction) => {
    if (!req.authUser || !req.authUser.idToken) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    if (req.authUser.banned) {
      res.status(403).json({ error: 'Your account has been suspended.' });
      return;
    }
    if (!req.authUser.isSuperAdmin && req.authUser.role !== 'admin') {
      res.status(403).json({ error: 'Administrator privileges required.' });
      return;
    }
    next();
  };

  const requireSuperAdmin = (req: Request, res: Response, next: NextFunction) => {
    if (!req.authUser || !req.authUser.idToken) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    if (!req.authUser.isSuperAdmin || !isSuperAdminEmail(req.authUser.email)) {
      res.status(403).json({ error: 'Only the Super Admin can perform this action.' });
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
