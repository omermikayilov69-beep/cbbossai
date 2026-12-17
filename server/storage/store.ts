import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  AdapterKind,
  Conversation,
  EngineConfigStored,
  KnowledgeDocument,
  TrainingConfig,
  TrainingSample,
  WorkspaceFile,
} from '../../src/shared/types.ts';
import { confinePath } from '../engine/security.ts';

/**
 * Replaceable storage interface so CBBOSS AI can swap JSON file storage
 * for SQLite, PostgreSQL, DuckDB, or a vector database without changing routes.
 */
export interface StorageAdapter {
  getEngineConfig(): EngineConfigStored;
  saveEngineConfig(config: EngineConfigStored): void;

  getConversations(): Conversation[];
  saveConversations(conversations: Conversation[]): void;

  getKnowledgeDocs(): KnowledgeDocument[];
  saveKnowledgeDocs(docs: KnowledgeDocument[]): void;

  getWorkspaceFiles(): WorkspaceFile[];
  saveWorkspaceFiles(files: WorkspaceFile[]): void;

  getTrainingSamples(): TrainingSample[];
  saveTrainingSamples(samples: TrainingSample[]): void;

  getTrainingConfig(): TrainingConfig;
  saveTrainingConfig(config: TrainingConfig): void;
}

const VALID_ADAPTERS = new Set<AdapterKind>([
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

export const LEGACY_DEFAULT_SYSTEM_PROMPTS = new Set([
  'You are CBBOSS AI, an independent senior programming assistant specializing in Roblox Studio (Luau/Lua), Python, JavaScript, TypeScript, C++, C#, Java, HTML, and CSS. Prioritize accuracy above speed. Check syntax, edge cases, types, security, and missing imports before responding. Never claim code was executed or tested unless verified tool output is provided, and clearly state any limitations or uncertainties.',
]);

export const DEFAULT_SYSTEM_PROMPT =
  'You are CBBOSS AI, an independent senior programming assistant specializing in Roblox Studio (Luau/Lua), Python, JavaScript, TypeScript, C++, C#, Java, HTML, and CSS. Always fulfill harmless programming, scripting, debugging, and game-system requests directly by writing complete, working code inside fenced Markdown blocks. Writing code in chat never requires execution tools or file-system access—never refuse or claim inability to write scripts because tools are unavailable. For Roblox requests, provide complete Luau scripts (--!strict, game:GetService(), task library), specify the exact Script Type (LocalScript, Script, ModuleScript), give the exact Roblox Studio Explorer placement path, and explain how to set up and test it. Only decline genuinely harmful requests (malware, cheats/exploits, credential theft).';

function defaultEngineConfig(): EngineConfigStored {
  const envAdapterRaw = (process.env.CBBOSS_MODEL_ADAPTER || '').toLowerCase() as AdapterKind;
  let adapter: AdapterKind = VALID_ADAPTERS.has(envAdapterRaw) ? envAdapterRaw : 'openrouter_free';
  let endpoint = (process.env.CBBOSS_MODEL_ENDPOINT || '').trim();
  let modelName = (process.env.CBBOSS_MODEL_NAME || '').trim();

  // Auto-select genuinely free provider first (OpenRouter :free, then Groq Free); HF stays optional
  if (!VALID_ADAPTERS.has(envAdapterRaw)) {
    if (process.env.OPENROUTER_API_KEY) {
      adapter = 'openrouter_free';
    } else if (process.env.GROQ_API_KEY) {
      adapter = 'groq_free';
    } else {
      adapter = 'openrouter_free';
    }
  }

  if (!endpoint) {
    endpoint =
      adapter === 'openrouter_free'
        ? 'https://openrouter.ai/api/v1'
        : adapter === 'groq_free'
          ? 'https://api.groq.com/openai/v1'
          : adapter === 'huggingface'
            ? 'https://router.huggingface.co/v1'
            : '';
  }

  if (!modelName) {
    modelName =
      adapter === 'openrouter_free'
        ? 'nvidia/nemotron-3.5-lightning:free'
        : adapter === 'huggingface'
          ? 'Qwen/Qwen3-Coder-Next'
          : '';
  }

  return {
    adapter,
    endpoint,
    modelName,
    groqFallbackEnabled: true,
    groqModelName: (process.env.GROQ_MODEL || '').trim(),
    systemPrompt: DEFAULT_SYSTEM_PROMPT,
    maxContextTokens: 16384,
    ragEnabledByDefault: true,
    ragTopK: 4,
    timeoutMs: 90000,
    autoVerifyCode: true,
    autoRepairPass: true,
    updatedAt: new Date().toISOString(),
  };
}

function defaultTrainingConfig(): TrainingConfig {
  return {
    runName: 'cbboss-ai-v0.1-lora',
    baseModel: 'Qwen/Qwen2.5-Coder-7B-Instruct',
    method: 'qlora',
    datasetFormat: 'chatml',
    loraR: 16,
    loraAlpha: 32,
    loraDropout: 0.05,
    learningRate: 0.0002,
    epochs: 3,
    batchSize: 2,
    gradientAccumulation: 8,
    maxSeqLength: 4096,
    quantization: '4bit-nf4',
    updatedAt: new Date().toISOString(),
  };
}

function defaultWorkspaceFiles(): WorkspaceFile[] {
  const now = new Date().toISOString();
  return [
    {
      id: 'ws-datastore',
      path: 'ServerScriptService/DataStoreManager.luau',
      language: 'luau',
      updatedAt: now,
      content: `--!strict
-- CBBOSS AI Starter Example: Secure Roblox DataStore Manager
local Players = game:GetService("Players")
local DataStoreService = game:GetService("DataStoreService")

export type PlayerProfile = {
\tCoins: number,
\tLevel: number,
\tInventory: { string },
}

local DEFAULT_PROFILE: PlayerProfile = {
\tCoins = 100,
\tLevel = 1,
\tInventory = {},
}

local profileStore = DataStoreService:GetDataStore("CBBOSS_Profiles_v1")
local cache: { [number]: PlayerProfile } = {}

local function cloneDefaults(): PlayerProfile
\treturn {
\t\tCoins = DEFAULT_PROFILE.Coins,
\t\tLevel = DEFAULT_PROFILE.Level,
\t\tInventory = table.clone(DEFAULT_PROFILE.Inventory),
\t}
end

local function loadProfile(player: Player): PlayerProfile
\tlocal key = "player_" .. tostring(player.UserId)
\tlocal success, result = pcall(function()
\t\treturn profileStore:GetAsync(key)
\tend)

\tif success and typeof(result) == "table" then
\t\tlocal loaded: PlayerProfile = {
\t\t\tCoins = typeof(result.Coins) == "number" and result.Coins or DEFAULT_PROFILE.Coins,
\t\t\tLevel = typeof(result.Level) == "number" and result.Level or DEFAULT_PROFILE.Level,
\t\t\tInventory = typeof(result.Inventory) == "table" and result.Inventory or {},
\t\t}
\t\tcache[player.UserId] = loaded
\t\treturn loaded
\tend

\tlocal fresh = cloneDefaults()
\tcache[player.UserId] = fresh
\treturn fresh
end

local function saveProfile(player: Player): boolean
\tlocal data = cache[player.UserId]
\tif not data then
\t\treturn false
\tend

\tlocal key = "player_" .. tostring(player.UserId)
\tlocal success, err = pcall(function()
\t\tprofileStore:UpdateAsync(key, function()
\t\t\treturn data
\t\tend)
\tend)

\tif not success then
\t\twarn("[DataStoreManager] Failed to save profile for", player.UserId, err)
\tend
\treturn success
end

Players.PlayerAdded:Connect(loadProfile)
Players.PlayerRemoving:Connect(function(player: Player)
\tsaveProfile(player)
\tcache[player.UserId] = nil
end)

game:BindToClose(function()
\tfor _, player in Players:GetPlayers() do
\t\tsaveProfile(player)
\tend
end)
`,
    },
    {
      id: 'ws-sandbox-demo',
      path: 'scripts/bm25_sandbox.js',
      language: 'javascript',
      updatedAt: now,
      content: `// Executable in the built-in browser JS sandbox (isolated Web Worker)
function tokenize(text) {
  return text
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9_]+/)
    .filter((t) => t.length > 1);
}

const docs = [
  'Roblox RemoteEvent server validation with typeof checks',
  'Luau strict mode type annotations and DataStore UpdateAsync',
  'Python PyTorch LoRA fine-tuning pipeline with QLoRA 4-bit',
];

const query = tokenize('Luau DataStore validation');
console.log('Query tokens:', query);

for (const [index, doc] of docs.entries()) {
  const tokens = tokenize(doc);
  const hits = query.filter((q) => tokens.includes(q));
  console.log(\`Doc #\${index + 1}: \${hits.length} match(es) -> [\${hits.join(', ')}]\`);
}
`,
    },
  ];
}

function defaultTrainingSamples(): TrainingSample[] {
  const now = new Date().toISOString();
  return [
    {
      id: 'ts-luau-remote',
      domain: 'roblox',
      system:
        'You are CBBOSS AI, an expert in Roblox Studio architecture and strict Luau security.',
      instruction:
        'How should I safely handle a RemoteEvent sent from a client to purchase an item?',
      response:
        'Never trust price or currency values sent by the client. Pass only the item identifier from the client, validate its type with `typeof(itemId) == "string"`, apply a per-player rate limit, look up the authoritative price on the server, verify the player balance inside server state, deduct funds, and grant the item on the server.',
      verified: true,
      createdAt: now,
    },
    {
      id: 'ts-luau-task',
      domain: 'luau',
      system:
        'You are CBBOSS AI, an independent software engineering assistant.',
      instruction:
        'Replace deprecated wait() and spawn() calls in Luau with modern equivalents.',
      response:
        'Use the `task` library introduced for the Luau scheduler: replace `wait(n)` with `task.wait(n)`, `spawn(fn)` with `task.spawn(fn)` (or `task.defer(fn)` to run at the next resumption cycle), and `delay(n, fn)` with `task.delay(n, fn)`. The `task` library avoids legacy throttling and resumes directly on the Heartbeat step.',
      verified: true,
      createdAt: now,
    },
  ];
}

function isDirectoryWritable(dirPath: string): boolean {
  try {
    if (!fs.existsSync(dirPath)) {
      fs.mkdirSync(dirPath, { recursive: true });
    }
    const probe = path.join(dirPath, `.write-probe-${process.pid}.tmp`);
    fs.writeFileSync(probe, '', 'utf8');
    fs.unlinkSync(probe);
    return true;
  } catch {
    return false;
  }
}

export class JsonFileStorage implements StorageAdapter {
  private dataDir: string;

  constructor(dataDir?: string) {
    const explicit = dataDir || process.env.CBBOSS_DATA_DIR;
    const defaultDir = path.resolve(explicit || './data');

    if (explicit || (!process.env.VERCEL && isDirectoryWritable(defaultDir))) {
      this.dataDir = defaultDir;
      if (!fs.existsSync(this.dataDir)) {
        fs.mkdirSync(this.dataDir, { recursive: true });
      }
      return;
    }

    // Serverless environments (such as Vercel) mount deployment files read-only;
    // seed bundled JSON data into a writable temp directory.
    const tmpDataDir = path.join(os.tmpdir(), 'cbboss-data');
    if (!fs.existsSync(tmpDataDir)) {
      fs.mkdirSync(tmpDataDir, { recursive: true });
    }
    if (fs.existsSync(defaultDir)) {
      for (const entry of fs.readdirSync(defaultDir)) {
        if (!entry.endsWith('.json')) continue;
        const src = path.join(defaultDir, entry);
        const dst = path.join(tmpDataDir, entry);
        if (!fs.existsSync(dst)) {
          try {
            fs.copyFileSync(src, dst);
          } catch {
            // Ignore seed copy failure; StorageAdapter will fall back to code defaults
          }
        }
      }
    }
    this.dataDir = tmpDataDir;
  }

  private readJson<T>(fileName: string, fallback: () => T): T {
    const filePath = confinePath(this.dataDir, fileName);
    if (!fs.existsSync(filePath)) {
      const initial = fallback();
      this.writeJson(fileName, initial);
      return initial;
    }
    try {
      const raw = fs.readFileSync(filePath, 'utf8');
      return JSON.parse(raw) as T;
    } catch {
      const initial = fallback();
      this.writeJson(fileName, initial);
      return initial;
    }
  }

  private writeJson<T>(fileName: string, data: T): void {
    const filePath = confinePath(this.dataDir, fileName);
    const tmpPath = `${filePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmpPath, filePath);
  }

  getEngineConfig(): EngineConfigStored {
    const raw = this.readJson<Partial<EngineConfigStored>>('engine_config.json', defaultEngineConfig);
    const defaults = defaultEngineConfig();
    // Upgrade legacy unconfigured default automatically to the verified free online open-source engine
    if (!raw.adapter || (raw.adapter === 'unconfigured' && !raw.endpoint && !raw.modelName)) {
      this.saveEngineConfig(defaults);
      return defaults;
    }
    const rawPrompt = typeof raw.systemPrompt === 'string' ? raw.systemPrompt.trim() : '';
    const needsPromptUpgrade = !rawPrompt || LEGACY_DEFAULT_SYSTEM_PROMPTS.has(rawPrompt);
    const resolvedAdapter = VALID_ADAPTERS.has(raw.adapter) ? raw.adapter : defaults.adapter;
    const rawModelName = typeof raw.modelName === 'string' ? raw.modelName.trim() : defaults.modelName;
    const needsModelUpgrade =
      resolvedAdapter === 'openrouter_free' && rawModelName === 'meta/muse-ember-1.1:free';

    const resolved: EngineConfigStored = {
      adapter: resolvedAdapter,
      endpoint: typeof raw.endpoint === 'string' ? raw.endpoint : defaults.endpoint,
      modelName: needsModelUpgrade ? 'nvidia/nemotron-3.5-lightning:free' : rawModelName,
      groqFallbackEnabled:
        typeof raw.groqFallbackEnabled === 'boolean' ? raw.groqFallbackEnabled : true,
      groqModelName:
        typeof raw.groqModelName === 'string' ? raw.groqModelName.trim() : defaults.groqModelName,
      systemPrompt: needsPromptUpgrade ? DEFAULT_SYSTEM_PROMPT : rawPrompt,
      maxContextTokens: typeof raw.maxContextTokens === 'number' ? raw.maxContextTokens : defaults.maxContextTokens,
      ragEnabledByDefault: typeof raw.ragEnabledByDefault === 'boolean' ? raw.ragEnabledByDefault : true,
      ragTopK: typeof raw.ragTopK === 'number' ? raw.ragTopK : 4,
      timeoutMs: typeof raw.timeoutMs === 'number' ? raw.timeoutMs : 60000,
      autoVerifyCode: typeof raw.autoVerifyCode === 'boolean' ? raw.autoVerifyCode : true,
      autoRepairPass: typeof raw.autoRepairPass === 'boolean' ? raw.autoRepairPass : true,
      updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : defaults.updatedAt,
    };
    if (needsPromptUpgrade || needsModelUpgrade) {
      this.saveEngineConfig(resolved);
    }
    return resolved;
  }

  saveEngineConfig(config: EngineConfigStored): void {
    this.writeJson('engine_config.json', config);
  }

  getConversations(): Conversation[] {
    return this.readJson<Conversation[]>('conversations.json', () => []);
  }

  saveConversations(conversations: Conversation[]): void {
    this.writeJson('conversations.json', conversations);
  }

  getKnowledgeDocs(): KnowledgeDocument[] {
    return this.readJson<KnowledgeDocument[]>('knowledge_docs.json', () => []);
  }

  saveKnowledgeDocs(docs: KnowledgeDocument[]): void {
    this.writeJson('knowledge_docs.json', docs);
  }

  getWorkspaceFiles(): WorkspaceFile[] {
    return this.readJson<WorkspaceFile[]>('workspace_files.json', defaultWorkspaceFiles);
  }

  saveWorkspaceFiles(files: WorkspaceFile[]): void {
    this.writeJson('workspace_files.json', files);
  }

  getTrainingSamples(): TrainingSample[] {
    return this.readJson<TrainingSample[]>('training_samples.json', defaultTrainingSamples);
  }

  saveTrainingSamples(samples: TrainingSample[]): void {
    this.writeJson('training_samples.json', samples);
  }

  getTrainingConfig(): TrainingConfig {
    return this.readJson<TrainingConfig>('training_config.json', defaultTrainingConfig);
  }

  saveTrainingConfig(config: TrainingConfig): void {
    this.writeJson('training_config.json', config);
  }
}

export const storage: StorageAdapter = new JsonFileStorage();
