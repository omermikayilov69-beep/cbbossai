import type {
  KnowledgeDocument,
  KnowledgeDomain,
  RetrievedChunk,
} from '../../src/shared/types.ts';

interface IndexedChunk {
  chunkId: string;
  docId: string;
  docTitle: string;
  domain: KnowledgeDomain;
  section: string;
  content: string;
  tokens: string[];
  termFreq: Map<string, number>;
}

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'are', 'was', 'were',
  'will', 'would', 'could', 'should', 'have', 'has', 'had', 'not', 'but',
  'you', 'your', 'can', 'all', 'any', 'use', 'using', 'into', 'when', 'how',
  'what', 'why', 'where', 'which', 'their', 'them', 'then', 'than', 'also',
  'been', 'being', 'does', 'did', 'done', 'only', 'just', 'like', 'make',
  'about', 'over', 'such', 'more', 'most', 'some', 'very', 'each', 'other',
]);

/**
 * Code-aware tokenizer that splits camelCase, PascalCase, snake_case, and
 * Luau/Roblox dot/colon identifiers (e.g. game:GetService -> game, get, service, getservice).
 */
export function tokenize(text: string): string[] {
  const rawIdentifiers = text
    .replace(/```[\w-]*\n?/g, ' ')
    .split(/[^a-zA-Z0-9_]+/)
    .filter((t) => t.length >= 2);

  const tokens: string[] = [];
  for (const ident of rawIdentifiers) {
    const lowerFull = ident.toLowerCase();
    if (!STOP_WORDS.has(lowerFull)) {
      tokens.push(lowerFull);
    }

    // Split camelCase and snake_case sub-tokens for better code recall
    const parts = ident
      .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
      .split('_')
      .map((p) => p.toLowerCase())
      .filter((p) => p.length >= 2 && p !== lowerFull && !STOP_WORDS.has(p));

    for (const part of parts) {
      tokens.push(part);
    }
  }
  return tokens;
}

/**
 * Markdown-section and overlap-aware chunker.
 */
export function chunkDocument(doc: KnowledgeDocument, maxChars = 750, overlapChars = 120): IndexedChunk[] {
  const lines = doc.content.split(/\r?\n/);
  const sections: Array<{ heading: string; text: string }> = [];

  let currentHeading = doc.title;
  let currentLines: string[] = [];

  for (const line of lines) {
    const headingMatch = /^(#{1,3})\s+(.+)$/.exec(line.trim());
    if (headingMatch) {
      const body = currentLines.join('\n').trim();
      if (body) {
        sections.push({ heading: currentHeading, text: body });
      }
      currentHeading = headingMatch[2].trim();
      currentLines = [line];
    } else {
      currentLines.push(line);
    }
  }
  const tail = currentLines.join('\n').trim();
  if (tail) {
    sections.push({ heading: currentHeading, text: tail });
  }

  const chunks: IndexedChunk[] = [];
  let idx = 0;

  for (const section of sections) {
    if (section.text.length <= maxChars) {
      const content = section.text;
      const tokens = tokenize(`${doc.title} ${doc.tags.join(' ')} ${section.heading} ${content}`);
      chunks.push(buildIndexedChunk(doc, idx++, section.heading, content, tokens));
    } else {
      let start = 0;
      while (start < section.text.length) {
        let end = Math.min(start + maxChars, section.text.length);
        if (end < section.text.length) {
          const newlineBreak = section.text.lastIndexOf('\n', end);
          if (newlineBreak > start + maxChars * 0.5) {
            end = newlineBreak;
          }
        }
        const slice = section.text.slice(start, end).trim();
        if (slice) {
          const tokens = tokenize(`${doc.title} ${doc.tags.join(' ')} ${section.heading} ${slice}`);
          chunks.push(buildIndexedChunk(doc, idx++, section.heading, slice, tokens));
        }
        if (end >= section.text.length) break;
        start = Math.max(0, end - overlapChars);
      }
    }
  }

  return chunks;
}

function buildIndexedChunk(
  doc: KnowledgeDocument,
  index: number,
  section: string,
  content: string,
  tokens: string[]
): IndexedChunk {
  const termFreq = new Map<string, number>();
  for (const token of tokens) {
    termFreq.set(token, (termFreq.get(token) ?? 0) + 1);
  }
  return {
    chunkId: `${doc.id}#c${index + 1}`,
    docId: doc.id,
    docTitle: doc.title,
    domain: doc.domain,
    section,
    content,
    tokens,
    termFreq,
  };
}

export function countDocumentChunks(doc: KnowledgeDocument): number {
  return chunkDocument(doc).length;
}

/**
 * Real local hybrid BM25 + TF-IDF overlap retriever.
 */
export function retrieveKnowledge(
  docs: KnowledgeDocument[],
  query: string,
  options?: {
    topK?: number;
    domain?: KnowledgeDomain | 'all';
  }
): RetrievedChunk[] {
  const topK = Math.max(1, Math.min(options?.topK ?? 4, 12));
  const domainFilter = options?.domain && options.domain !== 'all' ? options.domain : null;

  const queryTokens = Array.from(new Set(tokenize(query)));
  if (queryTokens.length === 0) return [];

  const filteredDocs = domainFilter ? docs.filter((d) => d.domain === domainFilter) : docs;
  const allChunks: IndexedChunk[] = [];
  for (const doc of filteredDocs) {
    allChunks.push(...chunkDocument(doc));
  }
  if (allChunks.length === 0) return [];

  const N = allChunks.length;
  const avgLen =
    allChunks.reduce((sum, c) => sum + c.tokens.length, 0) / Math.max(1, N);

  // Document frequency for each query term
  const df = new Map<string, number>();
  for (const term of queryTokens) {
    let count = 0;
    for (const chunk of allChunks) {
      if (chunk.termFreq.has(term)) count++;
    }
    df.set(term, count);
  }

  // BM25 parameters
  const k1 = 1.5;
  const b = 0.75;

  const scored: RetrievedChunk[] = [];

  for (const chunk of allChunks) {
    const matchedTerms: string[] = [];
    let bm25Score = 0;
    const docLen = Math.max(1, chunk.tokens.length);

    for (const term of queryTokens) {
      const tf = chunk.termFreq.get(term) ?? 0;
      if (tf === 0) continue;
      matchedTerms.push(term);

      const termDf = df.get(term) ?? 0;
      const idf = Math.log(1 + (N - termDf + 0.5) / (termDf + 0.5));
      const num = tf * (k1 + 1);
      const denom = tf + k1 * (1 - b + b * (docLen / avgLen));
      bm25Score += idf * (num / denom);
    }

    if (matchedTerms.length === 0) continue;

    // Coverage bonus so chunks matching multiple distinct query terms rank higher
    const coverage = matchedTerms.length / queryTokens.length;
    const finalScore = Number((bm25Score * (0.7 + 0.3 * coverage)).toFixed(4));

    scored.push({
      chunkId: chunk.chunkId,
      docId: chunk.docId,
      docTitle: chunk.docTitle,
      domain: chunk.domain,
      section: chunk.section,
      content: chunk.content,
      score: finalScore,
      matchedTerms,
    });
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, topK);
}

export function formatRagContextBlock(chunks: RetrievedChunk[]): string {
  if (chunks.length === 0) return '';
  const body = chunks
    .map(
      (c, i) =>
        `[Source ${i + 1}: ${c.docTitle} — ${c.section} (${c.domain}, score ${c.score.toFixed(2)})]\n${c.content}`
    )
    .join('\n\n---\n\n');

  return `Use the following retrieved passages from the local CBBOSS AI knowledge base when relevant:\n\n${body}`;
}
