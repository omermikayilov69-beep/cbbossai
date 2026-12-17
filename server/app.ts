import crypto from 'node:crypto';
import dotenv from 'dotenv';
import express from 'express';
import { z } from 'zod';
import {
  getModelAdapter,
  getProvidersOverview,
  listAdapterMetadata,
  runInferenceWithFallback,
  testProviderConnections,
  updateCachedProviderHealth,
  type InferenceMessage,
} from './engine/ModelAdapter.ts';
import {
  detectLanguageFromPath,
  getAdapterSecretSpec,
  resolveAdapterApiKey,
  sanitizeWorkspacePath,
  toPublicEngineConfig,
  validateChatAttachment,
  validateFreeTierPolicy,
  validateKnowledgeUpload,
  validateModelEndpoint,
} from './engine/security.ts';
import {
  countDocumentChunks,
  formatRagContextBlock,
  retrieveKnowledge,
} from './rag/retrieval.ts';
import { BUILTIN_KNOWLEDGE_DOCS } from './rag/seedKnowledge.ts';
import {
  analyzeCode,
  applyDeterministicAutoFixes,
  extractMarkdownCodeBlocks,
  transpileTypeScriptToJs,
} from './analyzer/codeAnalyzer.ts';
import { PROJECT_SCAFFOLDS } from './projects/scaffolds.ts';
import { auditLuauCode, ROBLOX_TEMPLATES } from './roblox/specialist.ts';
import { storage } from './storage/store.ts';
import {
  exportSamplesToJsonl,
  generateAxolotlYaml,
  generateCustomServerBlueprint,
  generatePeftTrainingScript,
  validateJsonlText,
} from './training/pipeline.ts';
import type {
  AdminOverviewResponse,
  AssistantMode,
  AuthUserProfile,
  ChatMessage,
  EngineConfigStored,
  KnowledgeDocument,
  KnowledgeDomain,
  MemoryCategory,
  MessageAttachment,
  MessageCodeVerification,
  SecuritySettings,
  SystemConfigPublic,
  TrainingSample,
  UserMemory,
  WorkspaceFile,
} from '../src/shared/types.ts';
import {
  AuthVerificationError,
  clearSessionCookie,
  createAuthMiddlewares,
  extractBearerToken,
  getFirebaseDiagnostics,
  isSuperAdminEmail,
  parseCookies,
  SESSION_COOKIE_NAME,
  setSessionCookie,
  signSessionCookieValue,
  verifyGoogleFirebaseIdToken,
  verifySessionCookieValue,
} from './auth/firebaseAuth.ts';
import { checkUserRateLimit } from './auth/rateLimit.ts';
import {
  appendConversationMessageInFirestore,
  clearAllUserMemoriesInFirestore,
  createUserConversationInFirestore,
  createUserMemoryInFirestore,
  deleteConversationMessagesFromFirestore,
  deleteUserConversationFromFirestore,
  deleteUserMemoryInFirestore,
  FirestoreRestError,
  getSystemConfigFromFirestore,
  getUserConversationFromFirestore,
  getUserMemorySettingsFromFirestore,
  getUserProfileDoc,
  listAllUsersFromFirestore,
  listRecentUsageLogsFromFirestore,
  listUserConversationsFromFirestore,
  listUserMemoriesFromFirestore,
  recordAiUsageInFirestore,
  saveSystemConfigToFirestore,
  saveUserMemorySettingsInFirestore,
  syncUserProfileOnLogin,
  updateUserAccessInFirestore,
  updateUserConversationInFirestore,
  updateUserMemoryInFirestore,
} from './storage/firestoreRest.ts';
import {
  containsSensitiveMemoryData,
  extractCandidateMemories,
  extractMemoryKeywords,
  formatMemoryContextBlock,
  normalizeMemoryText,
  retrieveRelevantMemories,
  tokenizeText,
} from './memory/smartMemory.ts';

dotenv.config();

// Seed built-in reference knowledge docs (also appends newly added built-in docs idempotently)
function ensureKnowledgeSeeded(): void {
  const existing = storage.getKnowledgeDocs();
  const existingIds = new Set(existing.map((d) => d.id));
  const missing = BUILTIN_KNOWLEDGE_DOCS.filter((item) => !existingIds.has(item.id));
  if (missing.length === 0) return;

  const now = new Date().toISOString();
  const added: KnowledgeDocument[] = missing.map((item) => {
    const draft: KnowledgeDocument = {
      id: item.id,
      title: item.title,
      domain: item.domain,
      source: 'builtin',
      tags: item.tags,
      content: item.content,
      chunkCount: 0,
      charCount: item.content.length,
      createdAt: now,
      updatedAt: now,
    };
    draft.chunkCount = countDocumentChunks(draft);
    return draft;
  });
  storage.saveKnowledgeDocs([...existing, ...added]);
}

const DOMAIN_ENUM = z.enum([
  'roblox',
  'luau',
  'lua',
  'python',
  'javascript',
  'typescript',
  'cpp',
  'csharp',
  'java',
  'web',
  'architecture',
  'general',
]);

const MODE_ENUM = z.enum(['general', 'coding', 'roblox']);

const MEMORY_CATEGORY_ENUM = z.enum([
  'preference',
  'project',
  'language',
  'goal',
  'fact',
  'other',
]);

const ADAPTER_ENUM = z.enum([
  'unconfigured',
  'huggingface',
  'openrouter_free',
  'groq_free',
  'ollama',
  'llamacpp',
  'vllm',
  'tgi',
  'custom',
]);

const DEFAULT_SECURITY_SETTINGS: SecuritySettings = {
  rateLimitPerMinute: 20,
  allowRegistrations: true,
  maintenanceMode: false,
};

function buildModeSystemInstruction(basePrompt: string, mode: AssistantMode): string {
  const deliveryRules = [
    'Execution & Delivery Rules:',
    '- Always fulfill harmless programming, scripting, debugging, and game-system requests directly by writing complete, runnable code inside fenced Markdown blocks tagged with the exact language (e.g. ```luau, ```lua, ```python, ```typescript, ```javascript, ```cpp, ```csharp, ```java, ```html, ```css).',
    '- NEVER refuse or claim you cannot write scripts because execution, file-system, compiler, or Roblox Studio tools are unavailable. Writing complete code directly in chat IS creating the script.',
    '- Never replace requested code with generic explanations, outlines, or TODO placeholders.',
    '- Check syntax, balanced delimiters/blocks, imports, types, and security before finalizing.',
    '- Preserve safety protections against genuinely harmful requests (malware, cheats/exploits targeting players, credential theft), while always fulfilling normal programming requests.',
  ].join('\n');

  const robloxRules = [
    'Roblox Studio & Luau Requirements (apply whenever the user asks for Roblox scripts or systems):',
    '- Provide complete working Luau scripts (never partial stubs), defaulting to `--!strict`, `game:GetService("...")`, modern `task` library (`task.wait`, `task.spawn`, `task.defer`), and generalized iteration (`for k, v in tbl do`).',
    '- For EVERY script you provide, explicitly state:',
    '  1. Script Type (`LocalScript`, `Script`, or `ModuleScript`)',
    '  2. Exact Roblox Studio Explorer placement path (e.g. `StarterPlayer > StarterPlayerScripts`, `StarterPlayer > StarterCharacterScripts`, `ServerScriptService`, `ReplicatedStorage`)',
    '  3. Any required Explorer instances (`RemoteEvent`, `Folder`, `ScreenGui`, attributes, etc.)',
    '  4. Clear step-by-step setup and usage instructions explaining how to test and customize it in Roblox Studio.',
    '- For client-server systems, validate all `OnServerEvent` parameters with `typeof()`, bounds/NaN checks, and server-side cooldowns, and wrap DataStore `UpdateAsync` calls in `pcall()`.',
  ].join('\n');

  if (mode === 'coding') {
    return `${basePrompt}\n\nActive Mode: Professional Software Engineering (Lua, Luau, Python, JavaScript, TypeScript, C++, C#, Java, HTML, CSS). Deliver complete, runnable, well-typed, secure code.\n\n${deliveryRules}\n\n${robloxRules}`;
  }
  if (mode === 'roblox') {
    return `${basePrompt}\n\nActive Mode: Roblox Studio & Luau Specialist.\n\n${deliveryRules}\n\n${robloxRules}`;
  }
  return `${basePrompt}\n\n${deliveryRules}\n\n${robloxRules}`;
}

function deriveTitle(text: string): string {
  const single = text.replace(/\s+/g, ' ').trim();
  if (!single) return 'New Conversation';
  return single.length > 52 ? `${single.slice(0, 52)}...` : single;
}

export function createApiApp(): express.Express {
  ensureKnowledgeSeeded();
  const app = express();

  app.disable('x-powered-by');
  const jsonMiddleware = express.json({ limit: '5mb' });
  app.use((req, res, next) => {
    if (req.readableEnded && req.body !== undefined) {
      if (typeof req.body === 'string') {
        try {
          req.body = req.body.trim() ? JSON.parse(req.body) : {};
        } catch {
          res.status(400).json({ error: 'Invalid JSON request body.' });
          return;
        }
      } else if (Buffer.isBuffer(req.body)) {
        try {
          const raw = req.body.toString('utf8').trim();
          req.body = raw ? JSON.parse(raw) : {};
        } catch {
          res.status(400).json({ error: 'Invalid JSON request body.' });
          return;
        }
      }
      next();
      return;
    }
    jsonMiddleware(req, res, next);
  });

  // Basic security headers (iframe-safe: never emit X-Frame-Options)
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  const { authenticate, requireVerifiedToken, requireAdmin, requireSuperAdmin } =
    createAuthMiddlewares({
      resolveUserProfile: async (idToken, uid, _email) => {
        try {
          return await getUserProfileDoc(idToken, uid);
        } catch {
          return null;
        }
      },
    });

  async function resolveSystemConfig(idToken?: string): Promise<{
    engine: EngineConfigStored;
    security: SecuritySettings;
    updatedBy?: string;
    foundInFirestore: boolean;
  }> {
    const localEngine = storage.getEngineConfig();
    if (!idToken) {
      return {
        engine: localEngine,
        security: { ...DEFAULT_SECURITY_SETTINGS },
        foundInFirestore: false,
      };
    }
    try {
      const remote = await getSystemConfigFromFirestore(idToken);
      if (!remote) {
        return {
          engine: localEngine,
          security: { ...DEFAULT_SECURITY_SETTINGS },
          foundInFirestore: false,
        };
      }
      return {
        engine: {
          adapter: remote.adapter,
          endpoint: remote.endpoint,
          modelName: remote.modelName,
          groqFallbackEnabled: remote.groqFallbackEnabled !== false,
          groqModelName: remote.groqModelName ?? '',
          systemPrompt: remote.systemPrompt || localEngine.systemPrompt,
          maxContextTokens: remote.maxContextTokens,
          ragEnabledByDefault: remote.ragEnabledByDefault,
          ragTopK: remote.ragTopK,
          timeoutMs: remote.timeoutMs,
          autoVerifyCode: remote.autoVerifyCode,
          autoRepairPass: remote.autoRepairPass,
          updatedAt: remote.updatedAt,
        },
        security: {
          rateLimitPerMinute: remote.rateLimitPerMinute,
          allowRegistrations: remote.allowRegistrations,
          maintenanceMode: remote.maintenanceMode,
        },
        updatedBy: remote.updatedBy,
        foundInFirestore: true,
      };
    } catch {
      return {
        engine: localEngine,
        security: { ...DEFAULT_SECURITY_SETTINGS },
        foundInFirestore: false,
      };
    }
  }

  function sendRouteError(res: express.Response, err: unknown, fallbackMessage: string): void {
    if (err instanceof FirestoreRestError) {
      const isQuota = err.status === 429 || err.firestoreStatus === 'RESOURCE_EXHAUSTED';
      res.status(isQuota ? 503 : 502).json({
        error: isQuota
          ? 'Cloud Firestore free-tier daily quota exceeded. Please wait briefly or try again after quota resets.'
          : err.message,
        code: isQuota ? 'firestore/resource-exhausted' : err.code,
        stage: 'firestore_sync',
        upstreamStatus: err.status,
        operation: err.operation,
        diagnostics: getFirebaseDiagnostics(),
      });
      return;
    }
    res.status(500).json({
      error: err instanceof Error ? err.message : fallbackMessage,
    });
  }

  function toSystemConfigPublic(
    engine: EngineConfigStored,
    security: SecuritySettings,
    updatedBy?: string
  ): SystemConfigPublic {
    return {
      ...toPublicEngineConfig(engine),
      ...security,
      updatedBy,
    };
  }

  // ---------------------------------------------------------------------------
  // Authentication & Session Endpoints (Google Sign-In via Firebase Auth)
  // ---------------------------------------------------------------------------
  app.get('/api/auth/config', (_req, res) => {
    res.json({
      brand: 'CBBOSS AI',
      authRequired: true,
      provider: 'google',
    });
  });

  app.get('/api/auth/session', async (req, res) => {
    const bearer = extractBearerToken(req);
    if (bearer) {
      try {
        const verified = await verifyGoogleFirebaseIdToken(bearer);
        const profile = await getUserProfileDoc(verified.idToken, verified.uid).catch(() => null);
        const superAdmin = isSuperAdminEmail(verified.email);
        if (profile?.banned && !superAdmin) {
          clearSessionCookie(req, res);
          res.status(403).json({
            authenticated: false,
            banned: true,
            user: null,
            error: 'Your account has been suspended by an administrator.',
          });
          return;
        }
        const now = new Date().toISOString();
        res.json({
          authenticated: true,
          user: profile ?? {
            uid: verified.uid,
            email: verified.email,
            displayName: verified.displayName,
            photoURL: verified.photoURL,
            role: superAdmin ? 'super_admin' : 'user',
            banned: false,
            requestCount: 0,
            isSuperAdmin: superAdmin,
            createdAt: now,
            updatedAt: now,
            lastActiveAt: now,
          },
        });
      } catch (err) {
        if (err instanceof AuthVerificationError) {
          res.status(err.httpStatus).json({
            authenticated: false,
            user: null,
            error: err.message,
            code: err.code,
            stage: err.stage,
            diagnostics: getFirebaseDiagnostics(),
          });
          return;
        }
        const msg = err instanceof Error ? err.message : 'Invalid or expired Google session token.';
        res.status(401).json({
          authenticated: false,
          user: null,
          error: msg,
          code: 'auth/session-error',
          stage: 'token_verification',
          diagnostics: getFirebaseDiagnostics(),
        });
      }
      return;
    }

    const cookies = parseCookies(req.headers.cookie);
    const rawSession = cookies[SESSION_COOKIE_NAME];
    if (rawSession) {
      const session = verifySessionCookieValue(rawSession);
      if (session) {
        const superAdmin = isSuperAdminEmail(session.email);
        res.json({
          authenticated: true,
          user: {
            uid: session.uid,
            email: session.email,
            displayName: session.displayName,
            photoURL: session.photoURL,
            role: superAdmin ? 'super_admin' : 'user',
            isSuperAdmin: superAdmin,
          },
        });
        return;
      }
      clearSessionCookie(req, res);
    }

    res.json({ authenticated: false, user: null });
  });

  app.post('/api/auth/session', async (req, res) => {
    const bodyToken =
      req.body && typeof (req.body as { idToken?: unknown }).idToken === 'string'
        ? (req.body as { idToken: string }).idToken
        : undefined;
    const candidateToken = bodyToken || extractBearerToken(req);

    const parsed = z
      .object({ idToken: z.string().min(10).max(8192) })
      .safeParse({ idToken: candidateToken });

    if (!parsed.success) {
      res.status(400).json({
        error: 'Valid Google session token is required.',
        code: 'auth/invalid-request',
        stage: 'request_validation',
        diagnostics: getFirebaseDiagnostics(),
      });
      return;
    }

    try {
      const verified = await verifyGoogleFirebaseIdToken(parsed.data.idToken);
      const { engine, security, foundInFirestore } = await resolveSystemConfig(verified.idToken);

      const profile = await syncUserProfileOnLogin(verified, security.allowRegistrations);
      if (profile.banned && !isSuperAdminEmail(profile.email)) {
        clearSessionCookie(req, res);
        res.status(403).json({
          error: 'Your account has been suspended by an administrator.',
          code: 'auth/account-suspended',
          stage: 'account_access',
          banned: true,
        });
        return;
      }

      // Auto-seed global system config on Super Admin login only if missing in Firestore
      if (isSuperAdminEmail(verified.email) && !foundInFirestore) {
        await saveSystemConfigToFirestore(verified.idToken, verified.uid, {
          ...engine,
          ...security,
        }).catch(() => {});
      }

      const cookieValue = signSessionCookieValue({
        uid: profile.uid,
        email: profile.email,
        displayName: profile.displayName,
        photoURL: profile.photoURL,
      });
      setSessionCookie(req, res, cookieValue);
      res.json({ authenticated: true, user: profile });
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

      if (err instanceof FirestoreRestError) {
        const isQuota = err.status === 429 || err.firestoreStatus === 'RESOURCE_EXHAUSTED';
        res.status(isQuota ? 503 : 502).json({
          error: isQuota
            ? 'Cloud Firestore free-tier quota exceeded while loading your profile (Firebase Google Sign-In succeeded). Please wait briefly or check Firestore quota.'
            : err.message,
          code: isQuota ? 'firestore/resource-exhausted' : err.code,
          stage: 'firestore_sync',
          upstreamStatus: err.status,
          operation: err.operation,
          diagnostics: getFirebaseDiagnostics(),
        });
        return;
      }

      const msg = err instanceof Error ? err.message : 'Google authentication verification failed.';
      const isForbidden = /disabled|suspended|registrations/i.test(msg);
      res.status(isForbidden ? 403 : 401).json({
        error: msg,
        code: isForbidden ? 'auth/access-denied' : 'auth/session-failed',
        stage: isForbidden ? 'account_access' : 'firestore_sync',
        diagnostics: getFirebaseDiagnostics(),
      });
    }
  });

  app.get('/api/auth/me', authenticate, requireVerifiedToken, async (req, res) => {
    try {
      const user =
        req.authUser!.profile ||
        (await getUserProfileDoc(req.authUser!.idToken!, req.authUser!.uid));
      if (!user) {
        res.status(404).json({ error: 'User profile not initialized.' });
        return;
      }
      if (user.banned && !isSuperAdminEmail(user.email)) {
        res.status(403).json({ error: 'Your account has been suspended by an administrator.', banned: true });
        return;
      }
      res.json({ user });
    } catch (err) {
      sendRouteError(res, err, 'Failed to load user profile.');
    }
  });

  app.post('/api/auth/logout', (req, res) => {
    clearSessionCookie(req, res);
    res.json({ ok: true });
  });

  // ---------------------------------------------------------------------------
  // System & Overview (Authenticated Users Only)
  // ---------------------------------------------------------------------------
  app.get('/api/status', authenticate, requireVerifiedToken, async (req, res) => {
    const idToken = req.authUser!.idToken!;
    const uid = req.authUser!.uid;
    const { engine, security, updatedBy } = await resolveSystemConfig(idToken);
    const docs = storage.getKnowledgeDocs();
    const files = storage.getWorkspaceFiles();
    const samples = storage.getTrainingSamples();
    const [conversations, memories, memorySettings] = await Promise.all([
      listUserConversationsFromFirestore(idToken, uid).catch(() => []),
      listUserMemoriesFromFirestore(idToken, uid).catch(() => []),
      getUserMemorySettingsFromFirestore(idToken, uid).catch(() => ({
        memoryEnabled: true,
        updatedAt: '',
      })),
    ]);

    res.json({
      brand: 'CBBOSS AI',
      independent: true,
      externalHostedApis: false,
      engine: toSystemConfigPublic(engine, security, updatedBy),
      user: req.authUser!.profile,
      memoryEnabled: memorySettings.memoryEnabled,
      counts: {
        conversations: conversations.length,
        memories: memories.length,
        knowledgeDocs: docs.length,
        knowledgeChunks: docs.reduce((s, d) => s + d.chunkCount, 0),
        workspaceFiles: files.length,
        trainingSamples: samples.length,
      },
    });
  });

  // ---------------------------------------------------------------------------
  // Modular Model Engine & Adapter Routes (Read: Authenticated | Write: Super Admin)
  // ---------------------------------------------------------------------------
  app.get('/api/engine/adapters', authenticate, requireVerifiedToken, (_req, res) => {
    const adapters = listAdapterMetadata().map((item) => ({
      ...item,
      hasApiKey: Boolean(resolveAdapterApiKey(item.kind)),
    }));
    res.json({ adapters });
  });

  app.get('/api/engine/config', authenticate, requireVerifiedToken, async (req, res) => {
    const { engine, security, updatedBy } = await resolveSystemConfig(req.authUser!.idToken);
    res.json({ config: toSystemConfigPublic(engine, security, updatedBy) });
  });

  const engineConfigSchema = z.object({
    adapter: ADAPTER_ENUM,
    endpoint: z.string().max(400),
    modelName: z.string().max(180),
    groqFallbackEnabled: z.boolean().optional(),
    groqModelName: z.string().max(180).optional(),
    systemPrompt: z.string().min(1).max(6000),
    maxContextTokens: z.number().int().min(512).max(262144),
    ragEnabledByDefault: z.boolean(),
    ragTopK: z.number().int().min(1).max(12),
    timeoutMs: z.number().int().min(2000).max(300000),
    autoVerifyCode: z.boolean().optional(),
    autoRepairPass: z.boolean().optional(),
    rateLimitPerMinute: z.number().int().min(1).max(120).optional(),
    allowRegistrations: z.boolean().optional(),
    maintenanceMode: z.boolean().optional(),
  });

  app.put('/api/engine/config', authenticate, requireSuperAdmin, async (req, res) => {
    const parsed = engineConfigSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid engine config.' });
      return;
    }

    const input = parsed.data;
    const urlCheck = validateModelEndpoint(input.endpoint);
    if (!urlCheck.ok) {
      res.status(400).json({ error: urlCheck.error });
      return;
    }

    const freePolicy = validateFreeTierPolicy(input.adapter, input.modelName);
    if (!freePolicy.ok) {
      res.status(400).json({ error: freePolicy.error });
      return;
    }

    const groqPolicy = validateFreeTierPolicy('groq_free', input.groqModelName ?? '');
    if (!groqPolicy.ok) {
      res.status(400).json({ error: groqPolicy.error });
      return;
    }

    const { engine: prev, security: prevSec } = await resolveSystemConfig(req.authUser!.idToken);
    const nextEngine: EngineConfigStored = {
      adapter: input.adapter,
      endpoint: urlCheck.normalized ?? '',
      modelName: input.modelName.trim(),
      groqFallbackEnabled:
        typeof input.groqFallbackEnabled === 'boolean'
          ? input.groqFallbackEnabled
          : prev.groqFallbackEnabled !== false,
      groqModelName:
        typeof input.groqModelName === 'string'
          ? input.groqModelName.trim()
          : prev.groqModelName ?? '',
      systemPrompt: input.systemPrompt.trim(),
      maxContextTokens: input.maxContextTokens,
      ragEnabledByDefault: input.ragEnabledByDefault,
      ragTopK: input.ragTopK,
      timeoutMs: input.timeoutMs,
      autoVerifyCode:
        typeof input.autoVerifyCode === 'boolean' ? input.autoVerifyCode : prev.autoVerifyCode,
      autoRepairPass:
        typeof input.autoRepairPass === 'boolean' ? input.autoRepairPass : prev.autoRepairPass,
      updatedAt: new Date().toISOString(),
    };
    const nextSecurity: SecuritySettings = {
      rateLimitPerMinute: input.rateLimitPerMinute ?? prevSec.rateLimitPerMinute,
      allowRegistrations: input.allowRegistrations ?? prevSec.allowRegistrations,
      maintenanceMode: input.maintenanceMode ?? prevSec.maintenanceMode,
    };

    try {
      storage.saveEngineConfig(nextEngine);
    } catch {
      // Read-only fallback is ignored when Firestore persists global config
    }

    try {
      const saved = await saveSystemConfigToFirestore(
        req.authUser!.idToken!,
        req.authUser!.uid,
        { ...nextEngine, ...nextSecurity }
      );
      res.json({ config: toSystemConfigPublic(saved, nextSecurity, saved.updatedBy) });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to persist engine config.',
      });
    }
  });

  app.post('/api/engine/health', authenticate, requireVerifiedToken, async (req, res) => {
    const { engine: stored, security } = await resolveSystemConfig(req.authUser!.idToken);
    const rate = checkUserRateLimit(`health:${req.authUser!.uid}`, Math.max(security.rateLimitPerMinute, 30));
    if (!rate.allowed) {
      res.status(429).json({
        error: `Health probe rate limit exceeded. Wait ${rate.retryAfterSec}s.`,
      });
      return;
    }

    const override = z
      .object({
        adapter: ADAPTER_ENUM.optional(),
        endpoint: z.string().max(400).optional(),
        modelName: z.string().max(180).optional(),
        force: z.boolean().optional(),
      })
      .safeParse(req.body ?? {});

    if (!override.success) {
      res.status(400).json({
        error: override.error.issues[0]?.message || 'Invalid health check request payload.',
      });
      return;
    }

    const hasCustomProbe =
      Boolean(override.data.adapter) ||
      typeof override.data.endpoint === 'string' ||
      typeof override.data.modelName === 'string';

    if (hasCustomProbe && !req.authUser!.isSuperAdmin) {
      res.status(403).json({
        error: 'Only the Super Admin can probe custom models or provider endpoints.',
      });
      return;
    }

    const candidate = {
      ...stored,
      ...(override.data.adapter ? { adapter: override.data.adapter } : {}),
      ...(typeof override.data.endpoint === 'string'
        ? { endpoint: override.data.endpoint }
        : {}),
      ...(typeof override.data.modelName === 'string'
        ? { modelName: override.data.modelName }
        : {}),
    };

    try {
      const adapter = getModelAdapter(candidate.adapter);
      const result = await adapter.healthCheck(candidate, {
        force: Boolean(override.data.force),
      });
      updateCachedProviderHealth(result);
      res.json(result);
    } catch (err) {
      const spec = getAdapterSecretSpec(candidate.adapter);
      const detail = err instanceof Error ? err.message : 'Unexpected health probe error.';
      res.status(500).json({
        configured: candidate.adapter !== 'unconfigured',
        connected: false,
        endpointReachable: false,
        hasApiKey: Boolean(resolveAdapterApiKey(candidate.adapter)),
        requiresApiKey: spec.requiresApiKey,
        envVarName: spec.envVarName,
        adapter: candidate.adapter,
        endpoint: candidate.endpoint,
        modelName: candidate.modelName,
        latencyMs: null,
        availableModels: [],
        message: detail,
        checkedAt: new Date().toISOString(),
      });
    }
  });

  app.all('/api/engine/health', (_req, res) => {
    res.status(405).json({ error: 'Method not allowed. Use POST /api/engine/health.' });
  });

  app.get('/api/engine/providers', authenticate, requireVerifiedToken, async (req, res) => {
    try {
      const { engine } = await resolveSystemConfig(req.authUser!.idToken);
      res.json({ providers: getProvidersOverview(engine) });
    } catch (err) {
      sendRouteError(res, err, 'Failed to load provider status.');
    }
  });

  app.post('/api/engine/providers/test', authenticate, requireVerifiedToken, async (req, res) => {
    const { engine, security } = await resolveSystemConfig(req.authUser!.idToken);
    const rate = checkUserRateLimit(`health:${req.authUser!.uid}`, Math.max(security.rateLimitPerMinute, 30));
    if (!rate.allowed) {
      res.status(429).json({
        error: `Provider probe rate limit exceeded. Wait ${rate.retryAfterSec}s.`,
      });
      return;
    }

    const parsed = z
      .object({
        provider: z.enum(['openrouter', 'groq', 'all']).default('all'),
        openrouterEndpoint: z.string().max(400).optional(),
        openrouterModel: z.string().max(180).optional(),
        groqModel: z.string().max(180).optional(),
        force: z.boolean().optional(),
      })
      .safeParse(req.body ?? {});

    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid provider test request.' });
      return;
    }

    const hasCustomProbe =
      typeof parsed.data.openrouterEndpoint === 'string' ||
      typeof parsed.data.openrouterModel === 'string' ||
      typeof parsed.data.groqModel === 'string';

    if (hasCustomProbe && !req.authUser!.isSuperAdmin) {
      res.status(403).json({
        error: 'Only the Super Admin can probe custom model overrides.',
      });
      return;
    }

    try {
      const result = await testProviderConnections(engine, parsed.data.provider, {
        openrouterEndpoint: parsed.data.openrouterEndpoint,
        openrouterModel: parsed.data.openrouterModel,
        groqModel: parsed.data.groqModel,
        force: parsed.data.force ?? true,
      });
      res.json({ providers: result.overview, tested: result.tested });
    } catch (err) {
      sendRouteError(res, err, 'Failed to test provider connection.');
    }
  });

  // ---------------------------------------------------------------------------
  // Persistent Per-User Conversation Memory Routes (Firestore Scoped by UID)
  // ---------------------------------------------------------------------------
  app.get('/api/conversations', authenticate, requireVerifiedToken, async (req, res) => {
    try {
      const list = await listUserConversationsFromFirestore(
        req.authUser!.idToken!,
        req.authUser!.uid
      );
      res.json({ conversations: list });
    } catch (err) {
      sendRouteError(res, err, 'Failed to load conversations.');
    }
  });

  app.post('/api/conversations', authenticate, requireVerifiedToken, async (req, res) => {
    const parsed = z
      .object({
        title: z.string().max(120).optional(),
        mode: MODE_ENUM.optional(),
        ragEnabled: z.boolean().optional(),
      })
      .safeParse(req.body ?? {});

    try {
      const { engine } = await resolveSystemConfig(req.authUser!.idToken);
      const conv = await createUserConversationInFirestore(
        req.authUser!.idToken!,
        req.authUser!.uid,
        {
          title:
            parsed.success && parsed.data.title?.trim()
              ? parsed.data.title.trim()
              : 'New Conversation',
          mode: parsed.success && parsed.data.mode ? parsed.data.mode : 'general',
          ragEnabled:
            parsed.success && typeof parsed.data.ragEnabled === 'boolean'
              ? parsed.data.ragEnabled
              : engine.ragEnabledByDefault,
        }
      );
      res.status(201).json({ conversation: conv });
    } catch (err) {
      sendRouteError(res, err, 'Failed to create conversation.');
    }
  });

  app.get('/api/conversations/:id', authenticate, requireVerifiedToken, async (req, res) => {
    try {
      const conv = await getUserConversationFromFirestore(
        req.authUser!.idToken!,
        req.authUser!.uid,
        req.params.id
      );
      if (!conv) {
        res.status(404).json({ error: 'Conversation not found.' });
        return;
      }
      res.json({ conversation: conv });
    } catch (err) {
      sendRouteError(res, err, 'Failed to load conversation.');
    }
  });

  app.patch('/api/conversations/:id', authenticate, requireVerifiedToken, async (req, res) => {
    const parsed = z
      .object({
        title: z.string().min(1).max(120).optional(),
        mode: MODE_ENUM.optional(),
        ragEnabled: z.boolean().optional(),
      })
      .safeParse(req.body);

    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid conversation update payload.' });
      return;
    }

    try {
      const existing = await getUserConversationFromFirestore(
        req.authUser!.idToken!,
        req.authUser!.uid,
        req.params.id
      );
      if (!existing) {
        res.status(404).json({ error: 'Conversation not found.' });
        return;
      }

      const nextTitle = parsed.data.title ? parsed.data.title.trim() : undefined;
      const patch = {
        ...(nextTitle && nextTitle !== existing.title ? { title: nextTitle } : {}),
        ...(parsed.data.mode && parsed.data.mode !== existing.mode ? { mode: parsed.data.mode } : {}),
        ...(typeof parsed.data.ragEnabled === 'boolean' &&
        parsed.data.ragEnabled !== existing.ragEnabled
          ? { ragEnabled: parsed.data.ragEnabled }
          : {}),
      };

      if (Object.keys(patch).length > 0) {
        await updateUserConversationInFirestore(req.authUser!.idToken!, req.params.id, patch);
      }

      res.json({
        conversation: {
          ...existing,
          ...patch,
          updatedAt: Object.keys(patch).length > 0 ? new Date().toISOString() : existing.updatedAt,
        },
      });
    } catch (err) {
      sendRouteError(res, err, 'Failed to update conversation.');
    }
  });

  app.delete('/api/conversations/:id', authenticate, requireVerifiedToken, async (req, res) => {
    try {
      const deleted = await deleteUserConversationFromFirestore(
        req.authUser!.idToken!,
        req.authUser!.uid,
        req.params.id
      );
      if (!deleted) {
        res.status(404).json({ error: 'Conversation not found.' });
        return;
      }
      res.json({ ok: true });
    } catch (err) {
      sendRouteError(res, err, 'Failed to delete conversation.');
    }
  });

  // ---------------------------------------------------------------------------
  // Private Per-User Smart Memory Routes (Firestore Scoped by Authenticated UID)
  // ---------------------------------------------------------------------------
  app.get('/api/memories', authenticate, requireVerifiedToken, async (req, res) => {
    const idToken = req.authUser!.idToken!;
    const uid = req.authUser!.uid;
    try {
      const [settings, memories] = await Promise.all([
        getUserMemorySettingsFromFirestore(idToken, uid),
        listUserMemoriesFromFirestore(idToken, uid),
      ]);
      res.json({
        memoryEnabled: settings.memoryEnabled,
        updatedAt: settings.updatedAt,
        memories,
      });
    } catch (err) {
      sendRouteError(res, err, 'Failed to load Smart Memory.');
    }
  });

  app.patch('/api/memories/settings', authenticate, requireVerifiedToken, async (req, res) => {
    const parsed = z.object({ memoryEnabled: z.boolean() }).safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'memoryEnabled boolean is required.' });
      return;
    }

    try {
      const saved = await saveUserMemorySettingsInFirestore(
        req.authUser!.idToken!,
        req.authUser!.uid,
        parsed.data.memoryEnabled
      );
      res.json(saved);
    } catch (err) {
      sendRouteError(res, err, 'Failed to update Smart Memory settings.');
    }
  });

  app.post('/api/memories', authenticate, requireVerifiedToken, async (req, res) => {
    const parsed = z
      .object({
        content: z.string().min(2).max(500),
        category: MEMORY_CATEGORY_ENUM.optional(),
      })
      .safeParse(req.body);

    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Memory content must be 2 to 500 characters.',
      });
      return;
    }

    const normalized = normalizeMemoryText(parsed.data.content);
    if (normalized.length < 2) {
      res.status(400).json({ error: 'Memory content cannot be empty.' });
      return;
    }

    const sensitivity = containsSensitiveMemoryData(normalized);
    if (sensitivity.sensitive) {
      res.status(400).json({
        error:
          'Sensitive credentials, API keys, tokens, or private payment/ID numbers cannot be saved to Smart Memory.',
      });
      return;
    }

    const idToken = req.authUser!.idToken!;
    const uid = req.authUser!.uid;

    try {
      const existing = await listUserMemoriesFromFirestore(idToken, uid);
      const nextTokens = tokenizeText(normalized);
      const hasDuplicate = existing.some((item) => {
        if (item.content.toLowerCase() === normalized.toLowerCase()) return true;
        if (nextTokens.length === 0) return false;
        const itemTokens = tokenizeText(item.content);
        if (itemTokens.length === 0) return false;
        const setA = new Set(nextTokens);
        const setB = new Set(itemTokens);
        let overlap = 0;
        for (const t of setA) {
          if (setB.has(t)) overlap++;
        }
        const union = setA.size + setB.size - overlap;
        return union > 0 && overlap / union >= 0.85;
      });

      if (hasDuplicate) {
        res.status(409).json({ error: 'A matching memory already exists in your Smart Memory.' });
        return;
      }

      const category: MemoryCategory = parsed.data.category ?? 'fact';
      const memory = await createUserMemoryInFirestore(idToken, uid, {
        content: normalized,
        category,
        source: 'manual',
        keywords: extractMemoryKeywords(normalized),
      });
      res.status(201).json({ memory });
    } catch (err) {
      sendRouteError(res, err, 'Failed to save memory.');
    }
  });

  app.patch('/api/memories/:id', authenticate, requireVerifiedToken, async (req, res) => {
    const parsed = z
      .object({
        content: z.string().min(2).max(500).optional(),
        category: MEMORY_CATEGORY_ENUM.optional(),
      })
      .safeParse(req.body);

    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Invalid memory update payload.',
      });
      return;
    }

    if (parsed.data.content === undefined && parsed.data.category === undefined) {
      res.status(400).json({ error: 'Provide content or category to update.' });
      return;
    }

    let normalized: string | undefined;
    if (parsed.data.content !== undefined) {
      normalized = normalizeMemoryText(parsed.data.content);
      if (normalized.length < 2) {
        res.status(400).json({ error: 'Memory content cannot be empty.' });
        return;
      }
      const sensitivity = containsSensitiveMemoryData(normalized);
      if (sensitivity.sensitive) {
        res.status(400).json({
          error:
            'Sensitive credentials, API keys, tokens, or private payment/ID numbers cannot be saved to Smart Memory.',
        });
        return;
      }
    }

    try {
      const updated = await updateUserMemoryInFirestore(
        req.authUser!.idToken!,
        req.authUser!.uid,
        req.params.id,
        {
          ...(normalized !== undefined
            ? { content: normalized, keywords: extractMemoryKeywords(normalized) }
            : {}),
          ...(parsed.data.category ? { category: parsed.data.category } : {}),
          source: 'manual',
        }
      );
      if (!updated) {
        res.status(404).json({ error: 'Memory not found.' });
        return;
      }
      res.json({ memory: updated });
    } catch (err) {
      sendRouteError(res, err, 'Failed to update memory.');
    }
  });

  app.delete('/api/memories/:id', authenticate, requireVerifiedToken, async (req, res) => {
    try {
      const deleted = await deleteUserMemoryInFirestore(
        req.authUser!.idToken!,
        req.authUser!.uid,
        req.params.id
      );
      if (!deleted) {
        res.status(404).json({ error: 'Memory not found.' });
        return;
      }
      res.json({ ok: true });
    } catch (err) {
      sendRouteError(res, err, 'Failed to delete memory.');
    }
  });

  app.delete('/api/memories', authenticate, requireVerifiedToken, async (req, res) => {
    try {
      const deleted = await clearAllUserMemoriesInFirestore(
        req.authUser!.idToken!,
        req.authUser!.uid
      );
      res.json({ ok: true, deleted });
    } catch (err) {
      sendRouteError(res, err, 'Failed to clear Smart Memory.');
    }
  });

  // ---------------------------------------------------------------------------
  // Streaming Chat Proxy to Local Open-Source Model Server (Zero Fake AI!)
  // ---------------------------------------------------------------------------
  const attachmentSchema = z.object({
    id: z.string().max(80),
    name: z.string().min(1).max(160),
    mimeType: z.string().max(120),
    size: z.number().int().min(0).max(2 * 1024 * 1024),
    kind: z.enum(['text', 'image']),
    content: z.string().max(2 * 1024 * 1024),
  });

  const chatStreamSchema = z.object({
    conversationId: z.string().min(1).max(80),
    message: z.string().max(40000),
    mode: MODE_ENUM.optional(),
    ragEnabled: z.boolean().optional(),
    ragDomain: z.union([DOMAIN_ENUM, z.literal('all')]).optional(),
    attachments: z.array(attachmentSchema).max(5).optional(),
    regenerate: z.boolean().optional(),
  });

  app.post('/api/chat/stream', authenticate, requireVerifiedToken, async (req, res) => {
    const idToken = req.authUser!.idToken!;
    const uid = req.authUser!.uid;
    const { engine: config, security } = await resolveSystemConfig(idToken);

    if (security.maintenanceMode && !req.authUser!.isSuperAdmin) {
      res.status(503).json({
        error: 'CBBOSS AI is currently in maintenance mode. Please try again shortly.',
      });
      return;
    }

    const rate = checkUserRateLimit(`chat:${uid}`, security.rateLimitPerMinute);
    if (!rate.allowed) {
      res.status(429).json({
        error: `Rate limit exceeded (${rate.limit} requests/min). Please wait ${rate.retryAfterSec}s before sending another prompt.`,
      });
      return;
    }

    const parsed = chatStreamSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid chat request.' });
      return;
    }

    const {
      conversationId,
      message,
      mode: reqMode,
      ragEnabled: reqRag,
      ragDomain,
      attachments = [],
      regenerate = false,
    } = parsed.data;

    for (const att of attachments) {
      const check = validateChatAttachment(att);
      if (!check.ok) {
        res.status(400).json({ error: check.error });
        return;
      }
    }

    let conv: Awaited<ReturnType<typeof getUserConversationFromFirestore>> = null;
    let memorySettings: Awaited<ReturnType<typeof getUserMemorySettingsFromFirestore>> = {
      memoryEnabled: true,
      updatedAt: '',
    };
    let allUserMemories: UserMemory[] = [];

    try {
      const [loadedConv, loadedMemSettings, loadedMemories] = await Promise.all([
        getUserConversationFromFirestore(idToken, uid, conversationId),
        getUserMemorySettingsFromFirestore(idToken, uid).catch(() => ({
          memoryEnabled: true,
          updatedAt: '',
        })),
        listUserMemoriesFromFirestore(idToken, uid).catch(() => [] as UserMemory[]),
      ]);
      conv = loadedConv;
      memorySettings = loadedMemSettings;
      allUserMemories = loadedMemories;
    } catch (err) {
      const isQuota =
        err instanceof FirestoreRestError &&
        (err.status === 429 || err.firestoreStatus === 'RESOURCE_EXHAUSTED');
      res.status(isQuota ? 503 : 500).json({
        error: isQuota
          ? 'Firestore quota exceeded while loading conversation. Please try again shortly.'
          : err instanceof Error
            ? err.message
            : 'Failed to load conversation.',
        code: err instanceof FirestoreRestError ? err.code : 'firestore/read-failed',
      });
      return;
    }

    if (!conv) {
      res.status(404).json({ error: 'Conversation not found.' });
      return;
    }

    const activeMode: AssistantMode = reqMode ?? conv.mode;
    const activeRag: boolean = typeof reqRag === 'boolean' ? reqRag : conv.ragEnabled;
    conv.mode = activeMode;
    conv.ragEnabled = activeRag;

    const now = new Date().toISOString();
    let effectivePrompt = message.trim();

    if (regenerate) {
      const removedIds: string[] = [];
      while (
        conv.messages.length > 0 &&
        conv.messages[conv.messages.length - 1].role !== 'user'
      ) {
        const popped = conv.messages.pop();
        if (popped) removedIds.push(popped.id);
      }
      const lastUser = conv.messages[conv.messages.length - 1];
      if (!lastUser) {
        res.status(400).json({ error: 'No user message available to regenerate.' });
        return;
      }
      if (removedIds.length > 0) {
        await deleteConversationMessagesFromFirestore(idToken, conversationId, removedIds).catch(() => {});
      }
      effectivePrompt = lastUser.content;
    } else {
      if (!effectivePrompt && attachments.length === 0) {
        res.status(400).json({ error: 'Message cannot be empty.' });
        return;
      }
      const userMsg: ChatMessage = {
        id: `msg_${crypto.randomUUID().slice(0, 12)}`,
        role: 'user',
        content: effectivePrompt,
        createdAt: now,
        mode: activeMode,
        attachments: attachments.length > 0 ? attachments : undefined,
      };
      conv.messages.push(userMsg);
      if (
        conv.messages.filter((m) => m.role === 'user').length === 1 &&
        conv.title === 'New Conversation'
      ) {
        conv.title = deriveTitle(effectivePrompt || attachments[0]?.name || 'New Conversation');
      }
      try {
        await appendConversationMessageInFirestore(idToken, uid, conversationId, userMsg, {
          title: conv.title,
          mode: activeMode,
          ragEnabled: activeRag,
          messageCount: conv.messages.length,
        });
      } catch (err) {
        const isQuota =
          err instanceof FirestoreRestError &&
          (err.status === 429 || err.firestoreStatus === 'RESOURCE_EXHAUSTED');
        res.status(isQuota ? 503 : 500).json({
          error: isQuota
            ? 'Firestore quota exceeded while saving your message. Please try again shortly.'
            : err instanceof Error
              ? err.message
              : 'Failed to save message.',
          code: err instanceof FirestoreRestError ? err.code : 'firestore/write-failed',
        });
        return;
      }
    }

    // Prepare SSE stream
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();
    res.write(': stream-open\n\n');

    const sendEvent = (event: string, data: unknown) => {
      if (res.writableEnded || res.destroyed) return;
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    // Run real local RAG retrieval
    const domainFilter: KnowledgeDomain | 'all' =
      ragDomain ?? (activeMode === 'roblox' ? 'all' : 'all');
    const retrievedChunks = activeRag
      ? retrieveKnowledge(storage.getKnowledgeDocs(), effectivePrompt, {
          topK: config.ragTopK,
          domain: domainFilter,
        })
      : [];

    sendEvent('retrieval', { chunks: retrievedChunks });

    // Retrieve only relevant Smart Memory entries for this user
    const recalledMemories =
      memorySettings.memoryEnabled && allUserMemories.length > 0
        ? retrieveRelevantMemories(allUserMemories, effectivePrompt, {
            mode: activeMode,
            topK: 5,
          })
        : [];

    sendEvent('memory', {
      memoryEnabled: memorySettings.memoryEnabled,
      recalled: recalledMemories.map((m) => ({
        id: m.id,
        category: m.category,
        content: m.content,
      })),
    });

    // Assemble system + memory + attachment + RAG prompt
    const systemParts: string[] = [
      buildModeSystemInstruction(config.systemPrompt, activeMode),
    ];
    const memoryBlock = formatMemoryContextBlock(recalledMemories);
    if (memoryBlock) {
      systemParts.push(memoryBlock);
    }
    if (retrievedChunks.length > 0) {
      systemParts.push(formatRagContextBlock(retrievedChunks));
    }

    const inferenceMessages: InferenceMessage[] = [
      { role: 'system', content: systemParts.join('\n\n') },
    ];

    const historySlice = conv.messages
      .filter((m) => m.role === 'user' || m.role === 'assistant')
      .slice(-20);

    for (const m of historySlice) {
      let text = m.content;
      if (m.role === 'user' && m.attachments && m.attachments.length > 0) {
        const attBlocks = m.attachments.map((att) =>
          att.kind === 'text'
            ? `\n\n[Attached file: ${att.name}]\n\`\`\`\n${att.content.slice(0, 12000)}\n\`\`\``
            : `\n\n[Attached image: ${att.name} (${att.mimeType}, ${Math.round(att.size / 1024)} KB)]`
        );
        text += attBlocks.join('');
      }
      inferenceMessages.push({
        role: m.role === 'assistant' ? 'assistant' : 'user',
        content: text,
      });
    }

    const promptPreview = inferenceMessages
      .map((m) => `[${m.role.toUpperCase()}]\n${m.content.slice(0, 800)}${m.content.length > 800 ? '\n...(truncated in preview)' : ''}`)
      .join('\n\n---\n\n');

    const isConfigured =
      config.adapter !== 'unconfigured' &&
      Boolean(config.endpoint.trim()) &&
      (config.adapter === 'custom' || Boolean(config.modelName.trim()));

    if (!isConfigured) {
      const noticeMsg: ChatMessage = {
        id: `msg_${crypto.randomUUID().slice(0, 12)}`,
        role: 'system_notice',
        noticeCode: 'engine_unconfigured',
        content:
          'AI engine is not configured yet. Your message was saved to your persistent conversation history' +
          (retrievedChunks.length > 0
            ? ` and ${retrievedChunks.length} relevant knowledge base passage${retrievedChunks.length === 1 ? '' : 's'} were retrieved.`
            : '.') +
          ' An administrator must configure a model provider in the Admin Dashboard.',
        createdAt: new Date().toISOString(),
        mode: activeMode,
        adapter: config.adapter,
        retrievedChunks: retrievedChunks.length > 0 ? retrievedChunks : undefined,
        assembledPromptPreview: promptPreview,
      };
      conv.messages.push(noticeMsg);
      await appendConversationMessageInFirestore(idToken, uid, conversationId, noticeMsg, {
        messageCount: conv.messages.length,
      }).catch(() => {});

      sendEvent('notice', { message: noticeMsg });
      sendEvent('done', { conversation: conv });
      res.end();
      return;
    }

    const secretSpec = getAdapterSecretSpec(config.adapter);
    const hasSecret = Boolean(resolveAdapterApiKey(config.adapter));
    if (secretSpec.requiresApiKey && !hasSecret) {
      const adapterInfo = getModelAdapter(config.adapter);
      const noticeMsg: ChatMessage = {
        id: `msg_${crypto.randomUUID().slice(0, 12)}`,
        role: 'system_notice',
        noticeCode: 'engine_auth_required',
        content:
          `Engine is configured for ${adapterInfo.label} (${config.modelName}), ` +
          `but the server secret \`${secretSpec.envVarName}\` is not configured on the backend yet.`,
        createdAt: new Date().toISOString(),
        mode: activeMode,
        adapter: config.adapter,
        modelName: config.modelName,
        retrievedChunks: retrievedChunks.length > 0 ? retrievedChunks : undefined,
        assembledPromptPreview: promptPreview,
      };
      conv.messages.push(noticeMsg);
      await appendConversationMessageInFirestore(idToken, uid, conversationId, noticeMsg, {
        messageCount: conv.messages.length,
      }).catch(() => {});

      sendEvent('notice', { message: noticeMsg });
      sendEvent('done', { conversation: conv });
      res.end();
      return;
    }

    const CHAT_STREAM_MAX_BUDGET_MS = 110_000;
    const POST_STREAM_PERSIST_TIMEOUT_MS = 8500;
    const streamStartedAt = Date.now();
    const abortController = new AbortController();
    let clientDisconnected = false;
    let budgetExceeded = false;

    const withPersistTimeout = <T,>(promise: Promise<T>): Promise<T | null> =>
      Promise.race([
        promise,
        new Promise<null>((resolve) =>
          setTimeout(() => resolve(null), POST_STREAM_PERSIST_TIMEOUT_MS)
        ),
      ]).catch(() => null);

    req.on('aborted', () => {
      clientDisconnected = true;
      abortController.abort();
    });
    res.on('close', () => {
      if (!res.writableEnded) {
        clientDisconnected = true;
        abortController.abort();
      }
    });

    const deadlineTimer = setTimeout(() => {
      budgetExceeded = true;
      abortController.abort();
    }, CHAT_STREAM_MAX_BUDGET_MS);

    const adapter = getModelAdapter(config.adapter);
    let accumulated = '';
    let usedAdapter = config.adapter;
    let usedModelName = config.modelName || 'cbboss-default';
    let fallbackUsed = false;
    let fallbackReason: string | undefined;
    const requestStarted = Date.now();
    const keepaliveTimer = setInterval(() => {
      if (!res.writableEnded && !res.destroyed) {
        res.write(': keepalive\n\n');
      }
    }, 5000);

    try {
      const boundedConfig: EngineConfigStored = {
        ...config,
        timeoutMs: Math.min(Math.max(config.timeoutMs, 15000), 90000),
      };

      const inferenceResult = await runInferenceWithFallback(boundedConfig, {
        messages: inferenceMessages,
        stream: true,
        signal: abortController.signal,
        onFallback: (info) => {
          usedAdapter = info.toAdapter;
          usedModelName = info.toModelName;
          fallbackUsed = true;
          fallbackReason = info.reason;
          sendEvent('provider', {
            adapter: info.toAdapter,
            modelName: info.toModelName,
            fallbackUsed: true,
            reason: info.reason,
          });
        },
        onToken: (token) => {
          accumulated += token;
          sendEvent('token', { token });
        },
      });

      usedAdapter = inferenceResult.activeAdapter;
      usedModelName = inferenceResult.activeModelName;
      fallbackUsed = inferenceResult.fallbackUsed;
      fallbackReason = inferenceResult.fallbackReason;

      if (!accumulated.trim()) {
        throw new Error(
          `${adapter.label} returned an empty response for "${usedModelName}".`
        );
      }

      let codeVerification: MessageCodeVerification | undefined;
      if (config.autoVerifyCode && accumulated.includes('```')) {
        const workspacePaths = storage.getWorkspaceFiles().map((f) => f.path);
        const runVerification = (md: string) => {
          const blocks = extractMarkdownCodeBlocks(md);
          return blocks.map((b, i) => {
            const analysis = analyzeCode({
              code: b.code,
              language: b.language,
              workspacePaths,
            });
            return {
              index: i + 1,
              language: analysis.language,
              analyzerEngine: analysis.analyzerEngine,
              executedAtRuntime: analysis.executedAtRuntime,
              errors: analysis.summary.errors,
              warnings: analysis.summary.warnings,
              info: analysis.summary.info,
              topFindings: analysis.findings.slice(0, 6),
              limitations: analysis.limitations,
            };
          });
        };

        let results = runVerification(accumulated);
        const isHardSyntaxError = (rule: string) =>
          /^(syntax-|lua-|esbuild-syntax|py-mixed-indent|py-missing-colon|html-mismatched-tag|html-unclosed-tag|json-parse-error|java-class-filename-mismatch)/.test(
            rule
          );

        const initialErrors = results.reduce((sum, r) => sum + r.errors, 0);
        const blockingSyntaxErrors = results.reduce(
          (sum, r) =>
            sum + r.topFindings.filter((f) => f.severity === 'error' && isHardSyntaxError(f.rule)).length,
          0
        );
        let repairAttempted = false;
        let repairedAutomatically = false;
        const remainingBudgetMs = CHAT_STREAM_MAX_BUDGET_MS - (Date.now() - streamStartedAt);

        if (
          blockingSyntaxErrors > 0 &&
          config.autoRepairPass &&
          !abortController.signal.aborted &&
          remainingBudgetMs > 28_000
        ) {
          repairAttempted = true;
          const errorReport = results
            .filter((r) => r.errors > 0)
            .map(
              (r) =>
                `Block #${r.index} (${r.language}, ${r.analyzerEngine}):\n` +
                r.topFindings
                  .filter((f) => f.severity === 'error')
                  .map((f) => `  - Line ${f.line} [${f.rule}]: ${f.message} -> ${f.recommendation}`)
                  .join('\n')
            )
            .join('\n\n');

          sendEvent('repair_start', {
            errorCount: blockingSyntaxErrors,
            message: `Detected ${blockingSyntaxErrors} syntax issue${blockingSyntaxErrors === 1 ? '' : 's'}. Running automatic review & correction pass...`,
          });

          let repairedText = '';
          try {
            const repairConfig: EngineConfigStored =
              usedAdapter === 'groq_free'
                ? {
                    ...config,
                    adapter: 'groq_free',
                    endpoint: 'https://api.groq.com/openai/v1',
                    modelName: usedModelName,
                    timeoutMs: Math.min(20_000, remainingBudgetMs - 10_000),
                  }
                : {
                    ...config,
                    timeoutMs: Math.min(20_000, remainingBudgetMs - 10_000),
                  };

            const repairResult = await runInferenceWithFallback(repairConfig, {
              messages: [
                ...inferenceMessages,
                { role: 'assistant', content: accumulated },
                {
                  role: 'user',
                  content: `Automated CBBOSS static code review found syntax errors in your previous response:\n\n${errorReport}\n\nFix those syntax errors and return the complete, corrected scripts and explanation.`,
                },
              ],
              stream: true,
              signal: abortController.signal,
              onToken: (token) => {
                repairedText += token;
                sendEvent('token', { token });
              },
            });

            if (repairResult.fallbackUsed) {
              usedAdapter = repairResult.activeAdapter;
              usedModelName = repairResult.activeModelName;
              fallbackUsed = true;
              fallbackReason = repairResult.fallbackReason;
            }

            if (repairedText.trim().length > 0 && repairedText.includes('```')) {
              accumulated = repairedText;
              const afterResults = runVerification(accumulated);
              const afterErrors = afterResults.reduce((sum, r) => sum + r.errors, 0);
              repairedAutomatically = afterErrors < initialErrors;
              results = afterResults;
            }
          } catch (repairErr) {
            if (abortController.signal.aborted) {
              throw repairErr;
            }
          }
        }

        if (results.length > 0) {
          codeVerification = {
            blocksChecked: results.length,
            repairedAutomatically,
            repairAttempted,
            results,
          };
          sendEvent('verification', { verification: codeVerification });
        }
      }

      const assistantMsg: ChatMessage = {
        id: `msg_${crypto.randomUUID().slice(0, 12)}`,
        role: 'assistant',
        content: accumulated || '(The connected model server returned an empty response.)',
        createdAt: new Date().toISOString(),
        mode: activeMode,
        adapter: usedAdapter,
        modelName: usedModelName || 'cbboss-default',
        retrievedChunks: retrievedChunks.length > 0 ? retrievedChunks : undefined,
        codeVerification,
      };
      conv.messages.push(assistantMsg);

      const memoryCandidates =
        !regenerate && memorySettings.memoryEnabled
          ? extractCandidateMemories(effectivePrompt, accumulated, allUserMemories)
          : [];

      const persistResult = await withPersistTimeout(
        Promise.allSettled([
          appendConversationMessageInFirestore(idToken, uid, conversationId, assistantMsg, {
            messageCount: conv.messages.length,
          }),
          recordAiUsageInFirestore(idToken, {
            userId: uid,
            userEmail: req.authUser!.email,
            adapter: usedAdapter,
            modelName: usedModelName || 'cbboss-default',
            mode: activeMode,
            success: true,
            latencyMs: Date.now() - requestStarted,
          }),
          ...memoryCandidates.map((cand) =>
            createUserMemoryInFirestore(idToken, uid, {
              content: cand.content,
              category: cand.category,
              source: 'auto',
              keywords: cand.keywords,
            })
          ),
        ])
      );

      const savedMemories: UserMemory[] = [];
      if (Array.isArray(persistResult)) {
        const memoryWriteResults = persistResult.slice(2);
        for (const item of memoryWriteResults) {
          if (item.status === 'fulfilled' && item.value && typeof item.value === 'object' && 'id' in item.value) {
            savedMemories.push(item.value as UserMemory);
          }
        }
      }

      sendEvent('done', {
        message: assistantMsg,
        conversation: conv,
        savedMemories,
        provider: {
          adapter: usedAdapter,
          modelName: usedModelName,
          fallbackUsed,
          reason: fallbackReason,
        },
      });
    } catch (err) {
      if (abortController.signal.aborted && clientDisconnected && !budgetExceeded) {
        if (accumulated.trim().length > 0) {
          const partialMsg: ChatMessage = {
            id: `msg_${crypto.randomUUID().slice(0, 12)}`,
            role: 'assistant',
            content: `${accumulated}\n\n*(Generation stopped)*`,
            createdAt: new Date().toISOString(),
            mode: activeMode,
            adapter: usedAdapter,
            modelName: usedModelName,
            retrievedChunks: retrievedChunks.length > 0 ? retrievedChunks : undefined,
          };
          conv.messages.push(partialMsg);
          await withPersistTimeout(
            appendConversationMessageInFirestore(idToken, uid, conversationId, partialMsg, {
              messageCount: conv.messages.length,
            })
          );
        }
        return;
      }

      const rawDetail = budgetExceeded
        ? `Upstream model "${usedModelName || adapter.label}" exceeded the 110s server streaming deadline and was stopped cleanly.`
        : err instanceof Error
          ? err.message
          : 'Model server request failed.';
      const detail = rawDetail;

      const noticeCode: ChatMessage['noticeCode'] =
        /rejected authentication|HTTP 401|HTTP 403/i.test(detail)
          ? 'engine_auth_required'
          : /ECONNREFUSED|ENOTFOUND|Failed to reach|Unable to reach/i.test(detail)
            ? 'engine_unreachable'
            : 'engine_error';

      const noticeMsg: ChatMessage = {
        id: `msg_${crypto.randomUUID().slice(0, 12)}`,
        role: 'system_notice',
        noticeCode,
        content:
          noticeCode === 'engine_unreachable'
            ? `Could not reach the configured ${adapter.label} server at ${config.endpoint}. Detail: ${detail}`
            : detail,
        createdAt: new Date().toISOString(),
        mode: activeMode,
        adapter: usedAdapter,
        modelName: usedModelName,
        retrievedChunks: retrievedChunks.length > 0 ? retrievedChunks : undefined,
        assembledPromptPreview: promptPreview,
      };
      conv.messages.push(noticeMsg);

      await withPersistTimeout(
        Promise.allSettled([
          appendConversationMessageInFirestore(idToken, uid, conversationId, noticeMsg, {
            messageCount: conv.messages.length,
          }),
          recordAiUsageInFirestore(idToken, {
            userId: uid,
            userEmail: req.authUser!.email,
            adapter: usedAdapter,
            modelName: usedModelName || 'cbboss-default',
            mode: activeMode,
            success: false,
            latencyMs: Date.now() - requestStarted,
          }),
        ])
      );

      sendEvent('notice', { message: noticeMsg });
      sendEvent('done', { conversation: conv });
    } finally {
      clearInterval(keepaliveTimer);
      clearTimeout(deadlineTimer);
      if (!res.writableEnded) {
        res.end();
      }
    }
  });

  // Non-Streaming Chat Completion Endpoint (with identical Auth, Memory, RAG & OpenRouter->Groq fallback)
  app.post('/api/chat/complete', authenticate, requireVerifiedToken, async (req, res) => {
    const idToken = req.authUser!.idToken!;
    const uid = req.authUser!.uid;
    const { engine: config, security } = await resolveSystemConfig(idToken);

    if (security.maintenanceMode && !req.authUser!.isSuperAdmin) {
      res.status(503).json({
        error: 'CBBOSS AI is currently in maintenance mode. Please try again shortly.',
      });
      return;
    }

    const rate = checkUserRateLimit(`chat:${uid}`, security.rateLimitPerMinute);
    if (!rate.allowed) {
      res.status(429).json({
        error: `Rate limit exceeded (${rate.limit} requests/min). Please wait ${rate.retryAfterSec}s before sending another prompt.`,
      });
      return;
    }

    const parsed = chatStreamSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid chat request.' });
      return;
    }

    const {
      conversationId,
      message,
      mode: reqMode,
      ragEnabled: reqRag,
      ragDomain,
      attachments = [],
    } = parsed.data;

    for (const att of attachments) {
      const check = validateChatAttachment(att);
      if (!check.ok) {
        res.status(400).json({ error: check.error });
        return;
      }
    }

    const effectivePrompt = message.trim();
    if (!effectivePrompt && attachments.length === 0) {
      res.status(400).json({ error: 'Message cannot be empty.' });
      return;
    }

    try {
      const [conv, memorySettings, allUserMemories] = await Promise.all([
        getUserConversationFromFirestore(idToken, uid, conversationId),
        getUserMemorySettingsFromFirestore(idToken, uid).catch(() => ({
          memoryEnabled: true,
          updatedAt: '',
        })),
        listUserMemoriesFromFirestore(idToken, uid).catch(() => [] as UserMemory[]),
      ]);

      if (!conv) {
        res.status(404).json({ error: 'Conversation not found.' });
        return;
      }

      const activeMode: AssistantMode = reqMode ?? conv.mode;
      const activeRag: boolean = typeof reqRag === 'boolean' ? reqRag : conv.ragEnabled;
      const userMsg: ChatMessage = {
        id: `msg_${crypto.randomUUID().slice(0, 12)}`,
        role: 'user',
        content: effectivePrompt,
        createdAt: new Date().toISOString(),
        mode: activeMode,
        attachments: attachments.length > 0 ? attachments : undefined,
      };
      conv.messages.push(userMsg);
      if (
        conv.messages.filter((m) => m.role === 'user').length === 1 &&
        conv.title === 'New Conversation'
      ) {
        conv.title = deriveTitle(effectivePrompt || attachments[0]?.name || 'New Conversation');
      }
      await appendConversationMessageInFirestore(idToken, uid, conversationId, userMsg, {
        title: conv.title,
        mode: activeMode,
        ragEnabled: activeRag,
        messageCount: conv.messages.length,
      });

      const retrievedChunks = activeRag
        ? retrieveKnowledge(storage.getKnowledgeDocs(), effectivePrompt, {
            topK: config.ragTopK,
            domain: ragDomain ?? 'all',
          })
        : [];
      const recalledMemories =
        memorySettings.memoryEnabled && allUserMemories.length > 0
          ? retrieveRelevantMemories(allUserMemories, effectivePrompt, {
              mode: activeMode,
              topK: 5,
            })
          : [];

      const systemParts: string[] = [
        buildModeSystemInstruction(config.systemPrompt, activeMode),
      ];
      const memoryBlock = formatMemoryContextBlock(recalledMemories);
      if (memoryBlock) systemParts.push(memoryBlock);
      if (retrievedChunks.length > 0) systemParts.push(formatRagContextBlock(retrievedChunks));

      const inferenceMessages: InferenceMessage[] = [
        { role: 'system', content: systemParts.join('\n\n') },
        ...conv.messages
          .filter((m) => m.role === 'user' || m.role === 'assistant')
          .slice(-20)
          .map((m) => ({
            role: (m.role === 'assistant' ? 'assistant' : 'user') as 'assistant' | 'user',
            content: m.content,
          })),
      ];

      const requestStarted = Date.now();
      const boundedConfig: EngineConfigStored = {
        ...config,
        timeoutMs: Math.min(Math.max(config.timeoutMs, 15000), 90000),
      };

      const result = await runInferenceWithFallback(boundedConfig, {
        messages: inferenceMessages,
        stream: false,
      });

      const assistantMsg: ChatMessage = {
        id: `msg_${crypto.randomUUID().slice(0, 12)}`,
        role: 'assistant',
        content: result.text,
        createdAt: new Date().toISOString(),
        mode: activeMode,
        adapter: result.activeAdapter,
        modelName: result.activeModelName,
        retrievedChunks: retrievedChunks.length > 0 ? retrievedChunks : undefined,
      };
      conv.messages.push(assistantMsg);

      const memoryCandidates = memorySettings.memoryEnabled
        ? extractCandidateMemories(effectivePrompt, result.text, allUserMemories)
        : [];

      await Promise.allSettled([
        appendConversationMessageInFirestore(idToken, uid, conversationId, assistantMsg, {
          messageCount: conv.messages.length,
        }),
        recordAiUsageInFirestore(idToken, {
          userId: uid,
          userEmail: req.authUser!.email,
          adapter: result.activeAdapter,
          modelName: result.activeModelName,
          mode: activeMode,
          success: true,
          latencyMs: Date.now() - requestStarted,
        }),
        ...memoryCandidates.map((cand) =>
          createUserMemoryInFirestore(idToken, uid, {
            content: cand.content,
            category: cand.category,
            source: 'auto',
            keywords: cand.keywords,
          })
        ),
      ]);

      res.json({
        message: assistantMsg,
        conversation: conv,
        provider: {
          adapter: result.activeAdapter,
          modelName: result.activeModelName,
          fallbackUsed: result.fallbackUsed,
          reason: result.fallbackReason,
        },
      });
    } catch (err) {
      sendRouteError(res, err, 'Failed to generate completion.');
    }
  });

  // ---------------------------------------------------------------------------
  // Custom Knowledge Base & Retrieval (RAG) Routes (Authenticated Users)
  // ---------------------------------------------------------------------------
  app.use('/api/knowledge', authenticate, requireVerifiedToken);
  app.get('/api/knowledge', (req, res) => {
    const domain = typeof req.query.domain === 'string' ? req.query.domain : 'all';
    const docs = storage.getKnowledgeDocs();
    const filtered = domain === 'all' ? docs : docs.filter((d) => d.domain === domain);
    res.json({
      documents: filtered,
      totalChunks: docs.reduce((sum, d) => sum + d.chunkCount, 0),
    });
  });

  app.post('/api/knowledge', (req, res) => {
    const parsed = z
      .object({
        title: z.string().min(1).max(160),
        domain: DOMAIN_ENUM,
        tags: z.array(z.string().max(40)).max(15).optional(),
        content: z.string().min(1),
        source: z.enum(['user', 'upload']).optional(),
        filename: z.string().max(160).optional(),
      })
      .safeParse(req.body);

    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid knowledge document.' });
      return;
    }

    const { title, domain, tags = [], content, source = 'user', filename } = parsed.data;
    const uploadCheck = validateKnowledgeUpload(filename || `${title}.md`, content);
    if (!uploadCheck.ok) {
      res.status(400).json({ error: uploadCheck.error });
      return;
    }

    const now = new Date().toISOString();
    const doc: KnowledgeDocument = {
      id: `kb_${crypto.randomUUID().slice(0, 10)}`,
      title: title.trim(),
      domain,
      source,
      tags: tags.map((t) => t.trim()).filter(Boolean),
      content,
      chunkCount: 0,
      charCount: content.length,
      createdAt: now,
      updatedAt: now,
    };
    doc.chunkCount = countDocumentChunks(doc);

    const all = storage.getKnowledgeDocs();
    all.unshift(doc);
    storage.saveKnowledgeDocs(all);
    res.status(201).json({ document: doc });
  });

  app.delete('/api/knowledge/:id', (req, res) => {
    const all = storage.getKnowledgeDocs();
    const next = all.filter((d) => d.id !== req.params.id);
    if (next.length === all.length) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }
    storage.saveKnowledgeDocs(next);
    res.json({ ok: true });
  });

  app.post('/api/knowledge/reset-builtin', (_req, res) => {
    const existing = storage.getKnowledgeDocs().filter((d) => d.source !== 'builtin');
    const now = new Date().toISOString();
    const restored: KnowledgeDocument[] = BUILTIN_KNOWLEDGE_DOCS.map((item) => {
      const draft: KnowledgeDocument = {
        id: item.id,
        title: item.title,
        domain: item.domain,
        source: 'builtin',
        tags: item.tags,
        content: item.content,
        chunkCount: 0,
        charCount: item.content.length,
        createdAt: now,
        updatedAt: now,
      };
      draft.chunkCount = countDocumentChunks(draft);
      return draft;
    });
    const merged = [...existing, ...restored];
    storage.saveKnowledgeDocs(merged);
    res.json({ documents: merged });
  });

  app.post('/api/knowledge/search', (req, res) => {
    const parsed = z
      .object({
        query: z.string().min(1).max(1000),
        topK: z.number().int().min(1).max(12).optional(),
        domain: z.union([DOMAIN_ENUM, z.literal('all')]).optional(),
      })
      .safeParse(req.body);

    if (!parsed.success) {
      res.status(400).json({ error: 'Provide a search query.' });
      return;
    }

    const started = performance.now();
    const chunks = retrieveKnowledge(storage.getKnowledgeDocs(), parsed.data.query, {
      topK: parsed.data.topK ?? 5,
      domain: parsed.data.domain ?? 'all',
    });
    const elapsedMs = Number((performance.now() - started).toFixed(2));
    res.json({ chunks, elapsedMs, formattedContext: formatRagContextBlock(chunks) });
  });

  // ---------------------------------------------------------------------------
  // Programming Workspace Routes (Authenticated Users)
  // ---------------------------------------------------------------------------
  app.use('/api/workspace', authenticate, requireVerifiedToken);
  app.get('/api/workspace/files', (_req, res) => {
    const files = storage.getWorkspaceFiles().sort((a, b) => a.path.localeCompare(b.path));
    res.json({ files });
  });

  app.post('/api/workspace/files', (req, res) => {
    const parsed = z
      .object({
        path: z.string().min(1).max(180),
        content: z.string().max(2 * 1024 * 1024).default(''),
      })
      .safeParse(req.body);

    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid workspace file payload.' });
      return;
    }

    const pathCheck = sanitizeWorkspacePath(parsed.data.path);
    if (!pathCheck.ok || !pathCheck.normalized) {
      res.status(400).json({ error: pathCheck.error });
      return;
    }

    const all = storage.getWorkspaceFiles();
    const existingIdx = all.findIndex(
      (f) => f.path.toLowerCase() === pathCheck.normalized!.toLowerCase()
    );
    const now = new Date().toISOString();

    if (existingIdx !== -1) {
      all[existingIdx] = {
        ...all[existingIdx],
        path: pathCheck.normalized,
        language: detectLanguageFromPath(pathCheck.normalized),
        content: parsed.data.content,
        updatedAt: now,
      };
      storage.saveWorkspaceFiles(all);
      res.json({ file: all[existingIdx], overwritten: true });
      return;
    }

    const file: WorkspaceFile = {
      id: `ws_${crypto.randomUUID().slice(0, 10)}`,
      path: pathCheck.normalized,
      language: detectLanguageFromPath(pathCheck.normalized),
      content: parsed.data.content,
      updatedAt: now,
    };
    all.push(file);
    storage.saveWorkspaceFiles(all);
    res.status(201).json({ file });
  });

  app.put('/api/workspace/files/:id', (req, res) => {
    const parsed = z
      .object({
        path: z.string().min(1).max(180).optional(),
        content: z.string().max(2 * 1024 * 1024).optional(),
      })
      .safeParse(req.body);

    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid file update.' });
      return;
    }

    const all = storage.getWorkspaceFiles();
    const idx = all.findIndex((f) => f.id === req.params.id);
    if (idx === -1) {
      res.status(404).json({ error: 'Workspace file not found.' });
      return;
    }

    let nextPath = all[idx].path;
    if (parsed.data.path) {
      const check = sanitizeWorkspacePath(parsed.data.path);
      if (!check.ok || !check.normalized) {
        res.status(400).json({ error: check.error });
        return;
      }
      nextPath = check.normalized;
    }

    all[idx] = {
      ...all[idx],
      path: nextPath,
      language: detectLanguageFromPath(nextPath),
      content: typeof parsed.data.content === 'string' ? parsed.data.content : all[idx].content,
      updatedAt: new Date().toISOString(),
    };
    storage.saveWorkspaceFiles(all);
    res.json({ file: all[idx] });
  });

  app.delete('/api/workspace/files/:id', (req, res) => {
    const all = storage.getWorkspaceFiles();
    const next = all.filter((f) => f.id !== req.params.id);
    if (next.length === all.length) {
      res.status(404).json({ error: 'Workspace file not found.' });
      return;
    }
    storage.saveWorkspaceFiles(next);
    res.json({ ok: true });
  });

  // ---------------------------------------------------------------------------
  // Multi-Language Code Analysis, Safe Auto-Fix, TS Transpile & Scaffolds
  // ---------------------------------------------------------------------------
  app.use('/api/code', authenticate, requireVerifiedToken);
  app.post('/api/code/analyze', (req, res) => {
    const parsed = z
      .object({
        code: z.string().max(500000),
        language: z.string().max(40).optional(),
        filePath: z.string().max(180).optional(),
      })
      .safeParse(req.body);

    if (!parsed.success) {
      res.status(400).json({ error: 'Provide source code to analyze.' });
      return;
    }

    const workspacePaths = storage.getWorkspaceFiles().map((f) => f.path);
    const result = analyzeCode({
      code: parsed.data.code,
      language: parsed.data.language,
      filePath: parsed.data.filePath,
      workspacePaths,
    });
    res.json(result);
  });

  app.post('/api/code/autofix', (req, res) => {
    const parsed = z
      .object({
        code: z.string().max(500000),
        language: z.string().max(40).optional(),
        filePath: z.string().max(180).optional(),
      })
      .safeParse(req.body);

    if (!parsed.success) {
      res.status(400).json({ error: 'Provide source code to auto-fix.' });
      return;
    }

    const workspacePaths = storage.getWorkspaceFiles().map((f) => f.path);
    const result = applyDeterministicAutoFixes({
      code: parsed.data.code,
      language: parsed.data.language,
      filePath: parsed.data.filePath,
      workspacePaths,
    });
    res.json(result);
  });

  app.post('/api/code/transpile-ts', (req, res) => {
    const parsed = z.object({ code: z.string().max(500000) }).safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Provide TypeScript source code.' });
      return;
    }
    res.json(transpileTypeScriptToJs(parsed.data.code));
  });

  app.get('/api/workspace/scaffolds', (_req, res) => {
    res.json({ scaffolds: PROJECT_SCAFFOLDS });
  });

  app.post('/api/workspace/scaffolds/:id/import', (req, res) => {
    const scaffold = PROJECT_SCAFFOLDS.find((s) => s.id === req.params.id);
    if (!scaffold) {
      res.status(404).json({ error: 'Project scaffold not found.' });
      return;
    }

    const all = storage.getWorkspaceFiles();
    const now = new Date().toISOString();
    const imported: WorkspaceFile[] = [];

    for (const f of scaffold.files) {
      const check = sanitizeWorkspacePath(f.path);
      if (!check.ok || !check.normalized) continue;
      const lang = detectLanguageFromPath(check.normalized);
      const existingIdx = all.findIndex(
        (w) => w.path.toLowerCase() === check.normalized!.toLowerCase()
      );
      if (existingIdx !== -1) {
        all[existingIdx] = {
          ...all[existingIdx],
          content: f.content,
          language: lang,
          updatedAt: now,
        };
        imported.push(all[existingIdx]);
      } else {
        const created: WorkspaceFile = {
          id: `ws_${crypto.randomUUID().slice(0, 10)}`,
          path: check.normalized,
          language: lang,
          content: f.content,
          updatedAt: now,
        };
        all.push(created);
        imported.push(created);
      }
    }

    storage.saveWorkspaceFiles(all);
    res.json({ imported, totalWorkspaceFiles: all.length });
  });

  // ---------------------------------------------------------------------------
  // Roblox Studio Specialist Routes
  // ---------------------------------------------------------------------------
  app.use('/api/roblox', authenticate, requireVerifiedToken);
  app.get('/api/roblox/templates', (_req, res) => {
    res.json({ templates: ROBLOX_TEMPLATES });
  });

  app.post('/api/roblox/audit', (req, res) => {
    const parsed = z.object({ code: z.string().max(500000) }).safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Provide Luau source code to audit.' });
      return;
    }
    res.json(auditLuauCode(parsed.data.code));
  });

  app.post('/api/roblox/templates/:id/import', (req, res) => {
    const tpl = ROBLOX_TEMPLATES.find((t) => t.id === req.params.id);
    if (!tpl) {
      res.status(404).json({ error: 'Template not found.' });
      return;
    }

    const all = storage.getWorkspaceFiles();
    const now = new Date().toISOString();
    const imported: WorkspaceFile[] = [];

    for (const f of tpl.files) {
      const check = sanitizeWorkspacePath(f.path);
      if (!check.ok || !check.normalized) continue;
      const existingIdx = all.findIndex(
        (w) => w.path.toLowerCase() === check.normalized!.toLowerCase()
      );
      if (existingIdx !== -1) {
        all[existingIdx] = {
          ...all[existingIdx],
          content: f.content,
          language: 'luau',
          updatedAt: now,
        };
        imported.push(all[existingIdx]);
      } else {
        const created: WorkspaceFile = {
          id: `ws_${crypto.randomUUID().slice(0, 10)}`,
          path: check.normalized,
          language: 'luau',
          content: f.content,
          updatedAt: now,
        };
        all.push(created);
        imported.push(created);
      }
    }

    storage.saveWorkspaceFiles(all);
    res.json({ imported, totalWorkspaceFiles: all.length });
  });

  // ---------------------------------------------------------------------------
  // Future Training & Fine-Tuning Pipeline Routes
  // ---------------------------------------------------------------------------
  app.use('/api/training', authenticate, requireVerifiedToken);
  app.get('/api/training/state', (_req, res) => {
    const config = storage.getTrainingConfig();
    const samples = storage.getTrainingSamples();
    res.json({
      config,
      samples,
      scripts: {
        peftPython: generatePeftTrainingScript(config),
        axolotlYaml: generateAxolotlYaml(config),
        nativeServerPython: generateCustomServerBlueprint(`./checkpoints/${config.runName}`),
      },
    });
  });

  const trainingConfigSchema = z.object({
    runName: z.string().min(1).max(80).regex(/^[a-zA-Z0-9._-]+$/, 'Use letters, numbers, dots, underscores, or hyphens.'),
    baseModel: z.string().min(1).max(160),
    method: z.enum(['qlora', 'lora', 'full']),
    datasetFormat: z.enum(['chatml', 'alpaca', 'sharegpt']),
    loraR: z.number().int().min(4).max(256),
    loraAlpha: z.number().int().min(4).max(512),
    loraDropout: z.number().min(0).max(0.5),
    learningRate: z.number().positive().max(0.01),
    epochs: z.number().int().min(1).max(20),
    batchSize: z.number().int().min(1).max(128),
    gradientAccumulation: z.number().int().min(1).max(128),
    maxSeqLength: z.number().int().min(256).max(65536),
    quantization: z.enum(['4bit-nf4', '8bit', 'bf16']),
  });

  app.put('/api/training/config', (req, res) => {
    const parsed = trainingConfigSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid training configuration.' });
      return;
    }
    const next = { ...parsed.data, updatedAt: new Date().toISOString() };
    storage.saveTrainingConfig(next);
    res.json({
      config: next,
      scripts: {
        peftPython: generatePeftTrainingScript(next),
        axolotlYaml: generateAxolotlYaml(next),
        nativeServerPython: generateCustomServerBlueprint(`./checkpoints/${next.runName}`),
      },
    });
  });

  app.post('/api/training/samples', (req, res) => {
    const parsed = z
      .object({
        domain: DOMAIN_ENUM,
        system: z.string().max(2000).default('You are CBBOSS AI, an independent engineering assistant.'),
        instruction: z.string().min(1).max(16000),
        response: z.string().min(1).max(32000),
        verified: z.boolean().optional(),
      })
      .safeParse(req.body);

    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid training sample.' });
      return;
    }

    const sample: TrainingSample = {
      id: `ts_${crypto.randomUUID().slice(0, 10)}`,
      domain: parsed.data.domain,
      system: parsed.data.system.trim(),
      instruction: parsed.data.instruction.trim(),
      response: parsed.data.response.trim(),
      verified: parsed.data.verified ?? false,
      createdAt: new Date().toISOString(),
    };

    const all = storage.getTrainingSamples();
    all.unshift(sample);
    storage.saveTrainingSamples(all);
    res.status(201).json({ sample });
  });

  app.patch('/api/training/samples/:id', (req, res) => {
    const parsed = z
      .object({
        verified: z.boolean().optional(),
        instruction: z.string().min(1).max(16000).optional(),
        response: z.string().min(1).max(32000).optional(),
      })
      .safeParse(req.body);

    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid sample update.' });
      return;
    }

    const all = storage.getTrainingSamples();
    const idx = all.findIndex((s) => s.id === req.params.id);
    if (idx === -1) {
      res.status(404).json({ error: 'Sample not found.' });
      return;
    }
    all[idx] = { ...all[idx], ...parsed.data };
    storage.saveTrainingSamples(all);
    res.json({ sample: all[idx] });
  });

  app.delete('/api/training/samples/:id', (req, res) => {
    const all = storage.getTrainingSamples();
    const next = all.filter((s) => s.id !== req.params.id);
    if (next.length === all.length) {
      res.status(404).json({ error: 'Sample not found.' });
      return;
    }
    storage.saveTrainingSamples(next);
    res.json({ ok: true });
  });

  app.post('/api/training/validate-jsonl', (req, res) => {
    const parsed = z
      .object({
        text: z.string().max(2 * 1024 * 1024),
        format: z.enum(['chatml', 'alpaca', 'sharegpt']),
      })
      .safeParse(req.body);

    if (!parsed.success) {
      res.status(400).json({ error: 'Provide JSONL content and expected format.' });
      return;
    }
    res.json(validateJsonlText(parsed.data.text, parsed.data.format));
  });

  app.get('/api/training/export.jsonl', (req, res) => {
    const rawFormat = req.query.format;
    const format =
      rawFormat === 'alpaca' || rawFormat === 'sharegpt' || rawFormat === 'chatml'
        ? rawFormat
        : storage.getTrainingConfig().datasetFormat;
    const onlyVerified = req.query.verified === 'true';

    const samples = storage
      .getTrainingSamples()
      .filter((s) => (!onlyVerified ? true : s.verified));

    const body = exportSamplesToJsonl(samples, format);
    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="cbboss_dataset_${format}.jsonl"`);
    res.send(body);
  });

  app.post('/api/training/import-from-conversations', async (req, res) => {
    try {
      const idToken = req.authUser!.idToken!;
      const summaries = await listUserConversationsFromFirestore(idToken, req.authUser!.uid);
      const { engine } = await resolveSystemConfig(idToken);
      const existing = storage.getTrainingSamples();
      const existingKeys = new Set(existing.map((s) => `${s.instruction}::${s.response}`));
      const now = new Date().toISOString();
      let added = 0;

      for (const summary of summaries.slice(0, 15)) {
        const conv = await getUserConversationFromFirestore(idToken, req.authUser!.uid, summary.id);
        if (!conv) continue;
        for (let i = 0; i < conv.messages.length - 1; i++) {
          const cur = conv.messages[i];
          const next = conv.messages[i + 1];
          if (cur.role === 'user' && next.role === 'assistant' && cur.content.trim() && next.content.trim()) {
            const key = `${cur.content.trim()}::${next.content.trim()}`;
            if (existingKeys.has(key)) continue;
            existingKeys.add(key);
            existing.unshift({
              id: `ts_${crypto.randomUUID().slice(0, 10)}`,
              domain: conv.mode === 'roblox' ? 'roblox' : 'general',
              system: engine.systemPrompt,
              instruction: cur.content.trim(),
              response: next.content.trim(),
              verified: false,
              createdAt: now,
            });
            added++;
          }
        }
      }

      if (added > 0) {
        storage.saveTrainingSamples(existing);
      }
      res.json({ added, total: existing.length });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to import training samples.',
      });
    }
  });

  // ---------------------------------------------------------------------------
  // Protected Admin & Super Admin Routes
  // ---------------------------------------------------------------------------
  app.get('/api/admin/overview', authenticate, requireAdmin, async (req, res) => {
    try {
      const idToken = req.authUser!.idToken!;
      const [users, recentUsage, configState] = await Promise.all([
        listAllUsersFromFirestore(idToken),
        listRecentUsageLogsFromFirestore(idToken),
        resolveSystemConfig(idToken),
      ]);

      const adapter = getModelAdapter(configState.engine.adapter);
      const engineHealth = await adapter.healthCheck(configState.engine, { force: false });

      const dayAgoMs = Date.now() - 24 * 60 * 60 * 1000;
      const activeUsers = users.filter((u) => {
        const ts = Date.parse(u.lastActiveAt || u.updatedAt);
        return !Number.isNaN(ts) && ts >= dayAgoMs;
      }).length;
      const bannedUsers = users.filter((u) => u.banned).length;
      const totalAiRequests = users.reduce((sum, u) => sum + (u.requestCount || 0), 0);
      const requestsLast24h = recentUsage.filter((log) => {
        const ts = Date.parse(log.createdAt);
        return !Number.isNaN(ts) && ts >= dayAgoMs;
      }).length;

      const payload: AdminOverviewResponse = {
        stats: {
          totalUsers: users.length,
          activeUsers,
          bannedUsers,
          totalAiRequests,
          requestsLast24h,
        },
        users,
        recentUsage: recentUsage.slice(0, 40),
        systemConfig: toSystemConfigPublic(
          configState.engine,
          configState.security,
          configState.updatedBy
        ),
        engineHealth,
      };
      res.json(payload);
    } catch (err) {
      sendRouteError(res, err, 'Failed to load Admin Dashboard overview.');
    }
  });

  app.patch('/api/admin/users/:uid/ban', authenticate, requireAdmin, async (req, res) => {
    const parsed = z.object({ banned: z.boolean() }).safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Provide { banned: boolean }.' });
      return;
    }

    const targetUid = req.params.uid;
    if (!targetUid || targetUid === req.authUser!.uid) {
      res.status(400).json({ error: 'You cannot ban or unban your own account.' });
      return;
    }

    try {
      const idToken = req.authUser!.idToken!;
      const target: AuthUserProfile | null = await getUserProfileDoc(idToken, targetUid);
      if (!target) {
        res.status(404).json({ error: 'User not found.' });
        return;
      }
      if (target.role === 'super_admin' || isSuperAdminEmail(target.email)) {
        res.status(403).json({ error: 'The Super Admin account cannot be suspended.' });
        return;
      }
      if (!req.authUser!.isSuperAdmin && target.role !== 'user') {
        res.status(403).json({ error: 'Only the Super Admin can suspend or unsuspend Admin accounts.' });
        return;
      }

      const updated = await updateUserAccessInFirestore(idToken, targetUid, {
        banned: parsed.data.banned,
      });
      res.json({ user: updated });
    } catch (err) {
      sendRouteError(res, err, 'Failed to update suspension status.');
    }
  });

  app.patch('/api/admin/users/:uid/role', authenticate, requireSuperAdmin, async (req, res) => {
    const parsed = z.object({ role: z.enum(['admin', 'user']) }).safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Role must be "admin" or "user".' });
      return;
    }

    const targetUid = req.params.uid;
    if (!targetUid || targetUid === req.authUser!.uid) {
      res.status(400).json({ error: 'Users cannot change their own role.' });
      return;
    }

    try {
      const idToken = req.authUser!.idToken!;
      const target = await getUserProfileDoc(idToken, targetUid);
      if (!target) {
        res.status(404).json({ error: 'User not found.' });
        return;
      }
      if (target.role === 'super_admin' || isSuperAdminEmail(target.email)) {
        res.status(403).json({ error: 'The Super Admin role is immutable.' });
        return;
      }

      const updated = await updateUserAccessInFirestore(idToken, targetUid, {
        role: parsed.data.role,
      });
      res.json({ user: updated });
    } catch (err) {
      sendRouteError(res, err, 'Failed to update user role.');
    }
  });

  app.put('/api/admin/config', authenticate, requireSuperAdmin, async (req, res) => {
    const parsed = engineConfigSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid configuration.' });
      return;
    }

    const input = parsed.data;
    const urlCheck = validateModelEndpoint(input.endpoint);
    if (!urlCheck.ok) {
      res.status(400).json({ error: urlCheck.error });
      return;
    }

    const freePolicy = validateFreeTierPolicy(input.adapter, input.modelName);
    if (!freePolicy.ok) {
      res.status(400).json({ error: freePolicy.error });
      return;
    }

    const groqPolicy = validateFreeTierPolicy('groq_free', input.groqModelName ?? '');
    if (!groqPolicy.ok) {
      res.status(400).json({ error: groqPolicy.error });
      return;
    }

    const { engine: prev, security: prevSec } = await resolveSystemConfig(req.authUser!.idToken);
    const nextEngine: EngineConfigStored = {
      adapter: input.adapter,
      endpoint: urlCheck.normalized ?? '',
      modelName: input.modelName.trim(),
      groqFallbackEnabled:
        typeof input.groqFallbackEnabled === 'boolean'
          ? input.groqFallbackEnabled
          : prev.groqFallbackEnabled !== false,
      groqModelName:
        typeof input.groqModelName === 'string'
          ? input.groqModelName.trim()
          : prev.groqModelName ?? '',
      systemPrompt: input.systemPrompt.trim(),
      maxContextTokens: input.maxContextTokens,
      ragEnabledByDefault: input.ragEnabledByDefault,
      ragTopK: input.ragTopK,
      timeoutMs: input.timeoutMs,
      autoVerifyCode:
        typeof input.autoVerifyCode === 'boolean' ? input.autoVerifyCode : prev.autoVerifyCode,
      autoRepairPass:
        typeof input.autoRepairPass === 'boolean' ? input.autoRepairPass : prev.autoRepairPass,
      updatedAt: new Date().toISOString(),
    };
    const nextSecurity: SecuritySettings = {
      rateLimitPerMinute: input.rateLimitPerMinute ?? prevSec.rateLimitPerMinute,
      allowRegistrations: input.allowRegistrations ?? prevSec.allowRegistrations,
      maintenanceMode: input.maintenanceMode ?? prevSec.maintenanceMode,
    };

    try {
      storage.saveEngineConfig(nextEngine);
    } catch {
      // Ignore read-only local FS on Vercel
    }

    try {
      const saved = await saveSystemConfigToFirestore(
        req.authUser!.idToken!,
        req.authUser!.uid,
        { ...nextEngine, ...nextSecurity }
      );
      res.json({ systemConfig: toSystemConfigPublic(saved, nextSecurity, saved.updatedBy) });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to save system configuration.',
      });
    }
  });

  app.post('/api/admin/engine/test', authenticate, requireAdmin, async (req, res) => {
    try {
      const { engine } = await resolveSystemConfig(req.authUser!.idToken);
      const override = z
        .object({
          adapter: ADAPTER_ENUM.optional(),
          endpoint: z.string().max(400).optional(),
          modelName: z.string().max(180).optional(),
        })
        .safeParse(req.body ?? {});

      const candidate =
        req.authUser!.isSuperAdmin && override.success
          ? {
              ...engine,
              ...(override.data.adapter ? { adapter: override.data.adapter } : {}),
              ...(typeof override.data.endpoint === 'string'
                ? { endpoint: override.data.endpoint }
                : {}),
              ...(typeof override.data.modelName === 'string'
                ? { modelName: override.data.modelName }
                : {}),
            }
          : engine;

      const adapter = getModelAdapter(candidate.adapter);
      const health = await adapter.healthCheck(candidate, { force: true });
      res.json(health);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to probe AI engine.',
      });
    }
  });


  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API route not found.' });
  });

  app.use(
    (
      err: unknown,
      req: express.Request,
      res: express.Response,
      next: express.NextFunction
    ) => {
      if (res.headersSent) {
        next(err);
        return;
      }
      if (err instanceof SyntaxError && 'body' in (err as object)) {
        res.status(400).json({ error: 'Invalid JSON request body.' });
        return;
      }
      if (req.path.startsWith('/api')) {
        const message = err instanceof Error ? err.message : 'Internal server error.';
        res.status(500).json({ error: message });
        return;
      }
      next(err);
    }
  );

  return app;
}
