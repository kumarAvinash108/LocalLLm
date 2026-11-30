/**
 * Pure TypeScript offline document & file text extractor.
 *
 * Extracts readable text on-device without any network calls or extra native
 * dependencies, supporting:
 *  - PDF (.pdf): uncompressed & FlateDecode streams, ObjStm, page tree order,
 *    ToUnicode CMaps, WinAnsi/MacRoman encodings, kerning & line breaks.
 *  - Plain text, Markdown, logs, CSV/TSV, JSON/YAML/TOML/INI, source code.
 *  - Markup & Rich text: HTML/XHTML/SVG, XML, RTF.
 *  - ZIP-based documents: DOCX, PPTX, XLSX, ODT/ODS/ODP, EPUB, generic ZIP.
 *  - Universal fallback: magic-byte sniffing + UTF-8/UTF-16 text detection +
 *    clean binary metadata reporting.
 */

export const MAX_EXTRACTED_CHARS = 100_000;
const MAX_INFLATE_BYTES = 16 * 1024 * 1024; // 16 MB safety cap per compressed stream

export interface FileParseResult {
  fileType: string;
  extractedText: string;
  extractedChars: number;
  extractState: 'done' | 'empty' | 'unsupported' | 'error';
  extractNote?: string;
}

// ============================================================================
// Encoding & Byte Utilities
// ============================================================================

function bytesToLatin1(bytes: Uint8Array, start = 0, end = bytes.length): string {
  const CHUNK = 0x8000;
  const parts: string[] = [];
  for (let i = start; i < end; i += CHUNK) {
    const slice = bytes.subarray(i, Math.min(end, i + CHUNK));
    parts.push(String.fromCharCode(...slice));
  }
  return parts.join('');
}

function decodeUtf8(bytes: Uint8Array): string {
  if (typeof TextDecoder !== 'undefined') {
    try {
      return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    } catch {
      // fall through to manual decoder
    }
  }
  let out = '';
  let i = 0;
  while (i < bytes.length) {
    const b0 = bytes[i++];
    if (b0 < 0x80) {
      out += String.fromCharCode(b0);
    } else if ((b0 & 0xe0) === 0xc0 && i < bytes.length) {
      const b1 = bytes[i++];
      out += String.fromCharCode(((b0 & 0x1f) << 6) | (b1 & 0x3f));
    } else if ((b0 & 0xf0) === 0xe0 && i + 1 < bytes.length) {
      const b1 = bytes[i++];
      const b2 = bytes[i++];
      out += String.fromCharCode(((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f));
    } else if ((b0 & 0xf8) === 0xf0 && i + 2 < bytes.length) {
      const b1 = bytes[i++];
      const b2 = bytes[i++];
      const b3 = bytes[i++];
      const cp = ((b0 & 0x07) << 18) | ((b1 & 0x3f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f);
      if (cp <= 0xffff) {
        out += String.fromCharCode(cp);
      } else {
        const adj = cp - 0x10000;
        out += String.fromCharCode(0xd800 + (adj >> 10), 0xdc00 + (adj & 0x3ff));
      }
    } else {
      out += '\ufffd';
    }
  }
  return out;
}

function decodeUtf16(bytes: Uint8Array, bigEndian: boolean): string {
  let out = '';
  const start =
    bytes.length >= 2 &&
    ((bigEndian && bytes[0] === 0xfe && bytes[1] === 0xff) ||
      (!bigEndian && bytes[0] === 0xff && bytes[1] === 0xfe))
      ? 2
      : 0;
  for (let i = start; i + 1 < bytes.length; i += 2) {
    const code = bigEndian
      ? (bytes[i] << 8) | bytes[i + 1]
      : bytes[i] | (bytes[i + 1] << 8);
    out += String.fromCharCode(code);
  }
  return out;
}

function decodeTextWithBom(bytes: Uint8Array): string {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return decodeUtf8(bytes.subarray(3));
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return decodeUtf16(bytes, true);
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return decodeUtf16(bytes, false);
  }
  return decodeUtf8(bytes);
}

/** Heuristic check: does `bytes` look like readable UTF-8/UTF-16 text? */
function looksLikeTextBytes(bytes: Uint8Array): boolean {
  if (bytes.length === 0) return true;
  if (
    (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) ||
    (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe)
  ) {
    return true;
  }
  const sampleLen = Math.min(bytes.length, 8192);
  let suspicious = 0;
  for (let i = 0; i < sampleLen; i++) {
    const b = bytes[i];
    if (b === 0) return false; // NUL byte in non-UTF16 => binary
    if (b < 0x09 || (b > 0x0d && b < 0x20 && b !== 0x1b)) {
      suspicious++;
    }
  }
  return suspicious / sampleLen < 0.02;
}

export function formatFileSize(bytes?: number): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function cleanExtractedText(raw: string): { text: string; totalChars: number } {
  const normalized = raw
    .replace(/\r\n?/g, '\n')
    .replace(/\u0000/g, '')
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/g, ''))
    .join('\n')
    .replace(/\n{4,}/g, '\n\n\n')
    .trim();

  const totalChars = normalized.length;
  if (totalChars <= MAX_EXTRACTED_CHARS) {
    return { text: normalized, totalChars };
  }
  return {
    text: normalized.slice(0, MAX_EXTRACTED_CHARS).trimEnd() + '\n\n…[truncated for device storage]',
    totalChars,
  };
}

// ============================================================================
// RFC 1951 Pure-TS Inflate (Deflate + Zlib)
// ============================================================================

const LENGTH_BASE = [
  3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31,
  35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258,
];
const LENGTH_EXTRA = [
  0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2,
  3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0,
];
const DIST_BASE = [
  1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193,
  257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577,
];
const DIST_EXTRA = [
  0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6,
  7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13,
];
const CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

interface HuffmanTable {
  counts: Int32Array;
  symbols: Int32Array;
}

function buildHuffmanTable(lengths: Uint8Array, numSymbols: number): HuffmanTable {
  const MAX_BITS = 15;
  const counts = new Int32Array(MAX_BITS + 1);
  for (let i = 0; i < numSymbols; i++) {
    counts[lengths[i]]++;
  }
  counts[0] = 0;

  const offsets = new Int32Array(MAX_BITS + 1);
  let total = 0;
  for (let bits = 1; bits <= MAX_BITS; bits++) {
    offsets[bits] = total;
    total += counts[bits];
  }

  const symbols = new Int32Array(total);
  for (let sym = 0; sym < numSymbols; sym++) {
    const len = lengths[sym];
    if (len !== 0) {
      symbols[offsets[len]++] = sym;
    }
  }
  return { counts, symbols };
}

function buildFixedTables(): { litLen: HuffmanTable; dist: HuffmanTable } {
  const litLengths = new Uint8Array(288);
  for (let i = 0; i <= 143; i++) litLengths[i] = 8;
  for (let i = 144; i <= 255; i++) litLengths[i] = 9;
  for (let i = 256; i <= 279; i++) litLengths[i] = 7;
  for (let i = 280; i <= 287; i++) litLengths[i] = 8;

  const distLengths = new Uint8Array(32);
  distLengths.fill(5);

  return {
    litLen: buildHuffmanTable(litLengths, 288),
    dist: buildHuffmanTable(distLengths, 32),
  };
}

const FIXED_TABLES = buildFixedTables();

export function inflateRaw(src: Uint8Array, startOffset = 0, maxOutput = MAX_INFLATE_BYTES): Uint8Array {
  let bytePos = startOffset;
  let bitBuf = 0;
  let bitCount = 0;

  const readBits = (n: number): number => {
    while (bitCount < n) {
      if (bytePos >= src.length) {
        throw new Error('Unexpected end of deflate stream');
      }
      bitBuf |= src[bytePos++] << bitCount;
      bitCount += 8;
    }
    const val = bitBuf & ((1 << n) - 1);
    bitBuf >>>= n;
    bitCount -= n;
    return val;
  };

  const decodeSymbol = (table: HuffmanTable): number => {
    let code = 0;
    let first = 0;
    let index = 0;
    for (let len = 1; len <= 15; len++) {
      code |= readBits(1);
      const count = table.counts[len];
      if (code - count < first) {
        return table.symbols[index + (code - first)];
      }
      index += count;
      first += count;
      first <<= 1;
      code <<= 1;
    }
    throw new Error('Invalid Huffman code in deflate stream');
  };

  let out = new Uint8Array(Math.min(Math.max(src.length * 3, 1024), maxOutput));
  let outLen = 0;

  const ensureCapacity = (extra: number) => {
    const needed = outLen + extra;
    if (needed > maxOutput) {
      throw new Error('Decompressed stream exceeds maximum allowed size');
    }
    if (needed <= out.length) return;
    let nextCap = out.length * 2;
    while (nextCap < needed) nextCap *= 2;
    nextCap = Math.min(nextCap, maxOutput);
    const next = new Uint8Array(nextCap);
    next.set(out.subarray(0, outLen));
    out = next;
  };

  let isFinal = 0;
  do {
    isFinal = readBits(1);
    const btype = readBits(2);

    if (btype === 0) {
      // Uncompressed block: align to byte boundary
      bitBuf = 0;
      bitCount = 0;
      if (bytePos + 4 > src.length) {
        throw new Error('Truncated stored deflate block');
      }
      const len = src[bytePos] | (src[bytePos + 1] << 8);
      const nlen = src[bytePos + 2] | (src[bytePos + 3] << 8);
      bytePos += 4;
      if ((len ^ 0xffff) !== nlen) {
        throw new Error('Corrupt stored deflate block length');
      }
      if (bytePos + len > src.length) {
        throw new Error('Truncated stored deflate data');
      }
      ensureCapacity(len);
      out.set(src.subarray(bytePos, bytePos + len), outLen);
      outLen += len;
      bytePos += len;
    } else if (btype === 1 || btype === 2) {
      let litTable: HuffmanTable;
      let distTable: HuffmanTable;

      if (btype === 1) {
        litTable = FIXED_TABLES.litLen;
        distTable = FIXED_TABLES.dist;
      } else {
        const hlit = readBits(5) + 257;
        const hdist = readBits(5) + 1;
        const hclen = readBits(4) + 4;

        const clLengths = new Uint8Array(19);
        for (let i = 0; i < hclen; i++) {
          clLengths[CL_ORDER[i]] = readBits(3);
        }
        const clTable = buildHuffmanTable(clLengths, 19);

        const lengths = new Uint8Array(hlit + hdist);
        let idx = 0;
        while (idx < hlit + hdist) {
          const sym = decodeSymbol(clTable);
          if (sym < 16) {
            lengths[idx++] = sym;
          } else if (sym === 16) {
            if (idx === 0) throw new Error('Invalid repeat code in deflate header');
            const repeat = readBits(2) + 3;
            const prev = lengths[idx - 1];
            for (let r = 0; r < repeat && idx < hlit + hdist; r++) {
              lengths[idx++] = prev;
            }
          } else if (sym === 17) {
            const repeat = readBits(3) + 3;
            for (let r = 0; r < repeat && idx < hlit + hdist; r++) {
              lengths[idx++] = 0;
            }
          } else if (sym === 18) {
            const repeat = readBits(7) + 11;
            for (let r = 0; r < repeat && idx < hlit + hdist; r++) {
              lengths[idx++] = 0;
            }
          }
        }
        litTable = buildHuffmanTable(lengths.subarray(0, hlit), hlit);
        distTable = buildHuffmanTable(lengths.subarray(hlit), hdist);
      }

      while (true) {
        const sym = decodeSymbol(litTable);
        if (sym < 256) {
          ensureCapacity(1);
          out[outLen++] = sym;
        } else if (sym === 256) {
          break;
        } else {
          const lenIdx = sym - 257;
          if (lenIdx >= LENGTH_BASE.length) {
            throw new Error('Invalid length symbol in deflate stream');
          }
          const length = LENGTH_BASE[lenIdx] + readBits(LENGTH_EXTRA[lenIdx]);
          const distSym = decodeSymbol(distTable);
          if (distSym >= DIST_BASE.length) {
            throw new Error('Invalid distance symbol in deflate stream');
          }
          const distance = DIST_BASE[distSym] + readBits(DIST_EXTRA[distSym]);
          if (distance > outLen) {
            throw new Error('Invalid back-reference distance in deflate stream');
          }
          ensureCapacity(length);
          for (let i = 0; i < length; i++) {
            out[outLen] = out[outLen - distance];
            outLen++;
          }
        }
      }
    } else {
      throw new Error('Invalid deflate block type');
    }
  } while (!isFinal);

  return out.subarray(0, outLen);
}

export function inflateZlib(src: Uint8Array, maxOutput = MAX_INFLATE_BYTES): Uint8Array {
  if (src.length >= 2) {
    const cmf = src[0];
    const flg = src[1];
    if ((cmf & 0x0f) === 8 && ((cmf << 8) | flg) % 31 === 0) {
      let offset = 2;
      if (flg & 0x20) offset += 4; // FDICT
      return inflateRaw(src, offset, maxOutput);
    }
  }
  return inflateRaw(src, 0, maxOutput);
}

// ============================================================================
// PDF Text Extractor (Pure TS)
// ============================================================================

const WIN_ANSI_HIGH: Record<number, string> = {
  0x80: '€', 0x82: '‚', 0x83: 'ƒ', 0x84: '„', 0x85: '…', 0x86: '†', 0x87: '‡',
  0x88: 'ˆ', 0x89: '‰', 0x8a: 'Š', 0x8b: '‹', 0x8c: 'Œ', 0x8e: 'Ž',
  0x91: '‘', 0x92: '’', 0x93: '“', 0x94: '”', 0x95: '•', 0x96: '–', 0x97: '—',
  0x98: '˜', 0x99: '™', 0x9a: 'š', 0x9b: '›', 0x9c: 'œ', 0x9e: 'ž', 0x9f: 'Ÿ',
};

interface PdfObjectEntry {
  header: string;
  body: string;
  streamBytes?: Uint8Array;
}

type ToUnicodeMap = {
  map: Map<number, string>;
  twoByte: boolean;
};

function decodeAsciiHex(data: Uint8Array): Uint8Array {
  const hex = bytesToLatin1(data).replace(/[^0-9a-fA-F]/g, '');
  const padded = hex.length % 2 === 1 ? hex + '0' : hex;
  const out = new Uint8Array(padded.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(padded.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function decodeAscii85(data: Uint8Array): Uint8Array {
  const str = bytesToLatin1(data).replace(/<~|~>/g, '');
  const out: number[] = [];
  let tuple = 0;
  let count = 0;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    if (c <= 32) continue;
    if (c === 122 && count === 0) {
      // 'z' => 4 zero bytes
      out.push(0, 0, 0, 0);
      continue;
    }
    if (c < 33 || c > 117) continue;
    tuple = tuple * 85 + (c - 33);
    count++;
    if (count === 5) {
      out.push((tuple >>> 24) & 0xff, (tuple >>> 16) & 0xff, (tuple >>> 8) & 0xff, tuple & 0xff);
      tuple = 0;
      count = 0;
    }
  }
  if (count > 1) {
    for (let i = count; i < 5; i++) tuple = tuple * 85 + 84;
    for (let i = 0; i < count - 1; i++) {
      out.push((tuple >>> (24 - i * 8)) & 0xff);
    }
  }
  return new Uint8Array(out);
}

function unfilterPngPredictor(data: Uint8Array, columns: number, bytesPerPixel = 1): Uint8Array {
  const rowSize = columns * bytesPerPixel;
  const stride = rowSize + 1;
  if (stride <= 1 || data.length < stride) return data;
  const rows = Math.floor(data.length / stride);
  const out = new Uint8Array(rows * rowSize);

  const paeth = (a: number, b: number, c: number): number => {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    if (pa <= pb && pa <= pc) return a;
    if (pb <= pc) return b;
    return c;
  };

  for (let r = 0; r < rows; r++) {
    const srcRow = r * stride;
    const dstRow = r * rowSize;
    const filterType = data[srcRow];
    for (let i = 0; i < rowSize; i++) {
      const x = data[srcRow + 1 + i];
      const left = i >= bytesPerPixel ? out[dstRow + i - bytesPerPixel] : 0;
      const up = r > 0 ? out[dstRow - rowSize + i] : 0;
      const upLeft = r > 0 && i >= bytesPerPixel ? out[dstRow - rowSize + i - bytesPerPixel] : 0;
      let val = x;
      if (filterType === 1) val = (x + left) & 0xff;
      else if (filterType === 2) val = (x + up) & 0xff;
      else if (filterType === 3) val = (x + ((left + up) >> 1)) & 0xff;
      else if (filterType === 4) val = (x + paeth(left, up, upLeft)) & 0xff;
      out[dstRow + i] = val;
    }
  }
  return out;
}

function decodePdfStream(header: string, rawBytes: Uint8Array): Uint8Array | null {
  const filterMatch = header.match(/\/Filter\s*(\[[^\]]*\]|\/[A-Za-z0-9]+)/);
  if (!filterMatch) return rawBytes;

  const filters = Array.from(filterMatch[1].matchAll(/\/([A-Za-z0-9]+)/g)).map((m) => m[1]);
  let data = rawBytes;

  for (const filter of filters) {
    try {
      if (filter === 'FlateDecode' || filter === 'Fl') {
        data = inflateZlib(data);
      } else if (filter === 'ASCIIHexDecode' || filter === 'AHx') {
        data = decodeAsciiHex(data);
      } else if (filter === 'ASCII85Decode' || filter === 'A85') {
        data = decodeAscii85(data);
      } else {
        // Unsupported stream filter (e.g. DCTDecode image, LZWDecode, JBIG2)
        return null;
      }
    } catch {
      return null;
    }
  }

  const predictorMatch = header.match(/\/Predictor\s+(\d+)/);
  if (predictorMatch) {
    const predictor = parseInt(predictorMatch[1], 10);
    if (predictor >= 10) {
      const colsMatch = header.match(/\/Columns\s+(\d+)/);
      const bpcMatch = header.match(/\/BitsPerComponent\s+(\d+)/);
      const colorsMatch = header.match(/\/Colors\s+(\d+)/);
      const cols = colsMatch ? parseInt(colsMatch[1], 10) : 1;
      const bpc = bpcMatch ? parseInt(bpcMatch[1], 10) : 8;
      const colors = colorsMatch ? parseInt(colorsMatch[1], 10) : 1;
      const bpp = Math.max(1, Math.ceil((colors * bpc) / 8));
      data = unfilterPngPredictor(data, cols, bpp);
    }
  }

  return data;
}

function parsePdfObjects(bytes: Uint8Array): {
  objects: Map<number, PdfObjectEntry>;
  latin1: string;
} {
  const latin1 = bytesToLatin1(bytes);
  const objects = new Map<number, PdfObjectEntry>();

  const objHeaderRegex = /(\d+)\s+(\d+)\s+obj\b/g;
  let match: RegExpExecArray | null;
  while ((match = objHeaderRegex.exec(latin1)) !== null) {
    const objNum = parseInt(match[1], 10);
    const bodyStart = match.index + match[0].length;

    // Locate matching endobj while skipping over stream...endstream data
    let cursor = bodyStart;
    let streamBytes: Uint8Array | undefined;
    let dictHeader = '';

    // Check if there is a stream before endobj
    const nextEndObj = latin1.indexOf('endobj', cursor);
    if (nextEndObj === -1) break;

    const nextStream = latin1.indexOf('stream', cursor);
    if (nextStream !== -1 && nextStream < nextEndObj) {
      // Ensure 'stream' is a token boundary (not inside /Somethingstream)
      const prevChar = nextStream > 0 ? latin1[nextStream - 1] : ' ';
      const afterStream = nextStream + 6;
      const nextChar = latin1[afterStream];
      if (
        /[\s>\]]/.test(prevChar) &&
        (nextChar === '\r' || nextChar === '\n')
      ) {
        dictHeader = latin1.slice(bodyStart, nextStream);
        let streamDataStart = afterStream;
        if (latin1[streamDataStart] === '\r' && latin1[streamDataStart + 1] === '\n') {
          streamDataStart += 2;
        } else if (latin1[streamDataStart] === '\n' || latin1[streamDataStart] === '\r') {
          streamDataStart += 1;
        }

        // Respect /Length if it is an inline integer (faster and safer than searching endstream)
        let streamDataEnd = -1;
        const lenMatch = dictHeader.match(/\/Length\s+(\d+)(?!\s+\d+\s+R)/);
        if (lenMatch) {
          const declaredLen = parseInt(lenMatch[1], 10);
          if (declaredLen >= 0 && streamDataStart + declaredLen <= bytes.length) {
            const tail = latin1.slice(
              streamDataStart + declaredLen,
              streamDataStart + declaredLen + 20,
            );
            if (/^\s*endstream/.test(tail)) {
              streamDataEnd = streamDataStart + declaredLen;
            }
          }
        }
        if (streamDataEnd === -1) {
          const endStreamPos = latin1.indexOf('endstream', streamDataStart);
          if (endStreamPos !== -1) {
            streamDataEnd = endStreamPos;
            // Strip trailing EOL before endstream
            if (streamDataEnd > streamDataStart && latin1[streamDataEnd - 1] === '\n') {
              streamDataEnd--;
            }
            if (streamDataEnd > streamDataStart && latin1[streamDataEnd - 1] === '\r') {
              streamDataEnd--;
            }
          }
        }
        if (streamDataEnd !== -1 && streamDataEnd >= streamDataStart) {
          streamBytes = bytes.subarray(streamDataStart, streamDataEnd);
          const realEndObj = latin1.indexOf('endobj', streamDataEnd);
          if (realEndObj !== -1) {
            cursor = realEndObj + 6;
          }
        }
      }
    }

    if (!streamBytes) {
      dictHeader = latin1.slice(bodyStart, nextEndObj);
      cursor = nextEndObj + 6;
    }

    objects.set(objNum, {
      header: dictHeader,
      body: dictHeader,
      streamBytes,
    });
    objHeaderRegex.lastIndex = cursor;
  }

  // Expand PDF 1.5+ compressed object streams (/Type /ObjStm)
  for (const entry of Array.from(objects.values())) {
    if (!entry.streamBytes || !/\/Type\s*\/ObjStm\b/.test(entry.header)) continue;
    const nMatch = entry.header.match(/\/N\s+(\d+)/);
    const firstMatch = entry.header.match(/\/First\s+(\d+)/);
    if (!nMatch || !firstMatch) continue;
    const n = parseInt(nMatch[1], 10);
    const first = parseInt(firstMatch[1], 10);
    const decoded = decodePdfStream(entry.header, entry.streamBytes);
    if (!decoded || first > decoded.length) continue;

    const headerStr = bytesToLatin1(decoded, 0, first);
    const nums = headerStr.trim().split(/\s+/).map((v) => parseInt(v, 10));
    const pairs: { objNum: number; offset: number }[] = [];
    for (let i = 0; i + 1 < nums.length && pairs.length < n; i += 2) {
      pairs.push({ objNum: nums[i], offset: first + nums[i + 1] });
    }
    for (let i = 0; i < pairs.length; i++) {
      const start = pairs[i].offset;
      const end = i + 1 < pairs.length ? pairs[i + 1].offset : decoded.length;
      if (start >= 0 && end >= start && end <= decoded.length) {
        const body = bytesToLatin1(decoded, start, end);
        if (!objects.has(pairs[i].objNum)) {
          objects.set(pairs[i].objNum, { header: body, body });
        }
      }
    }
  }

  return { objects, latin1 };
}

function hexToUnicodeString(hex: string): string {
  const clean = hex.replace(/\s+/g, '');
  if (clean.length === 0) return '';
  let out = '';
  if (clean.length <= 2) {
    return String.fromCharCode(parseInt(clean, 16));
  }
  const padded = clean.length % 4 === 0 ? clean : clean.padStart(clean.length + (4 - (clean.length % 4)), '0');
  for (let i = 0; i < padded.length; i += 4) {
    const code = parseInt(padded.slice(i, i + 4), 16);
    if (code !== 0) out += String.fromCharCode(code);
  }
  return out;
}

function parseToUnicodeCMap(cmapText: string): ToUnicodeMap {
  const map = new Map<number, string>();
  let twoByte = false;

  const bfcharRegex = /beginbfchar\s*([\s\S]*?)\s*endbfchar/g;
  let m: RegExpExecArray | null;
  while ((m = bfcharRegex.exec(cmapText)) !== null) {
    const pairRegex = /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g;
    let p: RegExpExecArray | null;
    while ((p = pairRegex.exec(m[1])) !== null) {
      if (p[1].length > 2) twoByte = true;
      const srcCode = parseInt(p[1], 16);
      const dst = hexToUnicodeString(p[2]);
      if (dst) map.set(srcCode, dst);
    }
  }

  const bfrangeRegex = /beginbfrange\s*([\s\S]*?)\s*endbfrange/g;
  while ((m = bfrangeRegex.exec(cmapText)) !== null) {
    const lines = m[1].split(/\r?\n/);
    for (const line of lines) {
      const arrayMatch = line.match(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*\[([^\]]+)\]/);
      if (arrayMatch) {
        if (arrayMatch[1].length > 2) twoByte = true;
        const start = parseInt(arrayMatch[1], 16);
        const end = parseInt(arrayMatch[2], 16);
        const targets = Array.from(arrayMatch[3].matchAll(/<([0-9a-fA-F]+)>/g)).map((t) => t[1]);
        for (let code = start, idx = 0; code <= end && idx < targets.length && idx < 4096; code++, idx++) {
          const dst = hexToUnicodeString(targets[idx]);
          if (dst) map.set(code, dst);
        }
        continue;
      }
      const rangeMatch = line.match(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/);
      if (rangeMatch) {
        if (rangeMatch[1].length > 2) twoByte = true;
        const start = parseInt(rangeMatch[1], 16);
        const end = parseInt(rangeMatch[2], 16);
        let dstStart = parseInt(rangeMatch[3], 16);
        for (let code = start, count = 0; code <= end && count < 4096; code++, count++) {
          map.set(code, String.fromCodePoint(dstStart++));
        }
      }
    }
  }

  return { map, twoByte };
}

function decodePdfBytesWithFont(rawBytes: Uint8Array, fontMap?: ToUnicodeMap): string {
  if (rawBytes.length === 0) return '';

  // UTF-16BE BOM inside literal/hex string
  if (rawBytes.length >= 2 && rawBytes[0] === 0xfe && rawBytes[1] === 0xff) {
    return decodeUtf16(rawBytes, true);
  }

  if (fontMap && fontMap.map.size > 0) {
    let out = '';
    if (fontMap.twoByte && rawBytes.length % 2 === 0) {
      for (let i = 0; i + 1 < rawBytes.length; i += 2) {
        const code = (rawBytes[i] << 8) | rawBytes[i + 1];
        const mapped = fontMap.map.get(code);
        if (mapped !== undefined) {
          out += mapped;
        } else {
          const single = fontMap.map.get(rawBytes[i]) ?? '';
          const single2 = fontMap.map.get(rawBytes[i + 1]) ?? '';
          if (single || single2) out += single + single2;
          else if (code >= 0x20 && code <= 0x7e) out += String.fromCharCode(code);
        }
      }
      return out;
    }
    for (let i = 0; i < rawBytes.length; i++) {
      const code = rawBytes[i];
      const mapped = fontMap.map.get(code);
      if (mapped !== undefined) {
        out += mapped;
      } else if (code >= 0x20 && code <= 0x7e) {
        out += String.fromCharCode(code);
      } else if (WIN_ANSI_HIGH[code]) {
        out += WIN_ANSI_HIGH[code];
      } else if (code >= 0xa0) {
        out += String.fromCharCode(code);
      }
    }
    return out;
  }

  let out = '';
  for (let i = 0; i < rawBytes.length; i++) {
    const b = rawBytes[i];
    if (b === 0x09 || b === 0x0a || b === 0x0d) {
      out += String.fromCharCode(b);
    } else if (b >= 0x20 && b <= 0x7e) {
      out += String.fromCharCode(b);
    } else if (WIN_ANSI_HIGH[b]) {
      out += WIN_ANSI_HIGH[b];
    } else if (b >= 0xa0) {
      out += String.fromCharCode(b);
    }
  }
  return out;
}

function unescapePdfLiteralBytes(str: string): Uint8Array {
  const bytes: number[] = [];
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (ch !== '\\') {
      bytes.push(ch.charCodeAt(0) & 0xff);
      continue;
    }
    i++;
    if (i >= str.length) break;
    const esc = str[i];
    if (esc === 'n') bytes.push(0x0a);
    else if (esc === 'r') bytes.push(0x0d);
    else if (esc === 't') bytes.push(0x09);
    else if (esc === 'b') bytes.push(0x08);
    else if (esc === 'f') bytes.push(0x0c);
    else if (esc === '(' || esc === ')' || esc === '\\') bytes.push(esc.charCodeAt(0));
    else if (esc === '\r') {
      if (str[i + 1] === '\n') i++;
    } else if (esc === '\n') {
      // line continuation: skip
    } else if (esc >= '0' && esc <= '7') {
      let oct = esc;
      for (let k = 0; k < 2 && i + 1 < str.length && str[i + 1] >= '0' && str[i + 1] <= '7'; k++) {
        oct += str[++i];
      }
      bytes.push(parseInt(oct, 8) & 0xff);
    } else {
      bytes.push(esc.charCodeAt(0) & 0xff);
    }
  }
  return new Uint8Array(bytes);
}

type PdfToken =
  | { type: 'str'; bytes: Uint8Array }
  | { type: 'name'; value: string }
  | { type: 'num'; value: number }
  | { type: 'op'; value: string }
  | { type: 'arr'; items: PdfToken[] };

function tokenizePdfContent(streamText: string): PdfToken[] {
  const tokens: PdfToken[] = [];
  const len = streamText.length;
  let i = 0;

  const parseArray = (): PdfToken => {
    const items: PdfToken[] = [];
    i++; // skip '['
    while (i < len) {
      const c = streamText[i];
      if (c === ']') {
        i++;
        break;
      }
      const next = readToken();
      if (next) items.push(next);
    }
    return { type: 'arr', items };
  };

  const readToken = (): PdfToken | null => {
    while (i < len) {
      const c = streamText[i];
      if (c === '%') {
        while (i < len && streamText[i] !== '\n' && streamText[i] !== '\r') i++;
        continue;
      }
      if (/\s/.test(c)) {
        i++;
        continue;
      }
      break;
    }
    if (i >= len) return null;

    const c = streamText[i];
    if (c === '(') {
      i++;
      let depth = 1;
      const start = i;
      while (i < len && depth > 0) {
        if (streamText[i] === '\\') {
          i += 2;
          continue;
        }
        if (streamText[i] === '(') depth++;
        else if (streamText[i] === ')') depth--;
        if (depth > 0) i++;
      }
      const raw = streamText.slice(start, i);
      if (i < len && streamText[i] === ')') i++;
      return { type: 'str', bytes: unescapePdfLiteralBytes(raw) };
    }

    if (c === '<' && streamText[i + 1] !== '<') {
      i++;
      const start = i;
      while (i < len && streamText[i] !== '>') i++;
      const hex = streamText.slice(start, i).replace(/\s+/g, '');
      if (i < len && streamText[i] === '>') i++;
      const padded = hex.length % 2 === 1 ? hex + '0' : hex;
      const bytes = new Uint8Array(padded.length / 2);
      for (let j = 0; j < bytes.length; j++) {
        bytes[j] = parseInt(padded.slice(j * 2, j * 2 + 2), 16) || 0;
      }
      return { type: 'str', bytes };
    }

    if (c === '<' && streamText[i + 1] === '<') {
      i += 2;
      return { type: 'op', value: '<<' };
    }
    if (c === '>' && streamText[i + 1] === '>') {
      i += 2;
      return { type: 'op', value: '>>' };
    }
    if (c === '[') return parseArray();
    if (c === ']') {
      i++;
      return { type: 'op', value: ']' };
    }
    if (c === '/') {
      i++;
      const start = i;
      while (i < len && !/[\s()<>\[\]{}/%]/.test(streamText[i])) i++;
      return { type: 'name', value: streamText.slice(start, i) };
    }

    const start = i;
    while (i < len && !/[\s()<>\[\]{}/%]/.test(streamText[i])) i++;
    const word = streamText.slice(start, i);
    if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(word)) {
      return { type: 'num', value: parseFloat(word) };
    }
    return { type: 'op', value: word };
  };

  while (i < len) {
    const tok = readToken();
    if (tok) tokens.push(tok);
  }
  return tokens;
}

function extractTextFromContentStream(
  streamBytes: Uint8Array,
  fonts: Map<string, ToUnicodeMap>,
): string {
  const streamText = bytesToLatin1(streamBytes);
  if (!/(?:Tj|TJ|'|")/.test(streamText)) return '';

  const tokens = tokenizePdfContent(streamText);
  const stack: PdfToken[] = [];
  const out: string[] = [];

  let currentFont: ToUnicodeMap | undefined;
  let lastTmY: number | null = null;

  const appendText = (s: string) => {
    if (!s) return;
    out.push(s);
  };

  const ensureNewline = () => {
    if (out.length === 0) return;
    const last = out[out.length - 1];
    if (!last.endsWith('\n')) out.push('\n');
  };

  const ensureSpace = () => {
    if (out.length === 0) return;
    const last = out[out.length - 1];
    if (!/[\s\n]$/.test(last)) out.push(' ');
  };

  for (const tok of tokens) {
    if (tok.type !== 'op') {
      stack.push(tok);
      if (stack.length > 64) stack.shift();
      continue;
    }

    const op = tok.value;
    if (op === 'Tf' && stack.length >= 2) {
      const fontTok = stack[stack.length - 2];
      if (fontTok.type === 'name') {
        currentFont = fonts.get(fontTok.value);
      }
      stack.length = 0;
    } else if (op === 'BT') {
      lastTmY = null;
      stack.length = 0;
    } else if (op === 'ET') {
      ensureNewline();
      lastTmY = null;
      stack.length = 0;
    } else if (op === 'T*') {
      ensureNewline();
      stack.length = 0;
    } else if ((op === 'Td' || op === 'TD') && stack.length >= 2) {
      const dxTok = stack[stack.length - 2];
      const dyTok = stack[stack.length - 1];
      const dx = dxTok.type === 'num' ? dxTok.value : 0;
      const dy = dyTok.type === 'num' ? dyTok.value : 0;
      if (Math.abs(dy) > 0.5) ensureNewline();
      else if (dx > 2) ensureSpace();
      stack.length = 0;
    } else if (op === 'Tm' && stack.length >= 6) {
      const yTok = stack[stack.length - 1];
      const y = yTok.type === 'num' ? yTok.value : null;
      if (y !== null && lastTmY !== null && Math.abs(y - lastTmY) > 1) {
        ensureNewline();
      } else if (y !== null && lastTmY !== null) {
        ensureSpace();
      }
      if (y !== null) lastTmY = y;
      stack.length = 0;
    } else if (op === 'Tj' && stack.length >= 1) {
      const sTok = stack[stack.length - 1];
      if (sTok.type === 'str') {
        appendText(decodePdfBytesWithFont(sTok.bytes, currentFont));
      }
      stack.length = 0;
    } else if (op === 'TJ' && stack.length >= 1) {
      const aTok = stack[stack.length - 1];
      if (aTok.type === 'arr') {
        for (const item of aTok.items) {
          if (item.type === 'str') {
            appendText(decodePdfBytesWithFont(item.bytes, currentFont));
          } else if (item.type === 'num' && item.value < -120) {
            ensureSpace();
          }
        }
      }
      stack.length = 0;
    } else if (op === "'" && stack.length >= 1) {
      ensureNewline();
      const sTok = stack[stack.length - 1];
      if (sTok.type === 'str') {
        appendText(decodePdfBytesWithFont(sTok.bytes, currentFont));
      }
      stack.length = 0;
    } else if (op === '"' && stack.length >= 3) {
      ensureNewline();
      const sTok = stack[stack.length - 1];
      if (sTok.type === 'str') {
        appendText(decodePdfBytesWithFont(sTok.bytes, currentFont));
      }
      stack.length = 0;
    } else {
      stack.length = 0;
    }
  }

  return out
    .join('')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

function collectFontsFromResources(
  resText: string,
  objects: Map<number, PdfObjectEntry>,
  cmapCache: Map<number, ToUnicodeMap>,
): Map<string, ToUnicodeMap> {
  const fonts = new Map<string, ToUnicodeMap>();
  if (!resText) return fonts;

  let resolvedRes = resText;
  const resRef = resText.match(/\/Resources\s+(\d+)\s+\d+\s+R/);
  if (resRef) {
    resolvedRes = objects.get(parseInt(resRef[1], 10))?.body ?? resText;
  }

  let fontDictText = '';
  const fontRef = resolvedRes.match(/\/Font\s+(\d+)\s+\d+\s+R/);
  if (fontRef) {
    fontDictText = objects.get(parseInt(fontRef[1], 10))?.body ?? '';
  } else {
    const inlineStart = resolvedRes.indexOf('/Font');
    if (inlineStart !== -1) {
      const openIdx = resolvedRes.indexOf('<<', inlineStart);
      if (openIdx !== -1) {
        let depth = 0;
        let endIdx = openIdx;
        while (endIdx < resolvedRes.length) {
          if (resolvedRes[endIdx] === '<' && resolvedRes[endIdx + 1] === '<') {
            depth++;
            endIdx += 2;
            continue;
          }
          if (resolvedRes[endIdx] === '>' && resolvedRes[endIdx + 1] === '>') {
            depth--;
            endIdx += 2;
            if (depth <= 0) break;
            continue;
          }
          endIdx++;
        }
        fontDictText = resolvedRes.slice(openIdx, endIdx);
      }
    }
  }

  if (!fontDictText) return fonts;

  const entryRegex = /\/([A-Za-z0-9_+.-]+)\s+(\d+)\s+\d+\s+R/g;
  let m: RegExpExecArray | null;
  while ((m = entryRegex.exec(fontDictText)) !== null) {
    const fontKey = m[1];
    const fontObjNum = parseInt(m[2], 10);
    const fontObj = objects.get(fontObjNum);
    if (!fontObj) continue;

    const toUniMatch = fontObj.body.match(/\/ToUnicode\s+(\d+)\s+\d+\s+R/);
    if (!toUniMatch) continue;
    const cmapObjNum = parseInt(toUniMatch[1], 10);
    let cmap = cmapCache.get(cmapObjNum);
    if (!cmap) {
      const cmapObj = objects.get(cmapObjNum);
      if (cmapObj?.streamBytes) {
        const decoded = decodePdfStream(cmapObj.header, cmapObj.streamBytes);
        if (decoded) {
          cmap = parseToUnicodeCMap(bytesToLatin1(decoded));
          cmapCache.set(cmapObjNum, cmap);
        }
      }
    }
    if (cmap) fonts.set(fontKey, cmap);
  }

  return fonts;
}

export function extractPdfText(bytes: Uint8Array): {
  text: string;
  pageCount: number;
  hasText: boolean;
} {
  const { objects, latin1 } = parsePdfObjects(bytes);
  const cmapCache = new Map<number, ToUnicodeMap>();

  // Find root catalog -> pages
  let rootObjNum: number | null = null;
  const trailerRoot = latin1.match(/\/Root\s+(\d+)\s+\d+\s+R/);
  if (trailerRoot) {
    rootObjNum = parseInt(trailerRoot[1], 10);
  } else {
    for (const [num, obj] of objects) {
      if (/\/Type\s*\/Catalog\b/.test(obj.body)) {
        rootObjNum = num;
        break;
      }
    }
  }

  interface PageTarget {
    objNum: number;
    inheritedResources: string;
  }

  const pages: PageTarget[] = [];
  const visited = new Set<number>();

  const walkPages = (nodeNum: number, inheritedResources: string) => {
    if (visited.has(nodeNum)) return;
    visited.add(nodeNum);
    const node = objects.get(nodeNum);
    if (!node) return;

    const hasOwnResources = /\/Resources\b/.test(node.body);
    const resScope = hasOwnResources ? node.body : inheritedResources;

    const kidsMatch = node.body.match(/\/Kids\s*\[([^\]]*)\]/);
    if (kidsMatch && /\/Type\s*\/Pages\b/.test(node.body)) {
      const refs = Array.from(kidsMatch[1].matchAll(/(\d+)\s+\d+\s+R/g));
      for (const r of refs) {
        walkPages(parseInt(r[1], 10), resScope);
      }
      return;
    }

    if (/\/Type\s*\/Page\b/.test(node.body) || /\/Contents\b/.test(node.body)) {
      pages.push({ objNum: nodeNum, inheritedResources: resScope });
    }
  };

  if (rootObjNum !== null) {
    const catalog = objects.get(rootObjNum);
    const pagesRef = catalog?.body.match(/\/Pages\s+(\d+)\s+\d+\s+R/);
    if (pagesRef) {
      walkPages(parseInt(pagesRef[1], 10), '');
    }
  }

  // Fallback if catalog/page tree is missing or malformed
  if (pages.length === 0) {
    for (const [num, obj] of objects) {
      if (/\/Type\s*\/Page\b/.test(obj.body) && !/\/Type\s*\/Pages\b/.test(obj.body)) {
        pages.push({ objNum: num, inheritedResources: obj.body });
      }
    }
  }

  const pageTexts: string[] = [];

  if (pages.length > 0) {
    for (let idx = 0; idx < pages.length; idx++) {
      const page = pages[idx];
      const pageObj = objects.get(page.objNum);
      if (!pageObj) continue;

      const fonts = collectFontsFromResources(page.inheritedResources || pageObj.body, objects, cmapCache);
      const contentRefs: number[] = [];

      const arrayMatch = pageObj.body.match(/\/Contents\s*\[([^\]]*)\]/);
      if (arrayMatch) {
        for (const m of arrayMatch[1].matchAll(/(\d+)\s+\d+\s+R/g)) {
          contentRefs.push(parseInt(m[1], 10));
        }
      } else {
        const singleMatch = pageObj.body.match(/\/Contents\s+(\d+)\s+\d+\s+R/);
        if (singleMatch) {
          contentRefs.push(parseInt(singleMatch[1], 10));
        }
      }

      const chunks: string[] = [];
      for (const refNum of contentRefs) {
        const streamObj = objects.get(refNum);
        if (!streamObj?.streamBytes) continue;
        const decoded = decodePdfStream(streamObj.header, streamObj.streamBytes);
        if (!decoded) continue;
        const txt = extractTextFromContentStream(decoded, fonts);
        if (txt) chunks.push(txt);
      }

      const joined = chunks.join('\n').trim();
      if (joined) {
        pageTexts.push(pages.length > 1 ? `[Page ${idx + 1}]\n${joined}` : joined);
      }
    }
  } else {
    // Last-resort fallback: scan all decoded streams containing PDF text operators
    const allFonts = new Map<string, ToUnicodeMap>();
    for (const obj of objects.values()) {
      if (/\/ToUnicode\s+\d+\s+\d+\s+R/.test(obj.body)) {
        const m = obj.body.match(/\/ToUnicode\s+(\d+)\s+\d+\s+R/);
        if (m) {
          const cmapObj = objects.get(parseInt(m[1], 10));
          if (cmapObj?.streamBytes) {
            const decoded = decodePdfStream(cmapObj.header, cmapObj.streamBytes);
            if (decoded) {
              const cmap = parseToUnicodeCMap(bytesToLatin1(decoded));
              if (!allFonts.has('default')) allFonts.set('default', cmap);
            }
          }
        }
      }
    }
    for (const obj of objects.values()) {
      if (!obj.streamBytes) continue;
      if (/\/Type\s*\/ObjStm\b/.test(obj.header)) continue;
      const decoded = decodePdfStream(obj.header, obj.streamBytes);
      if (!decoded) continue;
      const txt = extractTextFromContentStream(decoded, allFonts);
      if (txt) pageTexts.push(txt);
    }
  }

  const finalText = pageTexts.join('\n\n').trim();
  return {
    text: finalText,
    pageCount: pages.length || (finalText ? 1 : 0),
    hasText: finalText.length > 0 && /[\p{L}\p{N}]/u.test(finalText),
  };
}

// ============================================================================
// ZIP Reader & Office / EPUB Extractors (DOCX, PPTX, XLSX, ODT, EPUB, ZIP)
// ============================================================================

interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

function readUint16LE(b: Uint8Array, off: number): number {
  return b[off] | (b[off + 1] << 8);
}

function readUint32LE(b: Uint8Array, off: number): number {
  return (b[off] | (b[off + 1] << 8) | (b[off + 2] << 16) | (b[off + 3] << 24)) >>> 0;
}

function parseZipEntries(bytes: Uint8Array): ZipEntry[] {
  // Find End of Central Directory signature 0x06054b50
  const minPos = Math.max(0, bytes.length - 65557);
  let eocdOffset = -1;
  for (let i = bytes.length - 22; i >= minPos; i--) {
    if (
      bytes[i] === 0x50 &&
      bytes[i + 1] === 0x4b &&
      bytes[i + 2] === 0x05 &&
      bytes[i + 3] === 0x06
    ) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error('Invalid ZIP archive');
  }

  const cdOffset = readUint32LE(bytes, eocdOffset + 16);
  const totalEntries = readUint16LE(bytes, eocdOffset + 10);

  const entries: ZipEntry[] = [];
  let ptr = cdOffset;
  for (let idx = 0; idx < totalEntries && ptr + 46 <= bytes.length; idx++) {
    if (readUint32LE(bytes, ptr) !== 0x02014b50) break;
    const method = readUint16LE(bytes, ptr + 10);
    const compressedSize = readUint32LE(bytes, ptr + 20);
    const uncompressedSize = readUint32LE(bytes, ptr + 24);
    const nameLen = readUint16LE(bytes, ptr + 28);
    const extraLen = readUint16LE(bytes, ptr + 30);
    const commentLen = readUint16LE(bytes, ptr + 32);
    const localHeaderOffset = readUint32LE(bytes, ptr + 42);

    const nameStart = ptr + 46;
    if (nameStart + nameLen > bytes.length) break;
    const name = decodeUtf8(bytes.subarray(nameStart, nameStart + nameLen));

    entries.push({
      name,
      method,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    });
    ptr = nameStart + nameLen + extraLen + commentLen;
  }

  return entries;
}

function readZipEntryBytes(bytes: Uint8Array, entry: ZipEntry): Uint8Array {
  const off = entry.localHeaderOffset;
  if (off + 30 > bytes.length || readUint32LE(bytes, off) !== 0x04034b50) {
    throw new Error(`Invalid local ZIP header for ${entry.name}`);
  }
  const nameLen = readUint16LE(bytes, off + 26);
  const extraLen = readUint16LE(bytes, off + 28);
  const dataStart = off + 30 + nameLen + extraLen;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > bytes.length) {
    throw new Error(`Truncated ZIP entry ${entry.name}`);
  }
  const slice = bytes.subarray(dataStart, dataEnd);
  if (entry.method === 0) return slice;
  if (entry.method === 8) return inflateRaw(slice);
  throw new Error(`Unsupported ZIP compression method ${entry.method}`);
}

function decodeXmlEntities(str: string): string {
  return str.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (_, entity: string) => {
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      const cp = parseInt(entity.slice(2), 16);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : _;
    }
    if (entity.startsWith('#')) {
      const cp = parseInt(entity.slice(1), 10);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : _;
    }
    switch (entity) {
      case 'amp': return '&';
      case 'lt': return '<';
      case 'gt': return '>';
      case 'quot': return '"';
      case 'apos': return "'";
      case 'nbsp': return ' ';
      default: return _;
    }
  });
}

function stripMarkupToText(html: string): string {
  return decodeXmlEntities(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/<style[\s\S]*?<\/style>/gi, '')
      .replace(/<noscript[\s\S]*?<\/noscript>/gi, '')
      .replace(/<(?:br|hr)\s*\/?>/gi, '\n')
      .replace(/<\/(?:p|div|h[1-6]|li|tr|blockquote|section|article|header|footer|pre)>/gi, '\n')
      .replace(/<\/(?:td|th)>/gi, '\t')
      .replace(/<[^>]+>/g, ''),
  )
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function extractDocxXmlText(xml: string): string {
  const withBreaks = xml
    .replace(/<w:tab[^>]*\/>/g, '\t')
    .replace(/<w:(?:br|cr)[^>]*\/>/g, '\n')
    .replace(/<\/w:p>/g, '\n')
    .replace(/<\/w:tr>/g, '\n')
    .replace(/<\/w:tc>/g, '\t');
  const runs: string[] = [];
  const tokenRegex = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|(\n|\t)/g;
  let m: RegExpExecArray | null;
  while ((m = tokenRegex.exec(withBreaks)) !== null) {
    if (m[2]) runs.push(m[2]);
    else if (m[1] !== undefined) runs.push(decodeXmlEntities(m[1]));
  }
  return runs.join('').replace(/\n{3,}/g, '\n\n').trim();
}

function extractPptxSlideText(xml: string): string {
  const withBreaks = xml.replace(/<\/a:p>/g, '\n');
  const parts: string[] = [];
  const regex = /<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>|(\n)/g;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(withBreaks)) !== null) {
    if (m[2]) parts.push('\n');
    else if (m[1] !== undefined) parts.push(decodeXmlEntities(m[1]));
  }
  return parts.join('').replace(/\n{3,}/g, '\n\n').trim();
}

function extractXlsxText(bytes: Uint8Array, entries: ZipEntry[]): string {
  const sharedEntry = entries.find((e) => e.name === 'xl/sharedStrings.xml');
  const sharedStrings: string[] = [];
  if (sharedEntry) {
    const sstXml = decodeUtf8(readZipEntryBytes(bytes, sharedEntry));
    const siRegex = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
    let si: RegExpExecArray | null;
    while ((si = siRegex.exec(sstXml)) !== null) {
      const texts: string[] = [];
      const tRegex = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g;
      let t: RegExpExecArray | null;
      while ((t = tRegex.exec(si[1])) !== null) {
        texts.push(decodeXmlEntities(t[1]));
      }
      sharedStrings.push(texts.join(''));
    }
  }

  const sheetEntries = entries
    .filter((e) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(e.name))
    .sort((a, b) => {
      const na = parseInt(a.name.match(/(\d+)/)?.[1] ?? '0', 10);
      const nb = parseInt(b.name.match(/(\d+)/)?.[1] ?? '0', 10);
      return na - nb;
    });

  const sections: string[] = [];
  for (let idx = 0; idx < sheetEntries.length; idx++) {
    const sheetXml = decodeUtf8(readZipEntryBytes(bytes, sheetEntries[idx]));
    const rows: string[] = [];
    const rowRegex = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
    let r: RegExpExecArray | null;
    while ((r = rowRegex.exec(sheetXml)) !== null) {
      const cells: string[] = [];
      const cellRegex = /<c\b([^>]*)>([\s\S]*?)<\/c>/g;
      let c: RegExpExecArray | null;
      while ((c = cellRegex.exec(r[1])) !== null) {
        const attrs = c[1];
        const body = c[2];
        const typeMatch = attrs.match(/\bt="([^"]+)"/);
        const cellType = typeMatch ? typeMatch[1] : '';

        if (cellType === 'inlineStr') {
          const t = body.match(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/);
          cells.push(t ? decodeXmlEntities(t[1]) : '');
        } else {
          const v = body.match(/<v>([\s\S]*?)<\/v>/);
          if (!v) continue;
          const rawVal = v[1];
          if (cellType === 's') {
            const sIdx = parseInt(rawVal, 10);
            cells.push(sharedStrings[sIdx] ?? '');
          } else if (cellType === 'b') {
            cells.push(rawVal === '1' ? 'TRUE' : 'FALSE');
          } else {
            cells.push(decodeXmlEntities(rawVal));
          }
        }
      }
      if (cells.some((cell) => cell.trim() !== '')) {
        rows.push(cells.join(' | '));
      }
    }
    if (rows.length > 0) {
      sections.push(
        sheetEntries.length > 1 ? `[Sheet ${idx + 1}]\n${rows.join('\n')}` : rows.join('\n'),
      );
    }
  }
  return sections.join('\n\n').trim();
}

function extractZipBasedFile(bytes: Uint8Array, ext: string): {
  fileType: string;
  text: string;
  note?: string;
} {
  const entries = parseZipEntries(bytes);
  const names = new Set(entries.map((e) => e.name));

  // DOCX
  if (ext === 'docx' || names.has('word/document.xml')) {
    const docEntry = entries.find((e) => e.name === 'word/document.xml');
    const parts: string[] = [];
    if (docEntry) {
      parts.push(extractDocxXmlText(decodeUtf8(readZipEntryBytes(bytes, docEntry))));
    }
    const extra = entries.filter((e) => /^word\/(header|footer)\d+\.xml$/.test(e.name));
    for (const e of extra) {
      const txt = extractDocxXmlText(decodeUtf8(readZipEntryBytes(bytes, e)));
      if (txt) parts.push(txt);
    }
    return { fileType: 'docx', text: parts.filter(Boolean).join('\n\n').trim() };
  }

  // PPTX
  if (ext === 'pptx' || entries.some((e) => /^ppt\/slides\/slide\d+\.xml$/.test(e.name))) {
    const slides = entries
      .filter((e) => /^ppt\/slides\/slide\d+\.xml$/.test(e.name))
      .sort((a, b) => {
        const na = parseInt(a.name.match(/(\d+)/)?.[1] ?? '0', 10);
        const nb = parseInt(b.name.match(/(\d+)/)?.[1] ?? '0', 10);
        return na - nb;
      });
    const out: string[] = [];
    for (let i = 0; i < slides.length; i++) {
      const txt = extractPptxSlideText(decodeUtf8(readZipEntryBytes(bytes, slides[i])));
      if (txt) out.push(`[Slide ${i + 1}]\n${txt}`);
    }
    return {
      fileType: 'pptx',
      text: out.join('\n\n').trim(),
      note: slides.length > 0 ? `${slides.length} slides` : undefined,
    };
  }

  // XLSX
  if (ext === 'xlsx' || entries.some((e) => /^xl\/worksheets\/sheet\d+\.xml$/.test(e.name))) {
    return { fileType: 'xlsx', text: extractXlsxText(bytes, entries) };
  }

  // OpenDocument (ODT / ODS / ODP)
  if (ext === 'odt' || ext === 'ods' || ext === 'odp' || names.has('content.xml')) {
    const contentEntry = entries.find((e) => e.name === 'content.xml');
    if (contentEntry) {
      const xml = decodeUtf8(readZipEntryBytes(bytes, contentEntry));
      const text = stripMarkupToText(
        xml
          .replace(/<\/text:(?:p|h)>/g, '\n')
          .replace(/<text:tab\s*\/>/g, '\t')
          .replace(/<text:line-break\s*\/>/g, '\n')
          .replace(/<\/table:table-row>/g, '\n')
          .replace(/<\/table:table-cell>/g, ' | '),
      );
      return { fileType: ext || 'odt', text };
    }
  }

  // EPUB
  if (ext === 'epub' || entries.some((e) => e.name === 'META-INF/container.xml')) {
    const htmlEntries = entries
      .filter((e) => /\.(xhtml|html|htm)$/i.test(e.name) && !e.name.startsWith('META-INF/'))
      .sort((a, b) => a.name.localeCompare(b.name));
    const chapters: string[] = [];
    let totalLen = 0;
    for (const entry of htmlEntries) {
      if (totalLen > MAX_EXTRACTED_CHARS) break;
      try {
        const txt = stripMarkupToText(decodeUtf8(readZipEntryBytes(bytes, entry)));
        if (txt) {
          chapters.push(txt);
          totalLen += txt.length;
        }
      } catch {
        // skip unreadable chapter
      }
    }
    return {
      fileType: 'epub',
      text: chapters.join('\n\n').trim(),
      note: htmlEntries.length > 0 ? `${htmlEntries.length} sections` : undefined,
    };
  }

  // Generic ZIP archive: list entries and preview small UTF-8 text entries
  const lines: string[] = [`Archive contents (${entries.length} items):`];
  for (const entry of entries.slice(0, 100)) {
    const sizeStr = entry.uncompressedSize ? ` (${formatFileSize(entry.uncompressedSize)})` : '';
    lines.push(`- ${entry.name}${sizeStr}`);
  }
  if (entries.length > 100) {
    lines.push(`…and ${entries.length - 100} more entries`);
  }
  return {
    fileType: 'zip',
    text: lines.join('\n'),
    note: `${entries.length} entries`,
  };
}

// ============================================================================
// RTF Text Extractor
// ============================================================================

function extractRtfText(rtf: string): string {
  const skipGroups = new Set([
    'fonttbl', 'colortbl', 'stylesheet', 'info', 'pict', 'object',
    'header', 'footer', 'headerl', 'headerr', 'headerf',
    'footerl', 'footerr', 'footerf', 'footnote', 'fldinst',
  ]);
  const stack: { uc: number; skip: boolean }[] = [{ uc: 1, skip: false }];
  let out = '';
  let i = 0;

  while (i < rtf.length) {
    const ch = rtf[i];
    const top = stack[stack.length - 1];
    if (ch === '{') {
      stack.push({ uc: top.uc, skip: top.skip });
      i++;
    } else if (ch === '}') {
      if (stack.length > 1) stack.pop();
      i++;
    } else if (ch === '\\') {
      i++;
      if (i >= rtf.length) break;
      const next = rtf[i];
      if (next === '\\' || next === '{' || next === '}') {
        if (!top.skip) out += next;
        i++;
      } else if (next === "'") {
        const hex = rtf.slice(i + 1, i + 3);
        const code = parseInt(hex, 16);
        if (!top.skip && Number.isFinite(code)) {
          out += WIN_ANSI_HIGH[code] ?? String.fromCharCode(code);
        }
        i += 3;
      } else if (next === '*') {
        top.skip = true;
        i++;
      } else if (next === '\r' || next === '\n') {
        if (!top.skip) out += '\n';
        i++;
      } else if (/[a-zA-Z]/.test(next)) {
        const match = rtf.slice(i).match(/^([a-zA-Z]+)(-?\d+)? ?/);
        if (match) {
          const word = match[1];
          const param = match[2] ? parseInt(match[2], 10) : undefined;
          i += match[0].length;

          if (skipGroups.has(word)) {
            top.skip = true;
          } else if (!top.skip) {
            if (word === 'par' || word === 'line') out += '\n';
            else if (word === 'tab') out += '\t';
            else if (word === 'emdash') out += '—';
            else if (word === 'endash') out += '–';
            else if (word === 'lquote') out += '‘';
            else if (word === 'rquote') out += '’';
            else if (word === 'ldblquote') out += '“';
            else if (word === 'rdblquote') out += '”';
            else if (word === 'bullet') out += '•';
            else if (word === 'uc' && param !== undefined) top.uc = param;
            else if (word === 'u' && param !== undefined) {
              const cp = param < 0 ? param + 65536 : param;
              out += String.fromCharCode(cp);
              // Skip uc replacement characters
              for (let s = 0; s < top.uc && i < rtf.length && rtf[i] !== '{' && rtf[i] !== '}'; s++) {
                i++;
              }
            }
          }
        } else {
          i++;
        }
      } else {
        i++;
      }
    } else if (ch === '\r' || ch === '\n') {
      i++;
    } else {
      if (!top.skip) out += ch;
      i++;
    }
  }
  return out.replace(/\n{3,}/g, '\n\n').trim();
}

// ============================================================================
// Main Dispatcher
// ============================================================================

const TEXT_EXTENSIONS = new Set([
  'txt', 'text', 'log', 'md', 'markdown', 'rst', 'adoc', 'org',
  'csv', 'tsv', 'json', 'jsonl', 'geojson', 'yaml', 'yml', 'toml',
  'ini', 'cfg', 'conf', 'env', 'properties', 'sql', 'graphql', 'gql',
  'js', 'jsx', 'mjs', 'cjs', 'ts', 'tsx', 'py', 'pyi', 'java', 'kt',
  'kts', 'swift', 'c', 'cc', 'cpp', 'cxx', 'h', 'hpp', 'cs', 'go',
  'rs', 'rb', 'php', 'sh', 'bash', 'zsh', 'fish', 'ps1', 'bat', 'cmd',
  'r', 'lua', 'dart', 'scala', 'pl', 'pm', 'css', 'scss', 'sass', 'less',
  'vue', 'svelte', 'astro', 'tex', 'bib', 'srt', 'vtt', 'ics', 'vcf', 'eml',
  'xml', 'plist', 'rss', 'atom', 'gpx', 'kml', 'svg', 'prisma', 'proto',
  'gradle', 'dockerfile', 'makefile', 'gitignore', 'gitattributes',
]);

const HTML_EXTENSIONS = new Set(['html', 'htm', 'xhtml']);

export function getExtension(filename: string): string {
  const base = filename.split('/').pop() ?? filename;
  const dot = base.lastIndexOf('.');
  if (dot <= 0 || dot === base.length - 1) return '';
  return base.slice(dot + 1).toLowerCase();
}

function isPdfMagic(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 5 &&
    bytes[0] === 0x25 && // %
    bytes[1] === 0x50 && // P
    bytes[2] === 0x44 && // D
    bytes[3] === 0x46 && // F
    bytes[4] === 0x2d    // -
  );
}

function isZipMagic(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    ((bytes[2] === 0x03 && bytes[3] === 0x04) || (bytes[2] === 0x05 && bytes[3] === 0x06))
  );
}

function isRtfMagic(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 5 &&
    bytes[0] === 0x7b && // {
    bytes[1] === 0x5c && // \
    bytes[2] === 0x72 && // r
    bytes[3] === 0x74 && // t
    bytes[4] === 0x66    // f
  );
}

export function extractFileContent(
  bytes: Uint8Array,
  filename: string,
  mimeType?: string,
): FileParseResult {
  const ext = getExtension(filename);
  const mime = (mimeType ?? '').toLowerCase();

  try {
    // 1. PDF (by magic bytes, extension, or MIME)
    if (isPdfMagic(bytes) || ext === 'pdf' || mime === 'application/pdf') {
      const pdf = extractPdfText(bytes);
      if (!pdf.hasText) {
        return {
          fileType: 'pdf',
          extractedText: '',
          extractedChars: 0,
          extractState: 'empty',
          extractNote:
            pdf.pageCount > 0
              ? `${pdf.pageCount} page(s) — no selectable text (may be scanned images)`
              : 'No selectable text found in PDF',
        };
      }
      const { text, totalChars } = cleanExtractedText(pdf.text);
      return {
        fileType: 'pdf',
        extractedText: text,
        extractedChars: totalChars,
        extractState: 'done',
        extractNote: pdf.pageCount > 0 ? `${pdf.pageCount} page(s)` : undefined,
      };
    }

    // 2. ZIP-based formats (DOCX, PPTX, XLSX, ODT, ODS, ODP, EPUB, ZIP)
    if (isZipMagic(bytes)) {
      const zipRes = extractZipBasedFile(bytes, ext);
      if (!zipRes.text) {
        return {
          fileType: zipRes.fileType,
          extractedText: '',
          extractedChars: 0,
          extractState: 'empty',
          extractNote: zipRes.note ?? 'No text content found in document',
        };
      }
      const { text, totalChars } = cleanExtractedText(zipRes.text);
      return {
        fileType: zipRes.fileType,
        extractedText: text,
        extractedChars: totalChars,
        extractState: 'done',
        extractNote: zipRes.note,
      };
    }

    // 3. RTF
    if (isRtfMagic(bytes) || ext === 'rtf' || mime === 'application/rtf' || mime === 'text/rtf') {
      const rawRtf = decodeTextWithBom(bytes);
      const { text, totalChars } = cleanExtractedText(extractRtfText(rawRtf));
      return {
        fileType: 'rtf',
        extractedText: text,
        extractedChars: totalChars,
        extractState: text ? 'done' : 'empty',
      };
    }

    // 4. HTML / XHTML
    if (HTML_EXTENSIONS.has(ext) || mime === 'text/html' || mime === 'application/xhtml+xml') {
      const rawHtml = decodeTextWithBom(bytes);
      const { text, totalChars } = cleanExtractedText(stripMarkupToText(rawHtml));
      return {
        fileType: ext || 'html',
        extractedText: text,
        extractedChars: totalChars,
        extractState: text ? 'done' : 'empty',
      };
    }

    // 5. Known text/code/data formats or text/* MIME or valid UTF-8/UTF-16 bytes
    const isKnownText =
      TEXT_EXTENSIONS.has(ext) ||
      mime.startsWith('text/') ||
      mime === 'application/json' ||
      mime === 'application/ld+json' ||
      mime === 'application/xml' ||
      mime === 'application/javascript' ||
      mime === 'application/x-javascript' ||
      mime === 'application/typescript' ||
      mime === 'application/x-yaml' ||
      mime === 'application/sql' ||
      mime === 'application/csv';

    if (isKnownText || looksLikeTextBytes(bytes)) {
      const rawText = decodeTextWithBom(bytes);
      const { text, totalChars } = cleanExtractedText(rawText);
      if (!text) {
        return {
          fileType: ext || 'txt',
          extractedText: '',
          extractedChars: 0,
          extractState: 'empty',
          extractNote: 'File is empty',
        };
      }
      return {
        fileType: ext || 'txt',
        extractedText: text,
        extractedChars: totalChars,
        extractState: 'done',
      };
    }

    // 6. Binary / unsupported format
    return {
      fileType: ext || 'binary',
      extractedText: '',
      extractedChars: 0,
      extractState: 'unsupported',
      extractNote: `Binary file (${ext ? `.${ext}` : mime || 'unknown format'}) — no plain text`,
    };
  } catch (e) {
    return {
      fileType: ext || 'file',
      extractedText: '',
      extractedChars: 0,
      extractState: 'error',
      extractNote: e instanceof Error ? e.message : 'Could not parse file',
    };
  }
}
