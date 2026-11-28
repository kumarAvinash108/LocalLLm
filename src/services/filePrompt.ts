import type { FileAttachment } from '../types';
import { formatFileSize } from './fileParser';

const STOP_WORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'can', 'could', 'did', 'do',
  'does', 'explain', 'file', 'files', 'for', 'from', 'give', 'how', 'in', 'into',
  'is', 'it', 'its', 'me', 'of', 'on', 'or', 'pdf', 'please', 'read', 'say',
  'says', 'show', 'summarize', 'summary', 'tell', 'text', 'that', 'the', 'their',
  'them', 'there', 'these', 'this', 'those', 'to', 'txt', 'uploaded', 'was',
  'were', 'what', 'when', 'where', 'which', 'who', 'why', 'will', 'with', 'would',
]);

const CHUNK_TARGET_CHARS = 650;
const CHUNK_MAX_CHARS = 850;

function extractQueryTerms(query: string): string[] {
  const words = query
    .toLowerCase()
    .split(/[^a-z0-9\p{L}\p{N}]+/u)
    .filter((w) => w.length >= 2 && !STOP_WORDS.has(w));
  return Array.from(new Set(words));
}

function splitIntoChunks(text: string): string[] {
  const paragraphs = text.split(/\n{2,}/);
  const chunks: string[] = [];
  let current = '';

  const pushCurrent = () => {
    const trimmed = current.trim();
    if (trimmed) chunks.push(trimmed);
    current = '';
  };

  for (const rawPara of paragraphs) {
    const para = rawPara.trim();
    if (!para) continue;

    if (para.length > CHUNK_MAX_CHARS) {
      pushCurrent();
      // Split oversized paragraph by lines or fixed slices
      const lines = para.split('\n');
      for (const line of lines) {
        if (line.length > CHUNK_MAX_CHARS) {
          pushCurrent();
          for (let i = 0; i < line.length; i += CHUNK_TARGET_CHARS) {
            chunks.push(line.slice(i, i + CHUNK_TARGET_CHARS).trim());
          }
        } else if (current.length + line.length + 1 > CHUNK_TARGET_CHARS) {
          pushCurrent();
          current = line;
        } else {
          current = current ? `${current}\n${line}` : line;
        }
      }
      pushCurrent();
      continue;
    }

    if (current.length + para.length + 2 > CHUNK_TARGET_CHARS) {
      pushCurrent();
      current = para;
    } else {
      current = current ? `${current}\n\n${para}` : para;
    }
  }
  pushCurrent();

  return chunks;
}

/**
 * Selects the most relevant excerpts of `text` that fit inside `charBudget`.
 * - If `text` fits completely, returns the whole text.
 * - If `query` contains specific keywords, ranks chunks by keyword coverage +
 *   frequency (plus the opening chunk for document context) and preserves order.
 * - Otherwise (e.g. "summarize this"), samples start, middle, and end chunks.
 */
export function selectFileExcerpts(
  text: string,
  query: string,
  charBudget: number,
): { content: string; excerpted: boolean } {
  if (charBudget <= 0) return { content: '', excerpted: true };
  if (text.length <= charBudget) {
    return { content: text, excerpted: false };
  }

  const chunks = splitIntoChunks(text);
  if (chunks.length <= 1) {
    const suffix = '\n…[truncated]';
    const cut = Math.max(0, charBudget - suffix.length);
    return { content: text.slice(0, cut).trimEnd() + suffix, excerpted: true };
  }

  const terms = extractQueryTerms(query);
  const selectedIndices = new Set<number>();
  let usedChars = 0;

  const tryAdd = (idx: number): boolean => {
    if (selectedIndices.has(idx)) return true;
    const chunk = chunks[idx];
    const sepCost = selectedIndices.size > 0 ? 12 : 0; // "\n\n…\n\n"
    if (usedChars + chunk.length + sepCost > charBudget) return false;
    selectedIndices.add(idx);
    usedChars += chunk.length + sepCost;
    return true;
  };

  if (terms.length > 0) {
    const scored = chunks.map((chunk, idx) => {
      const lower = chunk.toLowerCase();
      let uniqueHits = 0;
      let totalHits = 0;
      for (const term of terms) {
        let pos = lower.indexOf(term);
        if (pos !== -1) {
          uniqueHits++;
          while (pos !== -1) {
            totalHits++;
            pos = lower.indexOf(term, pos + term.length);
          }
        }
      }
      // Bonus for exact multi-word phrase match
      const cleanQuery = query.trim().toLowerCase();
      const phraseBonus = cleanQuery.length >= 6 && lower.includes(cleanQuery) ? 5 : 0;
      const score = uniqueHits * 3 + Math.min(totalHits, 8) + phraseBonus;
      return { idx, score };
    });

    scored.sort((a, b) => b.score - a.score || a.idx - b.idx);

    // Always try to keep opening context chunk if budget allows > 1400 chars
    if (charBudget > 1400) {
      tryAdd(0);
    }

    for (const item of scored) {
      if (item.score <= 0) break;
      tryAdd(item.idx);
    }
  }

  // If no query keywords matched (or generic "summarize"), sample evenly
  if (selectedIndices.size === 0) {
    tryAdd(0);
    if (chunks.length > 2) {
      tryAdd(Math.floor(chunks.length / 2));
    }
    if (chunks.length > 1) {
      tryAdd(chunks.length - 1);
    }
    // Fill remaining budget evenly across document
    for (let step = 1; step < chunks.length - 1 && usedChars < charBudget - 200; step++) {
      tryAdd(step);
    }
  }

  const ordered = Array.from(selectedIndices).sort((a, b) => a - b);
  if (ordered.length === 0) {
    const suffix = '\n…[truncated]';
    const cut = Math.max(0, charBudget - suffix.length);
    return { content: chunks[0].slice(0, cut).trimEnd() + suffix, excerpted: true };
  }

  const parts: string[] = [];
  for (let i = 0; i < ordered.length; i++) {
    const idx = ordered[i];
    if (i > 0 && idx > ordered[i - 1] + 1) {
      parts.push('…');
    }
    parts.push(chunks[idx]);
  }
  if (ordered[ordered.length - 1] < chunks.length - 1) {
    parts.push('…');
  }

  return {
    content: parts.join('\n\n'),
    excerpted: true,
  };
}

export function formatFileForPrompt(
  file: FileAttachment,
  query: string,
  charBudget: number,
  index?: number,
): string {
  const metaParts: string[] = [file.fileType.toUpperCase()];
  const sizeStr = formatFileSize(file.size);
  if (sizeStr) metaParts.push(sizeStr);
  if (file.extractNote) metaParts.push(file.extractNote);
  const label = index !== undefined ? `File ${index}: ` : 'File: ';
  const header = `[${label}${file.name} (${metaParts.join(' · ')})]`;

  if (file.extractState !== 'done' || !file.extractedText) {
    const reason =
      file.extractNote ??
      (file.extractState === 'empty'
        ? 'no extractable text found in file.'
        : file.extractState === 'unsupported'
          ? 'binary or unsupported file format — raw content cannot be read as text.'
          : 'could not read file on this device.');
    return `${header}\n${reason}`;
  }

  const wrapperOverhead = header.length + 64;
  const innerBudget = Math.max(300, charBudget - wrapperOverhead);
  const { content, excerpted } = selectFileExcerpts(file.extractedText, query, innerBudget);
  const scopeNote = excerpted
    ? ` (showing relevant excerpts of ${file.extractedChars ?? file.extractedText.length} chars)`
    : '';

  return `${header}${scopeNote}\n"""\n${content}\n"""`;
}
