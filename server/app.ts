import crypto from 'node:crypto';
import dotenv from 'dotenv';
import express from 'express';
import { z } from 'zod';
import {
  getModelAdapter,
  listAdapterMetadata,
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
  AssistantMode,
  ChatMessage,
  Conversation,
  ConversationSummary,
  KnowledgeDocument,
  KnowledgeDomain,
  MessageAttachment,
  MessageCodeVerification,
  TrainingSample,
  WorkspaceFile,
} from '../src/shared/types.ts';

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

function summarizeConversation(c: Conversation): ConversationSummary {
  const lastMsg = [...c.messages].reverse().find((m) => m.content.trim().length > 0);
  return {
    id: c.id,
    title: c.title,
    mode: c.mode,
    ragEnabled: c.ragEnabled,
    messageCount: c.messages.length,
    lastMessagePreview: lastMsg ? lastMsg.content.replace(/\s+/g, ' ').slice(0, 96) : 'Empty thread',
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
  };
}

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

  // ---------------------------------------------------------------------------
  // System & Overview
  // ---------------------------------------------------------------------------
  app.get('/api/status', (_req, res) => {
    const config = storage.getEngineConfig();
    const docs = storage.getKnowledgeDocs();
    const conversations = storage.getConversations();
    const files = storage.getWorkspaceFiles();
    const samples = storage.getTrainingSamples();

    res.json({
      brand: 'CBBOSS AI',
      independent: true,
      externalHostedApis: false,
      engine: toPublicEngineConfig(config),
      counts: {
        conversations: conversations.length,
        knowledgeDocs: docs.length,
        knowledgeChunks: docs.reduce((s, d) => s + d.chunkCount, 0),
        workspaceFiles: files.length,
        trainingSamples: samples.length,
      },
    });
  });

  // ---------------------------------------------------------------------------
  // Modular Model Engine & Adapter Routes
  // ---------------------------------------------------------------------------
  app.get('/api/engine/adapters', (_req, res) => {
    const adapters = listAdapterMetadata().map((item) => ({
      ...item,
      hasApiKey: Boolean(resolveAdapterApiKey(item.kind)),
    }));
    res.json({ adapters });
  });

  app.get('/api/engine/config', (_req, res) => {
    res.json({ config: toPublicEngineConfig(storage.getEngineConfig()) });
  });

  const engineConfigSchema = z.object({
    adapter: ADAPTER_ENUM,
    endpoint: z.string().max(400),
    modelName: z.string().max(180),
    systemPrompt: z.string().min(1).max(6000),
    maxContextTokens: z.number().int().min(512).max(262144),
    ragEnabledByDefault: z.boolean(),
    ragTopK: z.number().int().min(1).max(12),
    timeoutMs: z.number().int().min(2000).max(300000),
    autoVerifyCode: z.boolean().optional(),
    autoRepairPass: z.boolean().optional(),
  });

  app.put('/api/engine/config', (req, res) => {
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

    const prev = storage.getEngineConfig();
    const next = {
      adapter: input.adapter,
      endpoint: urlCheck.normalized ?? '',
      modelName: input.modelName.trim(),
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

    storage.saveEngineConfig(next);
    res.json({ config: toPublicEngineConfig(next) });
  });

  app.post('/api/engine/health', async (req, res) => {
    const stored = storage.getEngineConfig();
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

  // ---------------------------------------------------------------------------
  // Persistent Conversation Memory Routes
  // ---------------------------------------------------------------------------
  app.get('/api/conversations', (_req, res) => {
    const list = storage
      .getConversations()
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map(summarizeConversation);
    res.json({ conversations: list });
  });

  app.post('/api/conversations', (req, res) => {
    const parsed = z
      .object({
        title: z.string().max(120).optional(),
        mode: MODE_ENUM.optional(),
        ragEnabled: z.boolean().optional(),
      })
      .safeParse(req.body ?? {});

    const cfg = storage.getEngineConfig();
    const now = new Date().toISOString();
    const conv: Conversation = {
      id: `conv_${crypto.randomUUID().slice(0, 12)}`,
      title: parsed.success && parsed.data.title?.trim() ? parsed.data.title.trim() : 'New Conversation',
      mode: parsed.success && parsed.data.mode ? parsed.data.mode : 'general',
      ragEnabled:
        parsed.success && typeof parsed.data.ragEnabled === 'boolean'
          ? parsed.data.ragEnabled
          : cfg.ragEnabledByDefault,
      createdAt: now,
      updatedAt: now,
      messages: [],
    };

    const all = storage.getConversations();
    all.unshift(conv);
    storage.saveConversations(all);
    res.status(201).json({ conversation: conv });
  });

  app.get('/api/conversations/:id', (req, res) => {
    const conv = storage.getConversations().find((c) => c.id === req.params.id);
    if (!conv) {
      res.status(404).json({ error: 'Conversation not found.' });
      return;
    }
    res.json({ conversation: conv });
  });

  app.patch('/api/conversations/:id', (req, res) => {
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

    const all = storage.getConversations();
    const idx = all.findIndex((c) => c.id === req.params.id);
    if (idx === -1) {
      res.status(404).json({ error: 'Conversation not found.' });
      return;
    }

    const updated: Conversation = {
      ...all[idx],
      ...(parsed.data.title ? { title: parsed.data.title.trim() } : {}),
      ...(parsed.data.mode ? { mode: parsed.data.mode } : {}),
      ...(typeof parsed.data.ragEnabled === 'boolean'
        ? { ragEnabled: parsed.data.ragEnabled }
        : {}),
      updatedAt: new Date().toISOString(),
    };
    all[idx] = updated;
    storage.saveConversations(all);
    res.json({ conversation: updated });
  });

  app.delete('/api/conversations/:id', (req, res) => {
    const all = storage.getConversations();
    const next = all.filter((c) => c.id !== req.params.id);
    if (next.length === all.length) {
      res.status(404).json({ error: 'Conversation not found.' });
      return;
    }
    storage.saveConversations(next);
    res.json({ ok: true });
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

  app.post('/api/chat/stream', async (req, res) => {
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

    const all = storage.getConversations();
    const convIdx = all.findIndex((c) => c.id === conversationId);
    if (convIdx === -1) {
      res.status(404).json({ error: 'Conversation not found.' });
      return;
    }

    const conv = all[convIdx];
    const activeMode: AssistantMode = reqMode ?? conv.mode;
    const activeRag: boolean = typeof reqRag === 'boolean' ? reqRag : conv.ragEnabled;
    conv.mode = activeMode;
    conv.ragEnabled = activeRag;

    const now = new Date().toISOString();
    let effectivePrompt = message.trim();
    let effectiveAttachments: MessageAttachment[] = attachments;

    if (regenerate) {
      // Remove trailing assistant / system_notice message before re-running last user turn
      while (
        conv.messages.length > 0 &&
        conv.messages[conv.messages.length - 1].role !== 'user'
      ) {
        conv.messages.pop();
      }
      const lastUser = conv.messages[conv.messages.length - 1];
      if (!lastUser) {
        res.status(400).json({ error: 'No user message available to regenerate.' });
        return;
      }
      effectivePrompt = lastUser.content;
      effectiveAttachments = lastUser.attachments ?? [];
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
      if (conv.messages.filter((m) => m.role === 'user').length === 1 && conv.title === 'New Conversation') {
        conv.title = deriveTitle(effectivePrompt || attachments[0]?.name || 'New Conversation');
      }
    }

    conv.updatedAt = now;
    all[convIdx] = conv;
    storage.saveConversations(all);

    // Prepare SSE stream
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const sendEvent = (event: string, data: unknown) => {
      if (res.writableEnded || res.destroyed) return;
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    const config = storage.getEngineConfig();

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

    // Assemble system + memory + attachment + RAG prompt
    const systemParts: string[] = [
      buildModeSystemInstruction(config.systemPrompt, activeMode),
    ];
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

    // Honest check: if no local model server is configured, do NOT fabricate an AI response!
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
          'AI engine is not configured yet. Your message was saved to persistent conversation memory' +
          (retrievedChunks.length > 0
            ? ` and ${retrievedChunks.length} relevant knowledge base passage${retrievedChunks.length === 1 ? '' : 's'} were retrieved locally.`
            : '.') +
          ' Connect a locally hosted open-source model server (Ollama, llama.cpp, vLLM, TGI, or your custom CBBOSS server) in Engine & Models to generate real responses.',
        createdAt: new Date().toISOString(),
        mode: activeMode,
        adapter: config.adapter,
        retrievedChunks: retrievedChunks.length > 0 ? retrievedChunks : undefined,
        assembledPromptPreview: promptPreview,
      };

      const latestAll = storage.getConversations();
      const latestIdx = latestAll.findIndex((c) => c.id === conversationId);
      if (latestIdx !== -1) {
        latestAll[latestIdx].messages.push(noticeMsg);
        latestAll[latestIdx].updatedAt = noticeMsg.createdAt;
        storage.saveConversations(latestAll);
      }

      sendEvent('notice', { message: noticeMsg });
      sendEvent('done', { conversation: latestAll[latestIdx] ?? conv });
      res.end();
      return;
    }

    // Honest check: if free cloud provider requires a server-side secret that is not yet set, explain clearly!
    const secretSpec = getAdapterSecretSpec(config.adapter);
    const hasSecret = Boolean(resolveAdapterApiKey(config.adapter));
    if (secretSpec.requiresApiKey && !hasSecret) {
      const adapterInfo = getModelAdapter(config.adapter);
      const noticeMsg: ChatMessage = {
        id: `msg_${crypto.randomUUID().slice(0, 12)}`,
        role: 'system_notice',
        noticeCode: 'engine_auth_required',
        content:
          `Engine is configured for ${adapterInfo.label} (${config.modelName}), which is online and free to use, ` +
          `but the server secret \`${secretSpec.envVarName}\` is not set yet. ` +
          `Your message was saved to conversation memory` +
          (retrievedChunks.length > 0
            ? ` and ${retrievedChunks.length} local knowledge passage${retrievedChunks.length === 1 ? '' : 's'} were retrieved.`
            : '.') +
          ` Add a free \`${secretSpec.envVarName}\` in Settings > Secrets and restart/refresh to generate real streamed responses.`,
        createdAt: new Date().toISOString(),
        mode: activeMode,
        adapter: config.adapter,
        modelName: config.modelName,
        retrievedChunks: retrievedChunks.length > 0 ? retrievedChunks : undefined,
        assembledPromptPreview: promptPreview,
      };

      const latestAll = storage.getConversations();
      const latestIdx = latestAll.findIndex((c) => c.id === conversationId);
      if (latestIdx !== -1) {
        latestAll[latestIdx].messages.push(noticeMsg);
        latestAll[latestIdx].updatedAt = noticeMsg.createdAt;
        storage.saveConversations(latestAll);
      }

      sendEvent('notice', { message: noticeMsg });
      sendEvent('done', { conversation: latestAll[latestIdx] ?? conv });
      res.end();
      return;
    }

    // Stream from real connected model adapter.
    // Note: in Node.js HTTP, `req` emits 'close' once the POST body stream ends;
    // only `res` 'close' with `!res.writableEnded` indicates premature client disconnect.
    const abortController = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) {
        abortController.abort();
      }
    });

    const adapter = getModelAdapter(config.adapter);
    let accumulated = '';
    const keepaliveTimer = setInterval(() => {
      if (!res.writableEnded && !res.destroyed) {
        res.write(': keepalive\n\n');
      }
    }, 5000);

    try {
      await adapter.streamChat(config, {
        messages: inferenceMessages,
        signal: abortController.signal,
        onToken: (token) => {
          accumulated += token;
          sendEvent('token', { token });
        },
      });

      if (!accumulated.trim()) {
        throw new Error(
          `${adapter.label} returned an empty response for "${config.modelName || 'default'}".`
        );
      }

      // Automatic static verification & optional 1-pass syntax self-correction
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

        if (blockingSyntaxErrors > 0 && config.autoRepairPass && !abortController.signal.aborted) {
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
            const repairConfig = {
              ...config,
              timeoutMs: Math.min(config.timeoutMs, 25000),
            };
            await adapter.streamChat(repairConfig, {
              messages: [
                ...inferenceMessages,
                { role: 'assistant', content: accumulated },
                {
                  role: 'user',
                  content: `Automated CBBOSS static code review found syntax errors in your previous response:\n\n${errorReport}\n\nFix those syntax errors and return the complete, corrected scripts and explanation.`,
                },
              ],
              signal: abortController.signal,
              onToken: (token) => {
                repairedText += token;
                sendEvent('token', { token });
              },
            });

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
            // Keep the valid initial response if the optional repair pass fails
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
        adapter: config.adapter,
        modelName: config.modelName || 'cbboss-default',
        retrievedChunks: retrievedChunks.length > 0 ? retrievedChunks : undefined,
        codeVerification,
      };

      const latestAll = storage.getConversations();
      const latestIdx = latestAll.findIndex((c) => c.id === conversationId);
      if (latestIdx !== -1) {
        latestAll[latestIdx].messages.push(assistantMsg);
        latestAll[latestIdx].updatedAt = assistantMsg.createdAt;
        storage.saveConversations(latestAll);
      }

      sendEvent('done', {
        message: assistantMsg,
        conversation: latestAll[latestIdx] ?? conv,
      });
      res.end();
    } catch (err) {
      if (abortController.signal.aborted) {
        if (accumulated.trim().length > 0) {
          const partialMsg: ChatMessage = {
            id: `msg_${crypto.randomUUID().slice(0, 12)}`,
            role: 'assistant',
            content: `${accumulated}\n\n*(Generation stopped)*`,
            createdAt: new Date().toISOString(),
            mode: activeMode,
            adapter: config.adapter,
            modelName: config.modelName,
            retrievedChunks: retrievedChunks.length > 0 ? retrievedChunks : undefined,
          };
          const latestAll = storage.getConversations();
          const latestIdx = latestAll.findIndex((c) => c.id === conversationId);
          if (latestIdx !== -1) {
            latestAll[latestIdx].messages.push(partialMsg);
            latestAll[latestIdx].updatedAt = partialMsg.createdAt;
            storage.saveConversations(latestAll);
          }
        }
        res.end();
        return;
      }

      const detail = err instanceof Error ? err.message : 'Model server request failed.';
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
        adapter: config.adapter,
        modelName: config.modelName,
        retrievedChunks: retrievedChunks.length > 0 ? retrievedChunks : undefined,
        assembledPromptPreview: promptPreview,
      };

      const latestAll = storage.getConversations();
      const latestIdx = latestAll.findIndex((c) => c.id === conversationId);
      if (latestIdx !== -1) {
        latestAll[latestIdx].messages.push(noticeMsg);
        latestAll[latestIdx].updatedAt = noticeMsg.createdAt;
        storage.saveConversations(latestAll);
      }

      sendEvent('notice', { message: noticeMsg });
      sendEvent('done', { conversation: latestAll[latestIdx] ?? conv });
      if (!res.writableEnded) res.end();
    } finally {
      clearInterval(keepaliveTimer);
    }
  });

  // ---------------------------------------------------------------------------
  // Custom Knowledge Base & Retrieval (RAG) Routes
  // ---------------------------------------------------------------------------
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
  // Programming Workspace Routes (Multi-File Virtual Project Store)
  // ---------------------------------------------------------------------------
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

  app.post('/api/training/import-from-conversations', (_req, res) => {
    const conversations = storage.getConversations();
    const existing = storage.getTrainingSamples();
    const existingKeys = new Set(existing.map((s) => `${s.instruction}::${s.response}`));
    const now = new Date().toISOString();
    let added = 0;

    for (const conv of conversations) {
      for (let i = 0; i < conv.messages.length - 1; i++) {
        const cur = conv.messages[i];
        const next = conv.messages[i + 1];
        if (cur.role === 'user' && next.role === 'assistant' && cur.content.trim() && next.content.trim()) {
          const key = `${cur.content.trim()}::${next.content.trim()}`;
          if (existingKeys.has(key)) continue;
          existingKeys.add(key);
          existing.unshift({
            id: `ts_${crypto.randomUUID().slice(0, 10)}`,
            domain: conv.mode === 'roblox' ? 'roblox' : conv.mode === 'coding' ? 'general' : 'general',
            system: storage.getEngineConfig().systemPrompt,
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
