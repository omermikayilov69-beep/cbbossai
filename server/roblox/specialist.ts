import type {
  LuauAuditFinding,
  LuauAuditResult,
  RobloxTemplate,
} from '../../src/shared/types.ts';

/**
 * Deterministic static security, reliability, and performance analyzer for Roblox Luau scripts.
 * Produces real rule-based diagnostics (never simulated LLM output).
 */
export function auditLuauCode(source: string): LuauAuditResult {
  const lines = source.split(/\r?\n/);
  const findings: LuauAuditFinding[] = [];
  let seq = 1;

  const push = (item: Omit<LuauAuditFinding, 'id'>) => {
    findings.push({ id: `luau-${seq++}`, ...item });
  };

  // Detect type-checking directive
  let strictMode: LuauAuditResult['strictMode'] = 'unspecified';
  const firstNonEmpty = lines.find((l) => l.trim().length > 0)?.trim() ?? '';
  if (firstNonEmpty.startsWith('--!strict')) strictMode = 'strict';
  else if (firstNonEmpty.startsWith('--!nonstrict')) strictMode = 'nonstrict';
  else if (firstNonEmpty.startsWith('--!nocheck')) strictMode = 'nocheck';

  if (strictMode === 'unspecified') {
    push({
      rule: 'luau-strict-directive',
      severity: 'info',
      category: 'typing',
      line: 1,
      snippet: firstNonEmpty.slice(0, 80) || '(empty line)',
      message: 'Missing Luau type-checking directive at top of script.',
      recommendation: 'Add `--!strict` on line 1 to catch nil dereferences and mismatched types statically.',
    });
  } else if (strictMode === 'nocheck') {
    push({
      rule: 'luau-nocheck',
      severity: 'warning',
      category: 'typing',
      line: 1,
      snippet: firstNonEmpty.slice(0, 80),
      message: 'Type checking is disabled with `--!nocheck`.',
      recommendation: 'Switch to `--!strict` or `--!nonstrict` for production gameplay scripts.',
    });
  }

  let hasOnServerEvent = false;
  let onServerEventLine = 0;

  lines.forEach((rawLine, idx) => {
    const lineNum = idx + 1;
    // Strip single-line comments for pattern checks (keeping string literals intact roughly)
    const trimmed = rawLine.trim();
    if (trimmed.startsWith('--')) return;
    const codePart = rawLine.split('--')[0] ?? rawLine;
    const snippet = trimmed.slice(0, 100);

    // 1. Dynamic code execution
    if (/\bloadstring\s*\(/.test(codePart)) {
      push({
        rule: 'security-loadstring',
        severity: 'error',
        category: 'security',
        line: lineNum,
        snippet,
        message: 'Use of `loadstring()` detected.',
        recommendation: 'Avoid dynamic code execution. Replace with static ModuleScripts or explicit command dispatch tables.',
      });
    }

    // 2. Deprecated global wait/spawn/delay
    if (/(?<![.\w:])wait\s*\(/.test(codePart)) {
      push({
        rule: 'deprecated-wait',
        severity: 'warning',
        category: 'deprecated',
        line: lineNum,
        snippet,
        message: 'Legacy global `wait()` is deprecated and subject to throttling.',
        recommendation: 'Replace `wait(...)` with `task.wait(...)`.',
      });
    }
    if (/(?<![.\w:])spawn\s*\(/.test(codePart)) {
      push({
        rule: 'deprecated-spawn',
        severity: 'warning',
        category: 'deprecated',
        line: lineNum,
        snippet,
        message: 'Legacy global `spawn()` adds an artificial delay before executing.',
        recommendation: 'Replace `spawn(fn)` with `task.spawn(fn)` or `task.defer(fn)`.',
      });
    }
    if (/(?<![.\w:])delay\s*\(/.test(codePart)) {
      push({
        rule: 'deprecated-delay',
        severity: 'warning',
        category: 'deprecated',
        line: lineNum,
        snippet,
        message: 'Legacy global `delay()` is deprecated.',
        recommendation: 'Replace `delay(t, fn)` with `task.delay(t, fn)`.',
      });
    }

    // 3. Direct indexing of services on game instead of GetService
    const serviceMatch = /\bgame\.(Players|Workspace|ReplicatedStorage|ServerStorage|ServerScriptService|RunService|UserInputService|TweenService|HttpService|DataStoreService|CollectionService|Lighting|StarterGui|Debris)\b/.exec(
      codePart
    );
    if (serviceMatch) {
      push({
        rule: 'service-direct-index',
        severity: 'warning',
        category: 'reliability',
        line: lineNum,
        snippet,
        message: `Direct service access \`game.${serviceMatch[1]}\` breaks if a service is renamed or not yet initialized.`,
        recommendation: `Use \`game:GetService("${serviceMatch[1]}")\` instead.`,
      });
    }

    // 4. InvokeClient hang risk
    if (/:InvokeClient\s*\(/.test(codePart)) {
      push({
        rule: 'security-invoke-client',
        severity: 'error',
        category: 'security',
        line: lineNum,
        snippet,
        message: '`RemoteFunction:InvokeClient()` allows a malicious client to yield the server thread indefinitely.',
        recommendation: 'Replace with one-way `RemoteEvent:FireClient()` and a validated response event with a server timeout.',
      });
    }

    // 5. SetAsync without warning about race conditions
    if (/:SetAsync\s*\(/.test(codePart)) {
      push({
        rule: 'datastore-setasync',
        severity: 'warning',
        category: 'reliability',
        line: lineNum,
        snippet,
        message: '`DataStore:SetAsync()` overwrites stored data blindly and can cause data loss on server hops.',
        recommendation: 'Prefer `DataStore:UpdateAsync()` wrapped in `pcall()` with version/session checks.',
      });
    }

    // 6. Track OnServerEvent presence
    if (/\.OnServerEvent\s*:\s*Connect/.test(codePart)) {
      hasOnServerEvent = true;
      onServerEventLine = lineNum;
    }

    // 7. Tight `while true do` without visible yield in next 32 lines
    if (/\bwhile\s+true\s+do\b/.test(codePart)) {
      const windowText = lines.slice(idx, Math.min(lines.length, idx + 32)).join('\n');
      if (!/(task\.wait|wait\s*\(|:Wait\s*\(|break\b|return\b)/.test(windowText)) {
        push({
          rule: 'perf-infinite-loop',
          severity: 'error',
          category: 'performance',
          line: lineNum,
          snippet,
          message: '`while true do` loop has no visible yield (`task.wait` / `:Wait()`) or exit in nearby lines.',
          recommendation: 'Add `task.wait(...)` or drive periodic logic with `RunService.Heartbeat` to avoid script timeout exhaustion.',
        });
      }
    }

    // 8. Deprecated :connect (lowercase) or :remove()
    if (/:connect\s*\(/.test(codePart)) {
      push({
        rule: 'deprecated-connect',
        severity: 'info',
        category: 'deprecated',
        line: lineNum,
        snippet,
        message: 'Lowercase `:connect()` is deprecated.',
        recommendation: 'Use PascalCase `:Connect()`.',
      });
    }
    if (/:remove\s*\(\s*\)/.test(codePart)) {
      push({
        rule: 'deprecated-remove',
        severity: 'warning',
        category: 'deprecated',
        line: lineNum,
        snippet,
        message: '`:remove()` only sets Parent to nil and does not disconnect events.',
        recommendation: 'Use `:Destroy()` to properly clean up instances and connections.',
      });
    }

    // 9. Instance.new with second parent argument
    if (/Instance\.new\s*\(\s*["'][^"']+["']\s*,/.test(codePart)) {
      push({
        rule: 'perf-instance-parent-arg',
        severity: 'info',
        category: 'performance',
        line: lineNum,
        snippet,
        message: 'Passing the parent argument directly to `Instance.new(className, parent)` triggers extra property replication/physics overhead.',
        recommendation: 'Configure all properties first, then assign `instance.Parent = target` last.',
      });
    }
  });

  // File-level checks
  if (hasOnServerEvent && !/\btypeof\s*\(/.test(source) && !/\btype\s*\(/.test(source)) {
    push({
      rule: 'security-remote-validation',
      severity: 'error',
      category: 'security',
      line: onServerEventLine,
      snippet: lines[onServerEventLine - 1]?.trim().slice(0, 100) || 'OnServerEvent:Connect',
      message: '`OnServerEvent` handler found with no `typeof()` runtime parameter validation in the script.',
      recommendation: 'Exploiters can send arbitrary types (tables, NaN, nil, wrong instances). Validate every client argument with `typeof(...)` and enforce server-side bounds and cooldowns.',
    });
  }

  if (
    /DataStoreService/.test(source) &&
    /:(GetAsync|SetAsync|UpdateAsync|RemoveAsync)\s*\(/.test(source) &&
    !/\bpcall\s*\(/.test(source)
  ) {
    push({
      rule: 'datastore-missing-pcall',
      severity: 'error',
      category: 'reliability',
      line: 1,
      snippet: 'DataStoreService call without pcall()',
      message: 'DataStore network request detected without `pcall()` error handling.',
      recommendation: 'Always wrap DataStore calls in `pcall()` with retry/backoff logic because Roblox DataStore APIs can throw under load.',
    });
  }

  const summary = {
    errors: findings.filter((f) => f.severity === 'error').length,
    warnings: findings.filter((f) => f.severity === 'warning').length,
    info: findings.filter((f) => f.severity === 'info').length,
  };

  return {
    findings,
    lineCount: lines.length,
    strictMode,
    summary,
  };
}

export const ROBLOX_TEMPLATES: RobloxTemplate[] = [
  {
    id: 'tpl-secure-shop',
    name: 'Secure Server-Authoritative Shop',
    category: 'Economy',
    description:
      'Complete client-server item purchase system with shared item catalog, per-player rate limiting, strict runtime parameter validation, and zero client trust.',
    securityNotes: [
      'Client sends only itemId (never price or balance).',
      'Server validates typeof(itemId) == "string" and verifies catalog membership.',
      'Per-player cooldown map cleaned up automatically on PlayerRemoving.',
    ],
    files: [
      {
        path: 'ReplicatedStorage/Shared/ItemCatalog.luau',
        location: 'ReplicatedStorage.Shared',
        scriptType: 'ModuleScript',
        content: `--!strict
export type CatalogItem = {
	Id: string,
	DisplayName: string,
	Price: number,
	Category: "Weapon" | "Consumable" | "Cosmetic",
}

local ItemCatalog: { [string]: CatalogItem } = {
	IronSword = {
		Id = "IronSword",
		DisplayName = "Iron Sword",
		Price = 250,
		Category = "Weapon",
	},
	MedKit = {
		Id = "MedKit",
		DisplayName = "Field MedKit",
		Price = 75,
		Category = "Consumable",
	},
	ObsidianCloak = {
		Id = "ObsidianCloak",
		DisplayName = "Obsidian Cloak",
		Price = 600,
		Category = "Cosmetic",
	},
}

return table.freeze(ItemCatalog)
`,
      },
      {
        path: 'ServerScriptService/ShopServer.server.luau',
        location: 'ServerScriptService',
        scriptType: 'Script',
        content: `--!strict
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")

local ItemCatalog = require(ReplicatedStorage.Shared.ItemCatalog)

local remotes = ReplicatedStorage:FindFirstChild("Remotes") :: Folder
if not remotes then
	remotes = Instance.new("Folder")
	remotes.Name = "Remotes"
	remotes.Parent = ReplicatedStorage
end

local purchaseRemote = Instance.new("RemoteEvent")
purchaseRemote.Name = "PurchaseItem"
purchaseRemote.Parent = remotes

local COOLDOWN_SECONDS = 0.6
local lastPurchaseTime: { [number]: number } = {}
local balances: { [number]: number } = {}

Players.PlayerAdded:Connect(function(player: Player)
	balances[player.UserId] = 500 -- Replace with DataStore load in production
end)

Players.PlayerRemoving:Connect(function(player: Player)
	lastPurchaseTime[player.UserId] = nil
	balances[player.UserId] = nil
end)

purchaseRemote.OnServerEvent:Connect(function(player: Player, rawItemId: unknown)
	local now = os.clock()
	if (now - (lastPurchaseTime[player.UserId] or 0)) < COOLDOWN_SECONDS then
		return
	end
	lastPurchaseTime[player.UserId] = now

	if typeof(rawItemId) ~= "string" or #rawItemId > 64 then
		return
	end

	local item = ItemCatalog[rawItemId]
	if not item then
		purchaseRemote:FireClient(player, false, "Unknown item.")
		return
	end

	local currentBalance = balances[player.UserId] or 0
	if currentBalance < item.Price then
		purchaseRemote:FireClient(player, false, "Insufficient funds.")
		return
	end

	balances[player.UserId] = currentBalance - item.Price
	-- Grant item to server-side inventory here
	purchaseRemote:FireClient(player, true, item.Id, balances[player.UserId])
end)
`,
      },
      {
        path: 'StarterPlayerScripts/ShopClient.client.luau',
        location: 'StarterPlayer.StarterPlayerScripts',
        scriptType: 'LocalScript',
        content: `--!strict
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local remotes = ReplicatedStorage:WaitForChild("Remotes")
local purchaseRemote = remotes:WaitForChild("PurchaseItem") :: RemoteEvent

local ShopClient = {}

function ShopClient.RequestPurchase(itemId: string)
	purchaseRemote:FireServer(itemId)
end

purchaseRemote.OnClientEvent:Connect(function(success: boolean, info: string, remainingBalance: number?)
	if success then
		print(("[Shop] Purchased %s. Remaining balance: %d"):format(info, remainingBalance or 0))
	else
		warn("[Shop] Purchase declined:", info)
	end
end)

return ShopClient
`,
      },
    ],
  },
  {
    id: 'tpl-round-loop',
    name: 'Round-Based Game Loop Manager',
    category: 'Core Systems',
    description:
      'Clean state-machine round controller (Intermission, Active, Cleanup) using ReplicatedStorage attributes for efficient UI syncing without spamming RemoteEvents.',
    securityNotes: [
      'Round state and timers are strictly server-controlled via Attributes.',
      'Minimum player count verified before transitioning to Active state.',
    ],
    files: [
      {
        path: 'ServerScriptService/RoundManager.server.luau',
        location: 'ServerScriptService',
        scriptType: 'Script',
        content: `--!strict
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")

export type RoundPhase = "Waiting" | "Intermission" | "Active" | "PostRound"

local MIN_PLAYERS = 2
local INTERMISSION_SEC = 15
local ROUND_DURATION_SEC = 120
local POST_ROUND_SEC = 8

local function setState(phase: RoundPhase, timeRemaining: number)
	ReplicatedStorage:SetAttribute("RoundPhase", phase)
	ReplicatedStorage:SetAttribute("RoundTimer", math.max(0, math.floor(timeRemaining)))
end

local function countdown(phase: RoundPhase, duration: number, shouldAbort: (() -> boolean)?): boolean
	for remaining = duration, 1, -1 do
		if shouldAbort and shouldAbort() then
			return false
		end
		setState(phase, remaining)
		task.wait(1)
	end
	setState(phase, 0)
	return true
end

task.spawn(function()
	while true do
		if #Players:GetPlayers() < MIN_PLAYERS then
			setState("Waiting", 0)
			task.wait(1)
			continue
		end

		local ready = countdown("Intermission", INTERMISSION_SEC, function()
			return #Players:GetPlayers() < MIN_PLAYERS
		end)
		if not ready then
			continue
		end

		-- Spawn active players into arena here
		countdown("Active", ROUND_DURATION_SEC, function()
			return #Players:GetPlayers() < 1
		end)

		-- Award winners and clean up arena here
		countdown("PostRound", POST_ROUND_SEC, nil)
	end
end)
`,
      },
      {
        path: 'StarterPlayerScripts/RoundHudListener.client.luau',
        location: 'StarterPlayer.StarterPlayerScripts',
        scriptType: 'LocalScript',
        content: `--!strict
local ReplicatedStorage = game:GetService("ReplicatedStorage")

local function refreshHud()
	local phase = ReplicatedStorage:GetAttribute("RoundPhase") or "Waiting"
	local timer = ReplicatedStorage:GetAttribute("RoundTimer") or 0
	-- Bind to your ScreenGui TextLabels here
	print(("[HUD] %s (%ds)"):format(tostring(phase), tonumber(timer) or 0))
end

ReplicatedStorage:GetAttributeChangedSignal("RoundPhase"):Connect(refreshHud)
ReplicatedStorage:GetAttributeChangedSignal("RoundTimer"):Connect(refreshHud)
refreshHud()
`,
      },
    ],
  },
  {
    id: 'tpl-combat-remotes',
    name: 'Server-Validated Melee Hit Framework',
    category: 'Combat',
    description:
      'Distance-checked, raycast-friendly melee hit validation with cooldown enforcement, NaN guards, and humanoid ownership verification.',
    securityNotes: [
      'Server computes distance between attacker and target HumanoidRootPart.',
      'Rejects self-damage, dead targets, and out-of-range spoofed hits.',
      'Enforces attack cooldown independently on the server.',
    ],
    files: [
      {
        path: 'ServerScriptService/MeleeServer.server.luau',
        location: 'ServerScriptService',
        scriptType: 'Script',
        content: `--!strict
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")

local remotes = ReplicatedStorage:FindFirstChild("Remotes") :: Folder
if not remotes then
	remotes = Instance.new("Folder")
	remotes.Name = "Remotes"
	remotes.Parent = ReplicatedStorage
end

local attackRemote = Instance.new("RemoteEvent")
attackRemote.Name = "MeleeAttack"
attackRemote.Parent = remotes

local MAX_REACH_STUDS = 12
local ATTACK_COOLDOWN = 0.45
local BASE_DAMAGE = 20

local lastSwing: { [number]: number } = {}

Players.PlayerRemoving:Connect(function(player: Player)
	lastSwing[player.UserId] = nil
end)

attackRemote.OnServerEvent:Connect(function(player: Player, targetCharacter: unknown)
	local now = os.clock()
	if (now - (lastSwing[player.UserId] or 0)) < ATTACK_COOLDOWN then
		return
	end
	lastSwing[player.UserId] = now

	if typeof(targetCharacter) ~= "Instance" or not targetCharacter:IsA("Model") then
		return
	end

	local attackerChar = player.Character
	if not attackerChar or attackerChar == targetCharacter then
		return
	end

	local attackerRoot = attackerChar:FindFirstChild("HumanoidRootPart")
	local attackerHum = attackerChar:FindFirstChildOfClass("Humanoid")
	local targetRoot = targetCharacter:FindFirstChild("HumanoidRootPart")
	local targetHum = targetCharacter:FindFirstChildOfClass("Humanoid")

	if
		not attackerRoot
		or not attackerRoot:IsA("BasePart")
		or not attackerHum
		or attackerHum.Health <= 0
		or not targetRoot
		or not targetRoot:IsA("BasePart")
		or not targetHum
		or targetHum.Health <= 0
	then
		return
	end

	local distance = (attackerRoot.Position - targetRoot.Position).Magnitude
	if distance ~= distance or distance > MAX_REACH_STUDS then
		return
	end

	targetHum:TakeDamage(BASE_DAMAGE)
end)
`,
      },
    ],
  },
];
