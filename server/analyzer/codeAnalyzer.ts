import path from 'node:path';
import { transformSync, version as esbuildVersion } from 'esbuild';
import type {
  CodeAnalysisResult,
  CodeAutoFixResult,
  CodeDiagnostic,
  SupportedCodeLanguage,
} from '../../src/shared/types.ts';
import { auditLuauCode } from '../roblox/specialist.ts';

export function normalizeLanguage(raw?: string, filePath?: string): SupportedCodeLanguage {
  const hint = (raw || '').toLowerCase().trim();
  const ext = filePath ? path.extname(filePath).toLowerCase() : '';

  if (hint === 'luau' || ext === '.luau') return 'luau';
  if (hint === 'lua' || ext === '.lua') return 'lua';
  if (hint === 'python' || hint === 'py' || ext === '.py') return 'python';
  if (hint === 'typescript' || hint === 'ts' || hint === 'tsx' || ext === '.ts' || ext === '.tsx') {
    return 'typescript';
  }
  if (
    hint === 'javascript' ||
    hint === 'js' ||
    hint === 'jsx' ||
    hint === 'mjs' ||
    ext === '.js' ||
    ext === '.jsx' ||
    ext === '.mjs'
  ) {
    return 'javascript';
  }
  if (
    hint === 'cpp' ||
    hint === 'c++' ||
    hint === 'cc' ||
    hint === 'cxx' ||
    hint === 'c' ||
    ext === '.cpp' ||
    ext === '.cc' ||
    ext === '.cxx' ||
    ext === '.hpp' ||
    ext === '.c' ||
    ext === '.h'
  ) {
    return 'cpp';
  }
  if (hint === 'csharp' || hint === 'c#' || hint === 'cs' || ext === '.cs') return 'csharp';
  if (hint === 'java' || ext === '.java') return 'java';
  if (hint === 'html' || hint === 'htm' || ext === '.html' || ext === '.htm') return 'html';
  if (hint === 'css' || ext === '.css') return 'css';
  if (hint === 'json' || hint === 'jsonl' || ext === '.json' || ext === '.jsonl') return 'json';
  if (hint === 'yaml' || hint === 'yml' || ext === '.yaml' || ext === '.yml') return 'yaml';
  if (hint === 'markdown' || hint === 'md' || ext === '.md') return 'markdown';
  return 'plaintext';
}

function checkBalancedDelimiters(
  source: string,
  options: {
    lineComment: string;
    allowBacktick?: boolean;
    allowTripleQuotes?: boolean;
    blockComment?: [string, string];
  },
  push: (d: Omit<CodeDiagnostic, 'id'>) => void
) {
  const lines = source.split(/\r?\n/);
  const stack: Array<{ ch: string; line: number; col: number }> = [];
  const pairs: Record<string, string> = { '(': ')', '[': ']', '{': '}' };
  const closers: Record<string, string> = { ')': '(', ']': '[', '}': '{' };

  let inBlockComment = false;
  let inLongString = false;
  let inTripleQuote: string | null = null;
  for (let li = 0; li < lines.length; li++) {
    const line = lines[li];
    let inQuote: string | null = null;

    for (let ci = 0; ci < line.length; ci++) {
      const ch = line[ci];
      const next = line[ci + 1] ?? '';

      if (inBlockComment && options.blockComment) {
        const endTok = options.blockComment[1];
        if (line.slice(ci, ci + endTok.length) === endTok) {
          inBlockComment = false;
          ci += endTok.length - 1;
        }
        continue;
      }

      if (inTripleQuote) {
        if (ch === '\\') {
          ci++;
          continue;
        }
        if (line.slice(ci, ci + 3) === inTripleQuote) {
          inTripleQuote = null;
          ci += 2;
        }
        continue;
      }

      if (inLongString) {
        if (line.slice(ci, ci + 2) === ']]') {
          inLongString = false;
          ci += 1;
        }
        continue;
      }

      if (inQuote) {
        if (ch === '\\') {
          ci++;
          continue;
        }
        if (ch === inQuote) {
          inQuote = null;
        }
        continue;
      }

      if (options.blockComment && line.slice(ci, ci + options.blockComment[0].length) === options.blockComment[0]) {
        inBlockComment = true;
        ci += options.blockComment[0].length - 1;
        continue;
      }

      if (options.lineComment === '--' && line.slice(ci, ci + 2) === '[[') {
        inLongString = true;
        ci += 1;
        continue;
      }

      if (options.lineComment && line.slice(ci, ci + options.lineComment.length) === options.lineComment) {
        break;
      }

      if (options.allowTripleQuotes && (line.slice(ci, ci + 3) === '"""' || line.slice(ci, ci + 3) === "'''")) {
        inTripleQuote = line.slice(ci, ci + 3);
        ci += 2;
        continue;
      }

      if (ch === '"' || ch === "'" || (options.allowBacktick && ch === '`')) {
        // Ignore single-quote char literals in C++ digit separators like 1'000
        if (ch === "'" && /\d/.test(line[ci - 1] || '') && /\d/.test(next)) continue;
        inQuote = ch;
        continue;
      }

      if (pairs[ch]) {
        stack.push({ ch, line: li + 1, col: ci + 1 });
      } else if (closers[ch]) {
        const top = stack.pop();
        if (!top || top.ch !== closers[ch]) {
          push({
            rule: 'syntax-unmatched-delimiter',
            severity: 'error',
            category: 'syntax',
            line: li + 1,
            column: ci + 1,
            snippet: line.trim().slice(0, 100),
            message: top
              ? `Mismatched closing \`${ch}\` (expected \`${pairs[top.ch]}\` for opener on line ${top.line}).`
              : `Unexpected closing \`${ch}\` with no matching opener.`,
            recommendation: `Check delimiter balance near line ${li + 1}.`,
          });
        }
      }
    }

    if (inQuote && inQuote !== '`') {
      push({
        rule: 'syntax-unclosed-string',
        severity: 'error',
        category: 'syntax',
        line: li + 1,
        snippet: line.trim().slice(0, 100),
        message: `Unclosed string literal (${inQuote}) on line ${li + 1}.`,
        recommendation: `Close the string literal with matching ${inQuote}.`,
      });
    }
  }

  for (const unclosed of stack.slice(-5)) {
    push({
      rule: 'syntax-unclosed-delimiter',
      severity: 'error',
      category: 'syntax',
      line: unclosed.line,
      column: unclosed.col,
      snippet: (lines[unclosed.line - 1] || '').trim().slice(0, 100),
      message: `Unclosed \`${unclosed.ch}\` opened at line ${unclosed.line}.`,
      recommendation: `Add a matching closing \`${pairs[unclosed.ch]}\`.`,
    });
  }
}

function checkLuaBlockBalance(
  source: string,
  push: (d: Omit<CodeDiagnostic, 'id'>) => void
) {
  const lines = source.split(/\r?\n/);
  const blockStack: Array<{ kw: string; line: number; isExpr?: boolean }> = [];
  let inLongComment = false;
  let inLongString = false;

  for (let i = 0; i < lines.length; i++) {
    let line = lines[i];
    if (inLongComment || inLongString) {
      const closeIdx = line.indexOf(']]');
      if (closeIdx === -1) continue;
      line = line.slice(closeIdx + 2);
      inLongComment = false;
      inLongString = false;
    }

    if (line.includes('--[[')) {
      const startIdx = line.indexOf('--[[');
      const endIdx = line.indexOf(']]', startIdx + 4);
      if (endIdx === -1) {
        line = line.slice(0, startIdx);
        inLongComment = true;
      } else {
        line = line.slice(0, startIdx) + ' ' + line.slice(endIdx + 2);
      }
    }

    // Strip single-line comments, long strings on same line, & quoted strings safely
    let stripped = line
      .replace(/--.*$/, '')
      .replace(/\[\[[\s\S]*?\]\]/g, '""')
      .replace(/"(?:\\.|[^"\\])*"/g, '""')
      .replace(/'(?:\\.|[^'\\])*'/g, "''")
      .replace(/`(?:\\.|[^`\\])*`/g, '``');

    if (stripped.includes('[[')) {
      const idx = stripped.indexOf('[[');
      inLongString = true;
      stripped = stripped.slice(0, idx);
    }

    const tokenRegex = /\b(function|if|then|else|elseif|for|while|do|repeat|until|end)\b/g;
    let match: RegExpExecArray | null;
    while ((match = tokenRegex.exec(stripped)) !== null) {
      const tok = match[1];
      const before = stripped.slice(0, match.index);
      if (tok === 'function') {
        blockStack.push({ kw: 'function', line: i + 1 });
      } else if (tok === 'if') {
        // Detect Luau expression-level `if ... then ... else ...` (single-line or multi-line)
        const isExprContext = /(?:=|\breturn|\(|,|\[|\band|\bor)\s*$/.test(before);
        blockStack.push({ kw: 'if', line: i + 1, isExpr: isExprContext });
      } else if (tok === 'else') {
        const top = blockStack[blockStack.length - 1];
        if (top?.kw === 'if' && top.isExpr) {
          blockStack.pop();
        }
      } else if (tok === 'do') {
        blockStack.push({ kw: 'do', line: i + 1 });
      } else if (tok === 'repeat') {
        blockStack.push({ kw: 'repeat', line: i + 1 });
      } else if (tok === 'until') {
        const top = blockStack.pop();
        if (!top || top.kw !== 'repeat') {
          push({
            rule: 'lua-unmatched-until',
            severity: 'error',
            category: 'syntax',
            line: i + 1,
            snippet: lines[i].trim().slice(0, 100),
            message: '`until` found without a matching `repeat`.',
            recommendation: 'Pair `until <condition>` with an opening `repeat`.',
          });
        }
      } else if (tok === 'end') {
        // Unwind any misclassified inline expression `if` if an explicit `end` closes it
        const top = blockStack.pop();
        if (!top || top.kw === 'repeat') {
          push({
            rule: 'lua-unmatched-end',
            severity: 'error',
            category: 'syntax',
            line: i + 1,
            snippet: lines[i].trim().slice(0, 100),
            message: 'Extra `end` with no matching `function`, `if`, or `do` block.',
            recommendation: 'Remove the stray `end` or check the opening block statement.',
          });
        }
      }
    }
  }

  for (const open of blockStack.filter((b) => !b.isExpr).slice(-5)) {
    push({
      rule: 'lua-unclosed-block',
      severity: 'error',
      category: 'syntax',
      line: open.line,
      snippet: (lines[open.line - 1] || '').trim().slice(0, 100),
      message: `Unclosed \`${open.kw}\` block started on line ${open.line}.`,
      recommendation: `Add a matching \`${open.kw === 'repeat' ? 'until <condition>' : 'end'}\`.`,
    });
  }
}

function getEsbuildLoader(
  language: 'javascript' | 'typescript',
  filePath?: string
): 'js' | 'jsx' | 'ts' | 'tsx' {
  const lower = (filePath || '').toLowerCase();
  if (lower.endsWith('.tsx')) return 'tsx';
  if (lower.endsWith('.jsx')) return 'jsx';
  return language === 'typescript' ? 'ts' : 'js';
}

function analyzeJsTsWithCompiler(
  source: string,
  language: 'javascript' | 'typescript',
  filePath: string | undefined,
  workspacePaths: string[],
  push: (d: Omit<CodeDiagnostic, 'id'>) => void,
  missingDeps: Set<string>
) {
  const virtualName = filePath || (language === 'typescript' ? 'virtual.ts' : 'virtual.js');
  const loader = getEsbuildLoader(language, virtualName);
  const lines = source.split(/\r?\n/);

  try {
    const out = transformSync(source, {
      loader,
      sourcefile: virtualName,
      target: 'es2022',
      format: 'esm',
    });
    for (const w of out.warnings || []) {
      const lineNum = w.location?.line ?? 1;
      push({
        rule: w.id || 'esbuild-warning',
        severity: 'warning',
        category: 'syntax',
        line: lineNum,
        column: (w.location?.column ?? 0) + 1,
        snippet: (w.location?.lineText || lines[lineNum - 1] || '').trim().slice(0, 100),
        message: w.text,
        recommendation: 'Review the parser/transpiler warning.',
      });
    }
  } catch (err) {
    const failure = err as {
      errors?: Array<{
        id?: string;
        text: string;
        location?: { line: number; column: number; lineText?: string } | null;
      }>;
      message?: string;
    };
    if (Array.isArray(failure.errors) && failure.errors.length > 0) {
      for (const e of failure.errors) {
        const lineNum = e.location?.line ?? 1;
        push({
          rule: e.id || 'esbuild-syntax',
          severity: 'error',
          category: 'syntax',
          line: lineNum,
          column: (e.location?.column ?? 0) + 1,
          snippet: (e.location?.lineText || lines[lineNum - 1] || '').trim().slice(0, 100),
          message: e.text,
          recommendation: 'Fix the JavaScript/TypeScript syntax error.',
        });
      }
    } else {
      push({
        rule: 'esbuild-syntax',
        severity: 'error',
        category: 'syntax',
        line: 1,
        snippet: (lines[0] || '').trim().slice(0, 100),
        message: failure.message || 'Syntax parse error.',
        recommendation: 'Fix the JavaScript/TypeScript syntax error.',
      });
    }
  }

  // Relative import check against workspace files
  const normalizedWorkspace = new Set(workspacePaths.map((p) => p.replace(/\\/g, '/').toLowerCase()));
  const baseDir = filePath ? path.posix.dirname(filePath.replace(/\\/g, '/')) : '';
  const importRegex = /(?:import\s+(?:[\s\S]*?\s+from\s+)?|require\s*\()\s*["']([^"']+)["']/g;
  let match: RegExpExecArray | null;
  while ((match = importRegex.exec(source)) !== null) {
    const spec = match[1];
    if (spec.startsWith('./') || spec.startsWith('../')) {
      if (workspacePaths.length === 0) continue;
      const joined = path.posix.normalize(baseDir && baseDir !== '.' ? `${baseDir}/${spec}` : spec);
      const candidates = [
        joined,
        `${joined}.ts`,
        `${joined}.tsx`,
        `${joined}.js`,
        `${joined}.jsx`,
        `${joined}.mjs`,
        `${joined}/index.ts`,
        `${joined}/index.js`,
      ];
      if (!candidates.some((c) => normalizedWorkspace.has(c.toLowerCase()))) {
        const lineNum = source.slice(0, match.index).split(/\r?\n/).length;
        missingDeps.add(spec);
        push({
          rule: 'dep-missing-relative-import',
          severity: 'warning',
          category: 'dependency',
          line: lineNum,
          snippet: (lines[lineNum - 1] || '').trim().slice(0, 100),
          message: `Relative module "${spec}" was not found in the current workspace.`,
          recommendation: `Create "${joined}" in the workspace or update the import path.`,
        });
      }
    }
  }

  // Common security/logic checks
  lines.forEach((raw, idx) => {
    const codePart = raw.replace(/\/\/.*$/, '');
    if (/\beval\s*\(/.test(codePart) || /\bnew\s+Function\s*\(/.test(codePart)) {
      push({
        rule: 'security-dynamic-eval',
        severity: 'warning',
        category: 'security',
        line: idx + 1,
        snippet: raw.trim().slice(0, 100),
        message: 'Dynamic code execution (`eval` / `new Function`) detected.',
        recommendation: 'Avoid dynamic code evaluation on untrusted inputs.',
      });
    }
    if (/\.innerHTML\s*=/.test(codePart) || /dangerouslySetInnerHTML/.test(codePart)) {
      push({
        rule: 'security-raw-html',
        severity: 'warning',
        category: 'security',
        line: idx + 1,
        snippet: raw.trim().slice(0, 100),
        message: 'Raw HTML injection sink detected.',
        recommendation: 'Use safe DOM text bindings (`textContent`) or escaped JSX nodes.',
      });
    }
  });
}

function analyzePython(
  source: string,
  push: (d: Omit<CodeDiagnostic, 'id'>) => void
) {
  checkBalancedDelimiters(source, { lineComment: '#', allowTripleQuotes: true }, push);
  const lines = source.split(/\r?\n/);

  lines.forEach((raw, idx) => {
    const lineNum = idx + 1;
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('#')) return;

    // Mixed tabs and spaces in indentation
    const indent = raw.match(/^[ \t]+/)?.[0] ?? '';
    if (indent.includes('\t') && indent.includes(' ')) {
      push({
        rule: 'py-mixed-indent',
        severity: 'error',
        category: 'syntax',
        line: lineNum,
        snippet: trimmed.slice(0, 100),
        message: 'Mixed tabs and spaces in indentation (causes TabError in Python 3).',
        recommendation: 'Standardize indentation to 4 spaces.',
        autoFixable: true,
      });
    }

    // Missing colon on obvious single-line block headers
    if (
      /^(def|class|if|elif|else|for|while|try|except|finally|with)\b/.test(trimmed) &&
      !trimmed.replace(/#.*$/, '').trim().endsWith(':') &&
      !trimmed.includes('(') &&
      !trimmed.endsWith('\\')
    ) {
      push({
        rule: 'py-missing-colon',
        severity: 'error',
        category: 'syntax',
        line: lineNum,
        snippet: trimmed.slice(0, 100),
        message: `Possible missing trailing colon \`:\` on \`${trimmed.split(/\s+/)[0]}\` header.`,
        recommendation: 'End Python block headers with `:`.',
      });
    }

    // Bare except
    if (/^except\s*:\s*(#.*)?$/.test(trimmed)) {
      push({
        rule: 'py-bare-except',
        severity: 'warning',
        category: 'logic',
        line: lineNum,
        snippet: trimmed.slice(0, 100),
        message: 'Bare `except:` catches SystemExit and KeyboardInterrupt as well as exceptions.',
        recommendation: 'Catch a specific exception class or `except Exception as err:`.',
      });
    }

    // Mutable default arguments
    if (/^def\s+\w+\s*\([^)]*=\s*(\[\]|\{\}|set\(\))/.test(trimmed)) {
      push({
        rule: 'py-mutable-default',
        severity: 'warning',
        category: 'logic',
        line: lineNum,
        snippet: trimmed.slice(0, 100),
        message: 'Mutable default argument (`[]`, `{}`, or `set()`) is shared across calls.',
        recommendation: 'Default to `None` and initialize a fresh container inside the function.',
      });
    }

    // Unsafe eval/exec/shell=True
    if (/\b(eval|exec)\s*\(/.test(trimmed.replace(/#.*$/, ''))) {
      push({
        rule: 'py-unsafe-eval',
        severity: 'warning',
        category: 'security',
        line: lineNum,
        snippet: trimmed.slice(0, 100),
        message: 'Dynamic `eval()` / `exec()` call detected.',
        recommendation: 'Prefer `ast.literal_eval()` or explicit dispatch logic.',
      });
    }
    if (/shell\s*=\s*True/.test(trimmed.replace(/#.*$/, ''))) {
      push({
        rule: 'py-subprocess-shell',
        severity: 'warning',
        category: 'security',
        line: lineNum,
        snippet: trimmed.slice(0, 100),
        message: 'Subprocess call with `shell=True` risks command injection.',
        recommendation: 'Pass an argument list with `shell=False` (default).',
      });
    }
  });
}

function analyzeCpp(
  source: string,
  push: (d: Omit<CodeDiagnostic, 'id'>) => void
) {
  checkBalancedDelimiters(source, { lineComment: '//', blockComment: ['/*', '*/'] }, push);
  const lines = source.split(/\r?\n/);

  lines.forEach((raw, idx) => {
    const code = raw.replace(/\/\/.*$/, '').trim();
    if (!code) return;
    if (/\b(gets|strcpy|strcat|sprintf)\s*\(/.test(code)) {
      push({
        rule: 'cpp-unsafe-c-string',
        severity: 'error',
        category: 'security',
        line: idx + 1,
        snippet: code.slice(0, 100),
        message: 'Unbounded C string function detected (buffer overflow risk).',
        recommendation: 'Use `std::string`, `fgets`, `snprintf`, or bounded alternatives.',
      });
    }
    if (/^\s*using\s+namespace\s+std\s*;/.test(code)) {
      push({
        rule: 'cpp-using-namespace-std',
        severity: 'info',
        category: 'logic',
        line: idx + 1,
        snippet: code.slice(0, 100),
        message: '`using namespace std;` can introduce name collisions in larger projects/headers.',
        recommendation: 'Prefer explicit `std::` qualification.',
      });
    }
  });

  if (/\bstd::(cout|cin|cerr)\b/.test(source) && !/#include\s*<iostream>/.test(source)) {
    push({
      rule: 'cpp-missing-iostream',
      severity: 'warning',
      category: 'dependency',
      line: 1,
      snippet: 'std::cout / std::cin used',
      message: 'Uses `std::cout`/`std::cin` without `#include <iostream>`.',
      recommendation: 'Add `#include <iostream>` at the top of the file.',
    });
  }
  if (/\bstd::vector\b/.test(source) && !/#include\s*<vector>/.test(source)) {
    push({
      rule: 'cpp-missing-vector',
      severity: 'warning',
      category: 'dependency',
      line: 1,
      snippet: 'std::vector used',
      message: 'Uses `std::vector` without `#include <vector>`.',
      recommendation: 'Add `#include <vector>`.',
    });
  }
}

function analyzeCSharp(
  source: string,
  push: (d: Omit<CodeDiagnostic, 'id'>) => void
) {
  checkBalancedDelimiters(source, { lineComment: '//', blockComment: ['/*', '*/'] }, push);
  const lines = source.split(/\r?\n/);

  lines.forEach((raw, idx) => {
    const code = raw.replace(/\/\/.*$/, '').trim();
    if (!code) return;
    if (/\basync\s+void\b/.test(code) && !/EventArgs/.test(code)) {
      push({
        rule: 'cs-async-void',
        severity: 'warning',
        category: 'logic',
        line: idx + 1,
        snippet: code.slice(0, 100),
        message: '`async void` swallows unhandled exceptions outside event handlers.',
        recommendation: 'Return `Task` or `Task<T>` so callers can await and catch errors.',
      });
    }
    if (/\bcatch\s*(\([^)]*\))?\s*\{\s*\}/.test(code)) {
      push({
        rule: 'cs-empty-catch',
        severity: 'warning',
        category: 'logic',
        line: idx + 1,
        snippet: code.slice(0, 100),
        message: 'Empty `catch` block silently hides failures.',
        recommendation: 'Log, handle, or rethrow the exception.',
      });
    }
  });
}

function analyzeJava(
  source: string,
  filePath: string | undefined,
  push: (d: Omit<CodeDiagnostic, 'id'>) => void
) {
  checkBalancedDelimiters(source, { lineComment: '//', blockComment: ['/*', '*/'] }, push);
  const lines = source.split(/\r?\n/);

  const pubClass = /\bpublic\s+class\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(source);
  if (pubClass && filePath) {
    const expectedBase = path.posix.basename(filePath, '.java');
    if (pubClass[1] !== expectedBase) {
      push({
        rule: 'java-class-filename-mismatch',
        severity: 'error',
        category: 'syntax',
        line: 1,
        snippet: pubClass[0],
        message: `Public class \`${pubClass[1]}\` does not match filename \`${expectedBase}.java\`.`,
        recommendation: `Rename the file to \`${pubClass[1]}.java\` or rename the class.`,
      });
    }
  }

  lines.forEach((raw, idx) => {
    const code = raw.replace(/\/\/.*$/, '').trim();
    if (!code) return;
    if (/"[^"]*"\s*==|==\s*"[^"]*"/.test(code)) {
      push({
        rule: 'java-string-equality',
        severity: 'warning',
        category: 'logic',
        line: idx + 1,
        snippet: code.slice(0, 100),
        message: 'Comparing Java Strings with `==` checks reference identity, not value equality.',
        recommendation: 'Use `.equals(...)` or `Objects.equals(a, b)`.',
      });
    }
    if (/Runtime\.getRuntime\(\)\.exec\s*\(/.test(code)) {
      push({
        rule: 'java-runtime-exec',
        severity: 'warning',
        category: 'security',
        line: idx + 1,
        snippet: code.slice(0, 100),
        message: 'Direct `Runtime.exec()` call detected.',
        recommendation: 'Prefer `ProcessBuilder` with explicit argument arrays.',
      });
    }
  });
}

const HTML_VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta',
  'param', 'source', 'track', 'wbr', '!doctype',
]);

function analyzeHtml(
  source: string,
  push: (d: Omit<CodeDiagnostic, 'id'>) => void
) {
  const cleaned = source.replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, ' '));
  const stack: Array<{ tag: string; line: number }> = [];
  const tagRegex = /<\/?([a-zA-Z!][a-zA-Z0-9-]*)(?:\s[^<>]*?)?\/?>/g;
  const lines = source.split(/\r?\n/);

  let match: RegExpExecArray | null;
  let inRawTag: string | null = null;

  while ((match = tagRegex.exec(cleaned)) !== null) {
    const full = match[0];
    const tag = match[1].toLowerCase();
    const isClose = full.startsWith('</');
    const isSelfClose = full.endsWith('/>') || HTML_VOID_TAGS.has(tag);
    const lineNum = cleaned.slice(0, match.index).split(/\r?\n/).length;

    if (inRawTag) {
      if (isClose && tag === inRawTag) {
        inRawTag = null;
        stack.pop();
      }
      continue;
    }

    if (!isClose) {
      if (!isSelfClose) {
        stack.push({ tag, line: lineNum });
        if (tag === 'script' || tag === 'style') inRawTag = tag;
      }
      if (/href\s*=\s*["']\s*javascript:/i.test(full)) {
        push({
          rule: 'html-javascript-href',
          severity: 'error',
          category: 'security',
          line: lineNum,
          snippet: (lines[lineNum - 1] || '').trim().slice(0, 100),
          message: 'Unsafe `javascript:` URL detected in `href`.',
          recommendation: 'Use an event listener on a `<button>` element instead.',
        });
      }
      if (tag === 'img' && !/\balt\s*=/.test(full)) {
        push({
          rule: 'html-img-alt',
          severity: 'info',
          category: 'logic',
          line: lineNum,
          snippet: (lines[lineNum - 1] || '').trim().slice(0, 100),
          message: '`<img>` element is missing an `alt` attribute.',
          recommendation: 'Add descriptive `alt="..."` text for accessibility.',
        });
      }
    } else if (!HTML_VOID_TAGS.has(tag)) {
      const top = stack.pop();
      if (!top || top.tag !== tag) {
        push({
          rule: 'html-mismatched-tag',
          severity: 'error',
          category: 'syntax',
          line: lineNum,
          snippet: (lines[lineNum - 1] || '').trim().slice(0, 100),
          message: top
            ? `Closing \`</${tag}>\` does not match open \`<${top.tag}>\` from line ${top.line}.`
            : `Unexpected closing tag \`</${tag}>\`.`,
          recommendation: 'Verify HTML tag nesting and close elements in order.',
        });
      }
    }
  }

  for (const open of stack.slice(-5)) {
    push({
      rule: 'html-unclosed-tag',
      severity: 'error',
      category: 'syntax',
      line: open.line,
      snippet: (lines[open.line - 1] || '').trim().slice(0, 100),
      message: `Unclosed \`<${open.tag}>\` opened on line ${open.line}.`,
      recommendation: `Add \`</${open.tag}>\`.`,
    });
  }
}

function analyzeCss(
  source: string,
  push: (d: Omit<CodeDiagnostic, 'id'>) => void
) {
  checkBalancedDelimiters(source, { lineComment: '', blockComment: ['/*', '*/'] }, push);
  const lines = source.split(/\r?\n/);

  lines.forEach((raw, idx) => {
    const trimmed = raw.replace(/\/\*.*?\*\//g, '').trim();
    if (!trimmed) return;
    if (/^[a-z-]+\s*:\s*[^;{}]+$/.test(trimmed) && !trimmed.startsWith('@')) {
      const nextTrim = (lines[idx + 1] || '').trim();
      if (nextTrim && nextTrim !== '}' && !nextTrim.startsWith('/*')) {
        push({
          rule: 'css-missing-semicolon',
          severity: 'warning',
          category: 'syntax',
          line: idx + 1,
          snippet: trimmed.slice(0, 100),
          message: 'CSS declaration may be missing a trailing semicolon `;`.',
          recommendation: 'Terminate every CSS property declaration with `;`.',
        });
      }
    }
  });
}

function analyzeJson(
  source: string,
  push: (d: Omit<CodeDiagnostic, 'id'>) => void
) {
  try {
    JSON.parse(source);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Invalid JSON syntax';
    push({
      rule: 'json-parse-error',
      severity: 'error',
      category: 'syntax',
      line: 1,
      snippet: source.slice(0, 100),
      message: msg,
      recommendation: 'Ensure valid JSON quoting, commas, and brackets.',
    });
  }
}

export function analyzeCode(input: {
  code: string;
  language?: string;
  filePath?: string;
  workspacePaths?: string[];
}): CodeAnalysisResult {
  const language = normalizeLanguage(input.language, input.filePath);
  const workspacePaths = input.workspacePaths ?? [];
  const findings: CodeDiagnostic[] = [];
  const missingDeps = new Set<string>();
  const limitations: string[] = [];
  let seq = 1;

  const push = (d: Omit<CodeDiagnostic, 'id'>) => {
    findings.push({ id: `diag-${seq++}`, ...d });
  };

  let analyzerEngine = 'CBBOSS Static Rule Analyzer';
  let strictMode: CodeAnalysisResult['strictMode'];

  if (language === 'luau' || language === 'lua') {
    analyzerEngine = 'CBBOSS Luau/Lua Static Security & Block Analyzer';
    checkBalancedDelimiters(input.code, { lineComment: '--', allowBacktick: language === 'luau', blockComment: ['--[[', ']]'] }, push);
    checkLuaBlockBalance(input.code, push);

    if (language === 'luau') {
      const luauAudit = auditLuauCode(input.code);
      strictMode = luauAudit.strictMode;
      for (const f of luauAudit.findings) {
        push({
          rule: f.rule,
          severity: f.severity,
          category: f.category === 'reliability' ? 'logic' : f.category,
          line: f.line,
          snippet: f.snippet,
          message: f.message,
          recommendation: f.recommendation,
          autoFixable: [
            'luau-strict-directive',
            'deprecated-wait',
            'deprecated-spawn',
            'deprecated-delay',
            'service-direct-index',
            'deprecated-connect',
          ].includes(f.rule),
        });
      }
      limitations.push(
        'Static analysis only — Roblox Studio engine APIs and live DataStore/RemoteEvent replication cannot execute outside Roblox Studio.'
      );
    } else {
      limitations.push(
        'Static block, delimiter, and rule check only — no Lua runtime VM was executed.'
      );
    }
  } else if (language === 'typescript' || language === 'javascript') {
    analyzerEngine = `esbuild Parser/Transpiler v${esbuildVersion} + Workspace Import Checker`;
    analyzeJsTsWithCompiler(input.code, language, input.filePath, workspacePaths, push, missingDeps);
    limitations.push(
      'Real syntax parse, transpilation, and relative workspace import checks were executed. Full cross-file type checking requires running `tsc --noEmit`. Use "Run & Test" in Code Workspace to execute code and assertions.'
    );
  } else if (language === 'python') {
    analyzerEngine = 'CBBOSS Python Static Syntax & Security Analyzer';
    analyzePython(input.code, push);
    limitations.push(
      'Static analysis only (indentation, delimiters, common logic/security patterns). No Python interpreter was executed.'
    );
  } else if (language === 'cpp') {
    analyzerEngine = 'CBBOSS C/C++ Static Safety & Header Analyzer';
    analyzeCpp(input.code, push);
    limitations.push(
      'Static analysis only — no g++/clang++ compiler was invoked to link or execute this binary.'
    );
  } else if (language === 'csharp') {
    analyzerEngine = 'CBBOSS C# Static Analyzer';
    analyzeCSharp(input.code, push);
    limitations.push('Static analysis only — no .NET SDK compiler was executed.');
  } else if (language === 'java') {
    analyzerEngine = 'CBBOSS Java Static Analyzer';
    analyzeJava(input.code, input.filePath, push);
    limitations.push('Static analysis only — no javac/JVM was executed.');
  } else if (language === 'html') {
    analyzerEngine = 'CBBOSS HTML Structural & Security Validator';
    analyzeHtml(input.code, push);
    limitations.push(
      'Static tag-nesting and safety validation completed. Open the sandboxed HTML Preview tab in Code Workspace to visually inspect rendering.'
    );
  } else if (language === 'css') {
    analyzerEngine = 'CBBOSS CSS Structural Validator';
    analyzeCss(input.code, push);
    limitations.push('Static CSS brace and declaration check completed.');
  } else if (language === 'json') {
    analyzerEngine = 'Native JSON.parse Strict Validator';
    analyzeJson(input.code, push);
  } else {
    limitations.push(`No specialized static analyzer for "${language}".`);
  }

  return {
    language,
    filePath: input.filePath,
    lineCount: input.code.split(/\r?\n/).length,
    analyzerEngine,
    executedAtRuntime: false,
    findings,
    missingDependencies: Array.from(missingDeps),
    limitations,
    strictMode,
    summary: {
      errors: findings.filter((f) => f.severity === 'error').length,
      warnings: findings.filter((f) => f.severity === 'warning').length,
      info: findings.filter((f) => f.severity === 'info').length,
    },
  };
}

/**
 * Applies strictly deterministic, safe mechanical fixes without pretending to run an LLM.
 */
export function applyDeterministicAutoFixes(input: {
  code: string;
  language?: string;
  filePath?: string;
  workspacePaths?: string[];
}): CodeAutoFixResult {
  const language = normalizeLanguage(input.language, input.filePath);
  const before = analyzeCode(input);
  let next = input.code;
  const changes: string[] = [];

  if (language === 'luau') {
    const firstNonEmpty = next.split(/\r?\n/).find((l) => l.trim().length > 0)?.trim() ?? '';
    if (
      !firstNonEmpty.startsWith('--!strict') &&
      !firstNonEmpty.startsWith('--!nonstrict') &&
      !firstNonEmpty.startsWith('--!nocheck')
    ) {
      next = `--!strict\n${next}`;
      changes.push('Added `--!strict` directive on line 1.');
    }

    const replaceAllCount = (regex: RegExp, replacement: string, label: string) => {
      let count = 0;
      next = next.replace(regex, (m) => {
        count++;
        return m.replace(regex, replacement);
      });
      if (count > 0) changes.push(`${label} (${count} occurrence${count === 1 ? '' : 's'}).`);
    };

    replaceAllCount(/(?<![.\w:])wait\s*\(/g, 'task.wait(', 'Replaced legacy `wait(` with `task.wait(`');
    replaceAllCount(/(?<![.\w:])spawn\s*\(/g, 'task.spawn(', 'Replaced legacy `spawn(` with `task.spawn(`');
    replaceAllCount(/(?<![.\w:])delay\s*\(/g, 'task.delay(', 'Replaced legacy `delay(` with `task.delay(`');
    replaceAllCount(/:connect\s*\(/g, ':Connect(', 'Updated deprecated `:connect(` to `:Connect(`');

    let svcCount = 0;
    next = next.replace(
      /\bgame\.(Players|ReplicatedStorage|ServerStorage|ServerScriptService|RunService|UserInputService|TweenService|HttpService|DataStoreService|CollectionService|Lighting|StarterGui|Debris)\b/g,
      (_m, svc: string) => {
        svcCount++;
        return `game:GetService("${svc}")`;
      }
    );
    if (svcCount > 0) {
      changes.push(`Replaced direct \`game.<Service>\` indexing with \`game:GetService(...)\` (${svcCount}).`);
    }
  } else if (language === 'python') {
    const fixedLines = next.split(/\r?\n/).map((line) => {
      const m = /^([ \t]+)(.*)$/.exec(line);
      if (!m || !m[1].includes('\t')) return line;
      return m[1].replace(/\t/g, '    ') + m[2];
    });
    const joined = fixedLines.join('\n');
    if (joined !== next) {
      next = joined;
      changes.push('Converted leading tabs to 4 spaces to eliminate Python indentation issues.');
    }
  } else if (language === 'json') {
    try {
      const parsed = JSON.parse(next);
      const formatted = JSON.stringify(parsed, null, 2) + '\n';
      if (formatted !== next) {
        next = formatted;
        changes.push('Formatted JSON with 2-space indentation.');
      }
    } catch {
      // Leave invalid JSON untouched
    }
  }

  const after = analyzeCode({ ...input, code: next });
  return { fixedCode: next, changes, before, after };
}

/**
 * Extracts fenced Markdown code blocks for automatic pre-presentation analysis.
 */
export function extractMarkdownCodeBlocks(markdown: string): Array<{
  language: string;
  code: string;
}> {
  const blocks: Array<{ language: string; code: string }> = [];
  const regex = /```([a-zA-Z0-9#+-]*)\n([\s\S]*?)```/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(markdown)) !== null) {
    const lang = (match[1] || 'plaintext').trim();
    const code = match[2];
    if (code.trim().length > 0) {
      blocks.push({ language: lang, code });
    }
  }
  return blocks;
}

/**
 * Transpiles TypeScript to plain executable ES2022 JavaScript for the browser Web Worker sandbox.
 */
export function transpileTypeScriptToJs(source: string): {
  ok: boolean;
  js: string;
  errors: string[];
} {
  try {
    const out = transformSync(source, {
      loader: 'ts',
      sourcefile: 'sandbox.ts',
      target: 'es2022',
      format: 'iife',
    });
    return {
      ok: true,
      js: out.code,
      errors: [],
    };
  } catch (err) {
    const failure = err as {
      errors?: Array<{ text: string; location?: { line: number; column: number } | null }>;
      message?: string;
    };
    const errors =
      Array.isArray(failure.errors) && failure.errors.length > 0
        ? failure.errors.map((e) =>
            e.location ? `Line ${e.location.line}:${e.location.column + 1}: ${e.text}` : e.text
          )
        : [failure.message || 'TypeScript transpilation failed.'];
    return {
      ok: false,
      js: '',
      errors,
    };
  }
}
