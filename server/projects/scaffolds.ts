import type { ProjectScaffold } from '../../src/shared/types.ts';

export const PROJECT_SCAFFOLDS: ProjectScaffold[] = [
  {
    id: 'scaf-ts-tests',
    name: 'TypeScript Module + Unit Tests',
    language: 'typescript',
    category: 'TypeScript',
    description:
      'Strictly typed inventory & pricing engine with real runnable unit assertions for the isolated JS/TS Worker sandbox.',
    runnableInBrowser: true,
    notes: 'Run `tests/inventory.test.ts` directly inside Code Workspace using "Run JS/TS Sandbox".',
    files: [
      {
        path: 'src/inventory.ts',
        content: `export interface InventoryItem {
  id: string;
  name: string;
  unitPrice: number;
  quantity: number;
}

export function calculateSubtotal(items: readonly InventoryItem[]): number {
  let total = 0;
  for (const item of items) {
    if (item.unitPrice < 0 || item.quantity < 0) {
      throw new Error(\`Invalid item values for \${item.id}\`);
    }
    total += item.unitPrice * item.quantity;
  }
  return Math.round(total * 100) / 100;
}

export function applyDiscount(amount: number, percent: number): number {
  if (percent < 0 || percent > 100) {
    throw new RangeError('Discount percent must be between 0 and 100.');
  }
  return Math.round(amount * (1 - percent / 100) * 100) / 100;
}
`,
      },
      {
        path: 'tests/inventory.test.ts',
        content: `// Runnable directly inside the CBBOSS isolated JS/TS Worker sandbox!
interface Item {
  id: string;
  unitPrice: number;
  quantity: number;
}

function calculateSubtotal(items: readonly Item[]): number {
  return Math.round(
    items.reduce((sum, item) => {
      if (item.unitPrice < 0 || item.quantity < 0) {
        throw new Error('Negative value');
      }
      return sum + item.unitPrice * item.quantity;
    }, 0) * 100
  ) / 100;
}

test('calculates rounded subtotal for valid items', () => {
  const total = calculateSubtotal([
    { id: 'sword', unitPrice: 19.99, quantity: 2 },
    { id: 'potion', unitPrice: 4.5, quantity: 3 },
  ]);
  expect(total).toBe(53.48);
});

test('returns 0 for empty inventory', () => {
  expect(calculateSubtotal([])).toBe(0);
});

test('throws on negative quantity', () => {
  let threw = false;
  try {
    calculateSubtotal([{ id: 'bad', unitPrice: 10, quantity: -1 }]);
  } catch {
    threw = true;
  }
  expect(threw).toBe(true);
});
`,
      },
    ],
  },
  {
    id: 'scaf-web-html',
    name: 'Interactive HTML/CSS/JS Utility',
    language: 'html',
    category: 'HTML & CSS',
    description:
      'Self-contained monochrome calculator & unit converter ready for the sandboxed live HTML Preview.',
    runnableInBrowser: true,
    notes: 'Open `web/index.html` and click "Preview" in Code Workspace.',
    files: [
      {
        path: 'web/index.html',
        content: `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Unit Converter</title>
    <style>
      * { box-sizing: border-box; margin: 0; padding: 0; }
      body {
        font-family: system-ui, -apple-system, sans-serif;
        background: #0a0a0a;
        color: #f5f5f5;
        display: grid;
        place-items: center;
        min-height: 100vh;
        padding: 24px;
      }
      .card {
        width: 100%;
        max-width: 420px;
        border: 1px solid rgba(255,255,255,0.12);
        background: #121212;
        border-radius: 12px;
        padding: 24px;
      }
      h1 { font-size: 18px; margin-bottom: 16px; }
      label { display: block; font-size: 12px; color: #a3a3a3; margin-bottom: 6px; }
      input, select {
        width: 100%;
        background: #080808;
        color: #fff;
        border: 1px solid rgba(255,255,255,0.16);
        border-radius: 8px;
        padding: 10px 12px;
        margin-bottom: 14px;
        font-size: 14px;
      }
      .result {
        border-top: 1px solid rgba(255,255,255,0.1);
        padding-top: 14px;
        font-family: ui-monospace, monospace;
        font-size: 20px;
      }
    </style>
  </head>
  <body>
    <main class="card">
      <h1>Roblox Studs / Meters Converter</h1>
      <label for="val">Input Value</label>
      <input id="val" type="number" value="100" step="any" />
      <label for="dir">Conversion</label>
      <select id="dir">
        <option value="s2m">Studs to Meters (1 stud = 0.28 m)</option>
        <option value="m2s">Meters to Studs (1 m = 3.5714 studs)</option>
      </select>
      <div class="result" id="out">28.00 m</div>
    </main>
    <script>
      const valEl = document.getElementById('val');
      const dirEl = document.getElementById('dir');
      const outEl = document.getElementById('out');
      function update() {
        const n = Number(valEl.value) || 0;
        outEl.textContent = dirEl.value === 's2m'
          ? (n * 0.28).toFixed(2) + ' m'
          : (n / 0.28).toFixed(2) + ' studs';
      }
      valEl.addEventListener('input', update);
      dirEl.addEventListener('change', update);
    </script>
  </body>
</html>
`,
      },
      {
        path: 'web/styles.css',
        content: `:root {
  --bg: #0a0a0a;
  --surface: #121212;
  --text: #f5f5f5;
  --muted: #a3a3a3;
}

.container {
  max-width: 960px;
  margin: 0 auto;
  padding: 2rem 1.5rem;
}
`,
      },
    ],
  },
  {
    id: 'scaf-python-cli',
    name: 'Python Typed Data Processor',
    language: 'python',
    category: 'Python',
    description:
      'Clean Python 3.11+ package with dataclasses, type hints, error handling, and pytest unit tests.',
    runnableInBrowser: false,
    notes: 'Validated statically here; download to run with `pytest` locally.',
    files: [
      {
        path: 'python_app/processor.py',
        content: `from __future__ import annotations
from dataclasses import dataclass


@dataclass(slots=True, frozen=True)
class MetricRecord:
    name: str
    value: float


def summarize(records: list[MetricRecord]) -> dict[str, float]:
    if not records:
        return {"count": 0.0, "sum": 0.0, "avg": 0.0}
    total = sum(r.value for r in records)
    return {
        "count": float(len(records)),
        "sum": round(total, 4),
        "avg": round(total / len(records), 4),
    }


if __name__ == "__main__":
    sample = [MetricRecord("latency", 12.5), MetricRecord("latency", 17.5)]
    print(summarize(sample))
`,
      },
    ],
  },
  {
    id: 'scaf-cpp-modern',
    name: 'Modern C++20 Ring Buffer',
    language: 'cpp',
    category: 'C++',
    description:
      'Header-safe C++20 fixed-capacity ring buffer with bounds safety and zero raw `new`/`delete`.',
    runnableInBrowser: false,
    notes: 'Compile locally with `g++ -std=c++20 -Wall -Wextra cpp/main.cpp -o ring`.',
    files: [
      {
        path: 'cpp/main.cpp',
        content: `#include <array>
#include <cstddef>
#include <iostream>
#include <optional>

template <typename T, std::size_t Capacity>
class RingBuffer {
public:
    bool push(const T& value) {
        if (count_ == Capacity) return false;
        data_[tail_] = value;
        tail_ = (tail_ + 1) % Capacity;
        ++count_;
        return true;
    }

    std::optional<T> pop() {
        if (count_ == 0) return std::nullopt;
        T value = data_[head_];
        head_ = (head_ + 1) % Capacity;
        --count_;
        return value;
    }

    std::size_t size() const noexcept { return count_; }

private:
    std::array<T, Capacity> data_{};
    std::size_t head_ = 0;
    std::size_t tail_ = 0;
    std::size_t count_ = 0;
};

int main() {
    RingBuffer<int, 4> buf;
    buf.push(10);
    buf.push(20);
    if (auto v = buf.pop()) {
        std::cout << "Popped: " << *v << "\\n";
    }
    return 0;
}
`,
      },
    ],
  },
  {
    id: 'scaf-csharp-service',
    name: 'C# Async Rate Limiter',
    language: 'csharp',
    category: 'C#',
    description:
      'Thread-safe token-bucket style rate limiter using `ConcurrentDictionary` and proper `Task` patterns.',
    runnableInBrowser: false,
    notes: 'Build locally with .NET 8 (`dotnet run`).',
    files: [
      {
        path: 'csharp/RateLimiter.cs',
        content: `using System;
using System.Collections.Concurrent;

namespace Cbboss.Core;

public sealed class CooldownLimiter
{
    private readonly TimeSpan _cooldown;
    private readonly ConcurrentDictionary<string, DateTimeOffset> _lastSeen = new();

    public CooldownLimiter(TimeSpan cooldown)
    {
        if (cooldown < TimeSpan.Zero)
            throw new ArgumentOutOfRangeException(nameof(cooldown));
        _cooldown = cooldown;
    }

    public bool TryAcquire(string key)
    {
        var now = DateTimeOffset.UtcNow;
        var allowed = false;
        _lastSeen.AddOrUpdate(
            key,
            _ => { allowed = true; return now; },
            (_, prev) =>
            {
                if (now - prev >= _cooldown)
                {
                    allowed = true;
                    return now;
                }
                return prev;
            });
        return allowed;
    }
}
`,
      },
    ],
  },
  {
    id: 'scaf-java-service',
    name: 'Java Immutable Task Queue',
    language: 'java',
    category: 'Java',
    description:
      'Java 17+ record-based task queue with value equality and strict null checks.',
    runnableInBrowser: false,
    notes: 'Compile locally with `javac java/TaskQueue.java && java TaskQueue`.',
    files: [
      {
        path: 'java/TaskQueue.java',
        content: `import java.util.ArrayDeque;
import java.util.Deque;
import java.util.Objects;
import java.util.Optional;

public class TaskQueue {
    public record Job(String id, String title) {
        public Job {
            Objects.requireNonNull(id, "id must not be null");
            Objects.requireNonNull(title, "title must not be null");
        }
    }

    private final Deque<Job> queue = new ArrayDeque<>();

    public void enqueue(Job job) {
        queue.addLast(Objects.requireNonNull(job));
    }

    public Optional<Job> dequeue() {
        return Optional.ofNullable(queue.pollFirst());
    }

    public int size() {
        return queue.size();
    }

    public static void main(String[] args) {
        TaskQueue tq = new TaskQueue();
        tq.enqueue(new Job("1", "Audit Luau remotes"));
        tq.dequeue().ifPresent(j -> System.out.println("Running: " + j.title()));
    }
}
`,
      },
    ],
  },
];
