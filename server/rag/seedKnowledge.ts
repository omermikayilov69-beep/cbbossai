import type { KnowledgeDomain } from '../../src/shared/types.ts';

export interface SeedDocInput {
  id: string;
  title: string;
  domain: KnowledgeDomain;
  tags: string[];
  content: string;
}

export const BUILTIN_KNOWLEDGE_DOCS: SeedDocInput[] = [
  {
    id: 'kb-roblox-security',
    title: 'Roblox Client-Server Security & RemoteEvent Validation',
    domain: 'roblox',
    tags: ['RemoteEvent', 'RemoteFunction', 'security', 'exploit-prevention', 'OnServerEvent'],
    content: `# Roblox Client-Server Security

## Core Rule: Never Trust the Client
Anything executed inside a LocalScript or StarterPlayerScripts can be inspected, altered, or spoofed by an exploiter. Always enforce game rules, inventory mutations, damage calculations, cooldowns, and currency checks on the server inside ServerScriptService.

## Validating OnServerEvent Parameters
Always verify the runtime type and value bounds of every argument received from a client:
\`\`\`luau
--!strict
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local purchaseRemote = ReplicatedStorage.Remotes.PurchaseItem :: RemoteEvent

local lastCall: { [number]: number } = {}
local COOLDOWN_SEC = 0.5

local ITEM_PRICES: { [string]: number } = {
	IronSword = 250,
	HealthPotion = 50,
}

purchaseRemote.OnServerEvent:Connect(function(player: Player, itemId: unknown)
	local now = os.clock()
	if (now - (lastCall[player.UserId] or 0)) < COOLDOWN_SEC then
		return
	end
	lastCall[player.UserId] = now

	if typeof(itemId) ~= "string" then
		return
	end

	local price = ITEM_PRICES[itemId]
	if not price then
		return
	end
	-- Perform authoritative balance check and grant item on the server
end)
\`\`\`

## Additional Safeguards
- Guard against NaN and infinity when validating numbers: \`typeof(n) == "number" and n == n and math.abs(n) < math.huge\`.
- Avoid \`RemoteFunction:InvokeClient()\` because a malicious client can yield forever and stall the server thread.
- Keep server-only ModuleScripts inside \`ServerScriptService\` or \`ServerStorage\`, never in \`ReplicatedStorage\`.
- Always clean up \`lastCall[player.UserId] = nil\` on \`Players.PlayerRemoving\` to prevent memory leaks.`,
  },
  {
    id: 'kb-roblox-datastore',
    title: 'Roblox DataStore Patterns & Safe Persistence',
    domain: 'roblox',
    tags: ['DataStoreService', 'UpdateAsync', 'BindToClose', 'pcall', 'retries'],
    content: `# Roblox DataStore Best Practices

## Prefer UpdateAsync Over SetAsync
\`UpdateAsync\` reads the current stored record before applying a transformation callback, reducing the risk of overwriting newer data during teleportation or multi-server race conditions.

## Always Wrap Calls in pcall with Exponential Backoff
DataStore network calls can throttle or fail transiently:
\`\`\`luau
local function retryAsync<T>(fn: () -> T, maxAttempts: number): (boolean, T | string)
	for attempt = 1, maxAttempts do
		local ok, result = pcall(fn)
		if ok then
			return true, result
		end
		if attempt < maxAttempts then
			task.wait(2 ^ attempt * 0.5)
		else
			return false, tostring(result)
		end
	end
	return false, "Exhausted retries"
end
\`\`\`

## Graceful Shutdown with BindToClose
Use \`game:BindToClose\` so active player profiles are flushed when a server shuts down or updates. Keep saves parallelized with \`task.spawn\` if server capacity is high because \`BindToClose\` enforces a 30-second budget.

## Key Limits & Serialization
- Only store JSON-serializable tables, strings, numbers, and booleans (no Instances, Vector3, or CFrame directly; serialize components into arrays/tables).
- Maximum DataStore value size is 4 MB per key.`,
  },
  {
    id: 'kb-luau-strict',
    title: 'Luau Strict Typing, Task Library & Performance',
    domain: 'luau',
    tags: ['--!strict', 'types', 'task', 'generics', 'performance'],
    content: `# Luau Language & Type System Guide

## Type Checking Modes
Place a directive on line 1 of every script:
- \`--!strict\`: Enables full static type checking and catches nil dereferences early.
- \`--!nonstrict\`: Gradual typing; flags definite bugs while tolerating untyped tables.
- \`--!nocheck\`: Disables type checking (avoid in production modules).

## Exporting Types from ModuleScripts
\`\`\`luau
--!strict
export type WeaponStats = {
	Name: string,
	Damage: number,
	Cooldown: number,
	Range: number?,
}
\`\`\`

## Modern Task Library
Replace legacy global scheduler functions:
- \`wait(t)\` -> \`task.wait(t)\`
- \`spawn(fn)\` -> \`task.spawn(fn)\`
- \`delay(t, fn)\` -> \`task.delay(t, fn)\`
- Use \`task.defer(fn)\` to schedule work at the end of the current resumption point.
- Use \`task.cancel(thread)\` to abort pending timers safely.

## Memory & Performance Tips
- Pre-allocate array capacity with \`table.create(count, defaultValue)\` inside hot loops.
- Use generalized iteration (\`for k, v in tbl do\`) instead of \`pairs()\` / \`ipairs()\` in modern Luau.
- Always disconnect \`RBXScriptConnection\` handles when destroying temporary entities.
- Always fetch services via \`game:GetService("ServiceName")\` rather than indexing \`game.ServiceName\`.`,
  },
  {
    id: 'kb-lua-core',
    title: 'Lua 5.4 Metatables, OOP & Coroutines',
    domain: 'lua',
    tags: ['metatables', '__index', 'oop', 'coroutines', 'tables'],
    content: `# Lua 5.4 Core Patterns

## Metatable-Based Object Orientation
\`\`\`lua
local Vector2D = {}
Vector2D.__index = Vector2D

function Vector2D.new(x, y)
  return setmetatable({ x = x or 0, y = y or 0 }, Vector2D)
end

function Vector2D:length()
  return math.sqrt(self.x * self.x + self.y * self.y)
end

function Vector2D.__add(a, b)
  return Vector2D.new(a.x + b.x, a.y + b.y)
end
\`\`\`

## Weak Tables for Caches
Use \`setmetatable({}, { __mode = "k" })\` for weak keys or \`"v"\` for weak values so cached objects can be garbage-collected automatically when no external references remain.

## Coroutines
Coroutines provide cooperative multitasking via \`coroutine.create\`, \`coroutine.resume\`, and \`coroutine.yield\`. Prefer \`coroutine.wrap\` when you want errors propagated directly to the caller.`,
  },
  {
    id: 'kb-python-ml',
    title: 'Python AsyncIO, Typing & PyTorch Fine-Tuning Patterns',
    domain: 'python',
    tags: ['python', 'asyncio', 'typing', 'pytorch', 'lora', 'fastapi'],
    content: `# Python Engineering & Training Reference

## Modern Typing & Dataclasses
Use \`from __future__ import annotations\`, \`dataclass(slots=True)\`, and explicit union syntax (\`str | None\`) for readable, memory-efficient data models.

## Self-Hosted Inference Server Pattern (FastAPI)
To expose a custom CBBOSS AI model over HTTP SSE:
\`\`\`python
from fastapi import FastAPI
from fastapi.responses import StreamingResponse
import json

app = FastAPI()

@app.get("/health")
def health():
    return {"status": "ok", "models": ["cbboss-v0.1"]}

@app.post("/v1/infer")
async def infer(payload: dict):
    async def event_stream():
        # Replace with real tokenizer + model.generate streamer
        yield f"data: {json.dumps({'token': 'hello'})}\\n\\n"
        yield "data: [DONE]\\n\\n"
    return StreamingResponse(event_stream(), media_type="text/event-stream")
\`\`\`

## LoRA / QLoRA Fine-Tuning Checklist
1. Clean and deduplicate JSONL instruction/response pairs.
2. Separate train/validation splits (e.g. 95% / 5%) to detect overfitting.
3. Quantize base weights to 4-bit NF4 (\`BitsAndBytesConfig\`) when VRAM is constrained.
4. Target attention and MLP projection layers (\`q_proj\`, \`k_proj\`, \`v_proj\`, \`o_proj\`, \`gate_proj\`, \`up_proj\`, \`down_proj\`).
5. Save LoRA adapter weights separately from base weights and evaluate on held-out coding benchmarks before merging.`,
  },
  {
    id: 'kb-js-ts',
    title: 'JavaScript & TypeScript Streaming, Validation & Security',
    domain: 'javascript',
    tags: ['typescript', 'javascript', 'sse', 'zod', 'security', 'esm'],
    content: `# JavaScript & TypeScript Patterns

## Server-Sent Events (SSE) Streaming Client
When reading streamed tokens with \`fetch()\`:
\`\`\`ts
const reader = response.body!.getReader();
const decoder = new TextDecoder();
let buffer = '';

while (true) {
  const { value, done } = await reader.read();
  if (done) break;
  buffer += decoder.decode(value, { stream: true });
  const lines = buffer.split('\\n');
  buffer = lines.pop() ?? '';
  for (const line of lines) {
    if (line.startsWith('data:')) {
      const data = line.slice(5).trim();
      if (data === '[DONE]') return;
      const parsed = JSON.parse(data);
      // Handle parsed.token
    }
  }
}
\`\`\`

## Security Essentials
- Validate all HTTP request bodies with a schema library (e.g. Zod).
- Never render untrusted strings via \`innerHTML\` or \`dangerouslySetInnerHTML\`.
- Normalize and confine user-supplied file paths against a base directory before touching disk.
- Keep model server bearer tokens strictly in server-side environment variables or server-only config files.`,
  },
  {
    id: 'kb-cbboss-architecture',
    title: 'CBBOSS AI Independent Architecture Specification',
    domain: 'architecture',
    tags: ['cbboss', 'architecture', 'adapters', 'rag', 'jsonl', 'ollama', 'vllm'],
    content: `# CBBOSS AI Independent Architecture

## Design Principles
1. Zero dependency on closed, hosted third-party AI APIs.
2. Every subsystem sits behind a replaceable TypeScript interface:
   - \`ModelAdapter\` (\`server/engine/ModelAdapter.ts\`): Connects to Ollama, llama.cpp, vLLM, TGI, or a custom CBBOSS server.
   - \`StorageAdapter\` (\`server/storage/store.ts\`): Defaults to atomic JSON files in \`./data\`, replaceable with SQLite or PostgreSQL.
   - \`RetrievalEngine\` (\`server/rag/retrieval.ts\`): Hybrid BM25 + TF-IDF cosine scorer over local chunked documents, upgradeable to dense vector embeddings.
3. Honest execution: If no local model server is connected, CBBOSS AI reports the disconnected state directly instead of fabricating responses.

## Custom CBBOSS Model Server Contract
- \`GET /health\` -> HTTP 200 JSON \`{ "status": "ok", "models": ["cbboss-v0.1"] }\`
- \`POST /v1/infer\` -> Request JSON \`{ "model": string, "messages": Array<{ role, content }>, "max_context_tokens": number, "stream": true }\`
- Response: \`text/event-stream\` lines \`data: {"token": "..."}\` terminated by \`data: [DONE]\`.`,
  },
  {
    id: 'kb-cpp-modern',
    title: 'Modern C++20 Memory Safety, RAII & Performance',
    domain: 'cpp',
    tags: ['cpp', 'c++20', 'raii', 'smart-pointers', 'std::vector', 'safety'],
    content: `# Modern C++20 Engineering Reference

## RAII & Smart Pointers
Prefer value semantics and \`std::unique_ptr\` / \`std::shared_ptr\` over raw \`new\` and \`delete\`. Never call unbounded C string APIs (\`gets\`, \`strcpy\`, \`strcat\`, \`sprintf\`); use \`std::string\`, \`std::string_view\`, and \`std::format\` or \`snprintf\`.

## Bounds & Const Correctness
- Use \`.at()\` when bounds checking is required on \`std::vector\` / \`std::array\`.
- Pass non-owning strings via \`std::string_view\` and large read-only objects via \`const T&\`.
- Avoid \`using namespace std;\` in headers to prevent symbol collisions.
- Compile with \`-Wall -Wextra -Wpedantic -fsanitize=address,undefined\` during testing.`,
  },
  {
    id: 'kb-csharp-dotnet',
    title: 'C# & .NET 8 Async Patterns, Nullability & Concurrency',
    domain: 'csharp',
    tags: ['csharp', 'dotnet', 'async', 'task', 'linq', 'security'],
    content: `# C# / .NET 8 Engineering Reference

## Async Best Practices
- Always return \`Task\` or \`Task<T>\` from async methods; reserve \`async void\` strictly for UI/event handlers so exceptions are never swallowed.
- Propagate \`CancellationToken\` through I/O-bound calls.
- Never block on async code with \`.Result\` or \`.Wait()\`.

## Safety & Collections
- Enable \`<Nullable>enable</Nullable>\` and use parameterized queries for all SQL access.
- Use \`ConcurrentDictionary\` or \`SemaphoreSlim\` for thread-safe shared state.
- Prefer \`using\` declarations for \`IDisposable\` resources.`,
  },
  {
    id: 'kb-java-modern',
    title: 'Java 17+ Records, Value Equality & Resource Safety',
    domain: 'java',
    tags: ['java', 'records', 'streams', 'concurrency', 'security'],
    content: `# Java 17+ Engineering Reference

## Records & Immutability
Use \`record\` types for immutable data carriers with compact constructor validation (\`Objects.requireNonNull\`).

## Common Pitfalls
- Always compare \`String\` values with \`.equals()\` or \`Objects.equals(a, b)\` instead of \`==\`.
- Match \`public class ClassName\` strictly to \`ClassName.java\`.
- Close streams and connections with \`try-with-resources\`.
- Prefer \`ProcessBuilder\` over \`Runtime.getRuntime().exec()\`.`,
  },
  {
    id: 'kb-web-html-css',
    title: 'Semantic HTML5, Accessibility & Modern CSS Architecture',
    domain: 'web',
    tags: ['html', 'css', 'accessibility', 'grid', 'flexbox', 'security'],
    content: `# Semantic HTML5 & Modern CSS Reference

## Semantic Structure & Accessibility
- Use landmark tags (\`<header>\`, \`<nav>\`, \`<main>\`, \`<section>\`, \`<footer>\`).
- Always provide descriptive \`alt\` text on \`<img>\` and visible \`:focus-visible\` states.
- Never use \`href="javascript:..."\` or unescaped \`innerHTML\` assignments with user data.

## CSS Layout & Maintainability
- Use CSS Grid for 2D page layouts and Flexbox for 1D alignment.
- Define design tokens with custom properties (\`:root { --surface: ... }\`).
- Respect \`@media (prefers-reduced-motion: reduce)\` for animations.`,
  },
];
