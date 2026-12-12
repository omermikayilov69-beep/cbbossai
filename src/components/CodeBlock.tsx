import { useState } from 'react';
import { Check, Copy, Download, FolderPlus } from 'lucide-react';
import { triggerDownload } from '../lib/api';

interface Token {
  type: 'plain' | 'keyword' | 'string' | 'comment' | 'number' | 'builtin' | 'type';
  value: string;
}

const LUA_KEYWORDS = new Set([
  'local', 'function', 'end', 'if', 'then', 'else', 'elseif', 'for', 'in', 'do',
  'while', 'repeat', 'until', 'return', 'break', 'continue', 'and', 'or', 'not',
  'true', 'false', 'nil', 'export', 'type',
]);

const LUA_BUILTINS = new Set([
  'game', 'workspace', 'script', 'task', 'table', 'string', 'math', 'os',
  'typeof', 'pcall', 'xpcall', 'warn', 'print', 'require', 'pairs', 'ipairs',
  'tostring', 'tonumber', 'setmetatable', 'Instance', 'Vector3', 'CFrame', 'Color3',
]);

const JS_KEYWORDS = new Set([
  'const', 'let', 'var', 'function', 'return', 'if', 'else', 'for', 'while', 'of',
  'in', 'async', 'await', 'import', 'export', 'from', 'default', 'class', 'extends',
  'new', 'try', 'catch', 'finally', 'throw', 'switch', 'case', 'break', 'continue',
  'true', 'false', 'null', 'undefined', 'interface', 'type', 'enum', 'readonly', 'as',
]);

const PY_KEYWORDS = new Set([
  'def', 'class', 'return', 'if', 'elif', 'else', 'for', 'in', 'while', 'with',
  'as', 'import', 'from', 'try', 'except', 'finally', 'raise', 'async', 'await',
  'yield', 'lambda', 'pass', 'break', 'continue', 'True', 'False', 'None', 'and',
  'or', 'not', 'is',
]);

const CFAMILY_KEYWORDS = new Set([
  'public', 'private', 'protected', 'class', 'struct', 'record', 'interface', 'enum',
  'namespace', 'using', 'import', 'package', 'static', 'final', 'sealed', 'readonly',
  'const', 'constexpr', 'virtual', 'override', 'void', 'int', 'long', 'double', 'float',
  'bool', 'boolean', 'char', 'auto', 'var', 'string', 'return', 'if', 'else', 'for',
  'foreach', 'while', 'do', 'switch', 'case', 'break', 'continue', 'new', 'delete',
  'try', 'catch', 'finally', 'throw', 'template', 'typename', 'noexcept', 'async',
  'await', 'true', 'false', 'null', 'nullptr', 'this', 'super', 'include',
]);

/**
 * Safe, pure-React syntax tokenizer (zero dangerouslySetInnerHTML).
 * Renders crisp monochrome + subtle silver tonal contrast suited to CBBOSS AI.
 */
export function tokenizeLine(line: string, lang: string): Token[] {
  const normalized = lang.toLowerCase();
  const isLua = normalized === 'lua' || normalized === 'luau';
  const isPy =
    normalized === 'python' ||
    normalized === 'py' ||
    normalized === 'yaml' ||
    normalized === 'yml' ||
    normalized === 'bash' ||
    normalized === 'sh';
  const isCFamily =
    normalized === 'cpp' ||
    normalized === 'c++' ||
    normalized === 'c' ||
    normalized === 'csharp' ||
    normalized === 'c#' ||
    normalized === 'cs' ||
    normalized === 'java';
  const isJson = normalized === 'json' || normalized === 'jsonl';

  const keywords = isLua
    ? LUA_KEYWORDS
    : isPy
      ? PY_KEYWORDS
      : isCFamily
        ? CFAMILY_KEYWORDS
        : JS_KEYWORDS;
  const tokens: Token[] = [];
  let i = 0;

  while (i < line.length) {
    // Line comments
    if (isLua && line[i] === '-' && line[i + 1] === '-') {
      tokens.push({ type: 'comment', value: line.slice(i) });
      break;
    }
    if (!isLua && !isPy && !isJson && line[i] === '/' && line[i + 1] === '/') {
      tokens.push({ type: 'comment', value: line.slice(i) });
      break;
    }
    if (isPy && line[i] === '#') {
      tokens.push({ type: 'comment', value: line.slice(i) });
      break;
    }

    // Quoted strings
    if (line[i] === '"' || line[i] === "'" || (!isPy && !isJson && line[i] === '`')) {
      const quote = line[i];
      let j = i + 1;
      while (j < line.length) {
        if (line[j] === '\\') {
          j += 2;
          continue;
        }
        if (line[j] === quote) {
          j++;
          break;
        }
        j++;
      }
      tokens.push({ type: 'string', value: line.slice(i, j) });
      i = j;
      continue;
    }

    // Numbers
    if (/[0-9]/.test(line[i]) && (i === 0 || !/[a-zA-Z0-9_]/.test(line[i - 1]))) {
      let j = i;
      while (j < line.length && /[0-9a-fA-Fx._eE-]/.test(line[j])) {
        j++;
      }
      tokens.push({ type: 'number', value: line.slice(i, j) });
      i = j;
      continue;
    }

    // Identifiers / keywords
    if (/[a-zA-Z_]/.test(line[i])) {
      let j = i;
      while (j < line.length && /[a-zA-Z0-9_]/.test(line[j])) {
        j++;
      }
      const word = line.slice(i, j);
      if (keywords.has(word)) {
        tokens.push({ type: 'keyword', value: word });
      } else if (isLua && LUA_BUILTINS.has(word)) {
        tokens.push({ type: 'builtin', value: word });
      } else if (/^[A-Z][a-zA-Z0-9]+$/.test(word)) {
        tokens.push({ type: 'type', value: word });
      } else {
        tokens.push({ type: 'plain', value: word });
      }
      i = j;
      continue;
    }

    // Plain characters grouped
    let j = i + 1;
    while (
      j < line.length &&
      !/[a-zA-Z0-9_"'`#/-]/.test(line[j])
    ) {
      j++;
    }
    tokens.push({ type: 'plain', value: line.slice(i, j) });
    i = j;
  }

  return tokens;
}

const TOKEN_CLASSES: Record<Token['type'], string> = {
  plain: 'text-neutral-200',
  keyword: 'text-white font-semibold',
  string: 'text-neutral-300',
  comment: 'text-neutral-500 italic',
  number: 'text-neutral-100',
  builtin: 'text-neutral-200 underline decoration-white/20 underline-offset-2',
  type: 'text-neutral-100',
};

interface CodeBlockProps {
  code: string;
  language?: string;
  filename?: string;
  showLineNumbers?: boolean;
  maxHeightClass?: string;
  onSendToWorkspace?: (code: string, language: string) => void;
}

export function CodeBlock({
  code,
  language = 'plaintext',
  filename,
  showLineNumbers = false,
  maxHeightClass = 'max-h-[480px]',
  onSendToWorkspace,
}: CodeBlockProps) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // Clipboard blocked in some iframe states
    }
  };

  const handleDownload = () => {
    const extMap: Record<string, string> = {
      luau: 'luau',
      lua: 'lua',
      python: 'py',
      py: 'py',
      javascript: 'js',
      js: 'js',
      typescript: 'ts',
      ts: 'ts',
      json: 'json',
      yaml: 'yaml',
      yml: 'yaml',
      bash: 'sh',
      markdown: 'md',
    };
    const ext = extMap[language.toLowerCase()] ?? 'txt';
    triggerDownload(filename || `cbboss_snippet.${ext}`, code);
  };

  const lines = code.replace(/\n$/, '').split('\n');

  return (
    <div className="my-3 overflow-hidden rounded-lg border border-white/10 bg-[#0b0b0b]">
      <div className="flex items-center justify-between gap-4 border-b border-white/[0.08] bg-white/[0.025] px-3.5 py-2">
        <span className="truncate font-mono text-xs text-neutral-400">
          {filename ? `${filename} · ${language}` : language}
        </span>
        <div className="flex items-center gap-1 shrink-0">
          {onSendToWorkspace && (
            <button
              type="button"
              onClick={() => onSendToWorkspace(code, language)}
              className="inline-flex items-center gap-1.5 rounded px-2 py-1 text-xs text-neutral-300 transition-colors hover:bg-white/10 hover:text-white whitespace-nowrap shrink-0"
              title="Open in Code Workspace"
            >
              <FolderPlus className="h-3.5 w-3.5" />
              <span>Workspace</span>
            </button>
          )}
          <button
            type="button"
            onClick={handleDownload}
            className="inline-flex items-center gap-1.5 rounded px-2 py-1 text-xs text-neutral-300 transition-colors hover:bg-white/10 hover:text-white whitespace-nowrap shrink-0"
            title="Download file"
          >
            <Download className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Download</span>
          </button>
          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex items-center gap-1.5 rounded px-2 py-1 text-xs text-neutral-300 transition-colors hover:bg-white/10 hover:text-white whitespace-nowrap shrink-0"
            title="Copy code"
          >
            {copied ? <Check className="h-3.5 w-3.5 text-white" /> : <Copy className="h-3.5 w-3.5" />}
            <span>{copied ? 'Copied' : 'Copy'}</span>
          </button>
        </div>
      </div>

      <div className={`overflow-auto p-3.5 font-mono text-[13px] leading-6 ${maxHeightClass}`}>
        <pre className="m-0">
          <code>
            {lines.map((line, idx) => {
              const tokens = tokenizeLine(line, language);
              return (
                <div key={idx} className="table-row">
                  {showLineNumbers && (
                    <span className="table-cell select-none pr-4 text-right text-xs text-neutral-600 tabular-nums">
                      {idx + 1}
                    </span>
                  )}
                  <span className="table-cell whitespace-pre">
                    {tokens.length === 0 ? ' ' : null}
                    {tokens.map((t, ti) => (
                      <span key={ti} className={TOKEN_CLASSES[t.type]}>
                        {t.value}
                      </span>
                    ))}
                  </span>
                </div>
              );
            })}
          </code>
        </pre>
      </div>
    </div>
  );
}
