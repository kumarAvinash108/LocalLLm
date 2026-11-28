/// <reference types="node" />
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import {
  extractFileContent,
  inflateRaw,
  inflateZlib,
} from '../src/services/fileParser';
import {
  selectFileExcerpts,
  formatFileForPrompt,
} from '../src/services/filePrompt';

function buildZip(files: { name: string; data: Buffer; deflate?: boolean }[]): Uint8Array {
  const localParts: Buffer[] = [];
  const cdParts: Buffer[] = [];
  let offset = 0;

  for (const f of files) {
    const nameBuf = Buffer.from(f.name, 'utf8');
    const method = f.deflate ? 8 : 0;
    const comp = f.deflate ? zlib.deflateRawSync(f.data) : f.data;

    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(0, 14);
    local.writeUInt32LE(comp.length, 18);
    local.writeUInt32LE(f.data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    nameBuf.copy(local, 30);

    localParts.push(local, comp);

    const cd = Buffer.alloc(46 + nameBuf.length);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt16LE(0, 12);
    cd.writeUInt16LE(0, 14);
    cd.writeUInt32LE(0, 16);
    cd.writeUInt32LE(comp.length, 20);
    cd.writeUInt32LE(f.data.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt16LE(0, 30);
    cd.writeUInt16LE(0, 32);
    cd.writeUInt16LE(0, 34);
    cd.writeUInt16LE(0, 36);
    cd.writeUInt32LE(0, 38);
    cd.writeUInt32LE(offset, 42);
    nameBuf.copy(cd, 46);

    cdParts.push(cd);
    offset += local.length + comp.length;
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return new Uint8Array(Buffer.concat([...localParts, cdBuf, eocd]));
}

function buildSamplePdf(): Uint8Array {
  const cmap = `/CIDInit /ProcSet findresource begin
12 dict begin
begincmap
/CMapName /Test def
1 begincodespacerange
<00> <FF>
endcodespacerange
2 beginbfchar
<01> <0048>
<02> <0069>
endbfchar
endcmap`;
  const cmapComp = zlib.deflateSync(Buffer.from(cmap, 'latin1'));

  const page1Content = 'BT /F1 12 Tf 72 720 Td (Hello) Tj [( ) -200 (World!)] TJ 0 -20 Td (Line two) Tj ET';
  const page1Comp = zlib.deflateSync(Buffer.from(page1Content, 'latin1'));

  const page2Content = 'BT /F2 12 Tf 72 720 Td <0102> Tj ( there) Tj ET';
  const page2Comp = zlib.deflateSync(Buffer.from(page2Content, 'latin1'));

  const chunks: Buffer[] = [];
  const addStr = (s: string) => chunks.push(Buffer.from(s, 'latin1'));

  addStr('%PDF-1.4\n');
  addStr('1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n');
  addStr('2 0 obj << /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >> endobj\n');
  addStr('3 0 obj << /Type /Page /Parent 2 0 R /Contents 5 0 R >> endobj\n');
  addStr('4 0 obj << /Type /Page /Parent 2 0 R /Resources << /Font << /F2 7 0 R >> >> /Contents 6 0 R >> endobj\n');
  addStr(`5 0 obj << /Length ${page1Comp.length} /Filter /FlateDecode >>\nstream\n`);
  chunks.push(page1Comp);
  addStr('\nendstream\nendobj\n');
  addStr(`6 0 obj << /Length ${page2Comp.length} /Filter /FlateDecode >>\nstream\n`);
  chunks.push(page2Comp);
  addStr('\nendstream\nendobj\n');
  addStr('7 0 obj << /Type /Font /Subtype /Type0 /ToUnicode 8 0 R >> endobj\n');
  addStr(`8 0 obj << /Length ${cmapComp.length} /Filter /FlateDecode >>\nstream\n`);
  chunks.push(cmapComp);
  addStr('\nendstream\nendobj\n');
  addStr('trailer << /Root 1 0 R >>\n%%EOF');

  return new Uint8Array(Buffer.concat(chunks));
}

// 1. Test inflateRaw & inflateZlib
const sampleText = 'Repeated text for Huffman and LZ77 back-references! '.repeat(25);
const rawDeflated = new Uint8Array(zlib.deflateRawSync(Buffer.from(sampleText, 'utf8')));
const zlibDeflated = new Uint8Array(zlib.deflateSync(Buffer.from(sampleText, 'utf8')));
assert.equal(Buffer.from(inflateRaw(rawDeflated)).toString('utf8'), sampleText);
assert.equal(Buffer.from(inflateZlib(zlibDeflated)).toString('utf8'), sampleText);

// 2. Test multi-page FlateDecode PDF + ToUnicode CMap
const pdfBytes = buildSamplePdf();
const pdfRes = extractFileContent(pdfBytes, 'quarterly-report.pdf', 'application/pdf');
assert.equal(pdfRes.fileType, 'pdf');
assert.equal(pdfRes.extractState, 'done');
assert.match(pdfRes.extractedText, /\[Page 1\]/);
assert.match(pdfRes.extractedText, /Hello\s+World!/);
assert.match(pdfRes.extractedText, /Line two/);
assert.match(pdfRes.extractedText, /\[Page 2\]/);
assert.match(pdfRes.extractedText, /Hi there/);

// 3. Test scanned/empty PDF
const emptyPdf = new Uint8Array(
  Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n3 0 obj << /Type /Page /Parent 2 0 R >> endobj\ntrailer << /Root 1 0 R >>', 'latin1'),
);
const emptyPdfRes = extractFileContent(emptyPdf, 'scan.pdf', 'application/pdf');
assert.equal(emptyPdfRes.extractState, 'empty');

// 4. Test TXT & UTF-16LE BOM
const txtRes = extractFileContent(new Uint8Array(Buffer.from('Hello\nOffline AI!', 'utf8')), 'notes.txt', 'text/plain');
assert.equal(txtRes.extractState, 'done');
assert.equal(txtRes.extractedText, 'Hello\nOffline AI!');

const utf16Bytes = new Uint8Array(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('UTF16 OK', 'utf16le')]));
const utf16Res = extractFileContent(utf16Bytes, 'readme.log');
assert.equal(utf16Res.extractState, 'done');
assert.equal(utf16Res.extractedText, 'UTF16 OK');

// 5. Test HTML stripping
const htmlRes = extractFileContent(
  new Uint8Array(Buffer.from('<html><head><style>body{color:red}</style></head><body><h1>Title</h1><script>alert(1)</script><p>Hello &amp; welcome!</p></body></html>', 'utf8')),
  'page.html',
  'text/html',
);
assert.equal(htmlRes.extractState, 'done');
assert.ok(!htmlRes.extractedText.includes('alert(1)'));
assert.ok(htmlRes.extractedText.includes('Title'));
assert.ok(htmlRes.extractedText.includes('Hello & welcome!'));

// 6. Test RTF
const rtfRes = extractFileContent(
  new Uint8Array(Buffer.from('{\\rtf1\\ansi{\\fonttbl{\\f0 Arial;}}\\pard Hello\\par World!}', 'utf8')),
  'memo.rtf',
);
assert.equal(rtfRes.extractState, 'done');
assert.ok(rtfRes.extractedText.includes('Hello'));
assert.ok(rtfRes.extractedText.includes('World!'));

// 7. Test DOCX (ZIP + deflate)
const docxZip = buildZip([
  {
    name: 'word/document.xml',
    deflate: true,
    data: Buffer.from(
      '<w:document><w:body><w:p><w:r><w:t>Project Spec</w:t></w:r></w:p><w:p><w:r><w:t>Deadline: Friday &amp; Monday</w:t></w:r></w:p></w:body></w:document>',
      'utf8',
    ),
  },
]);
const docxRes = extractFileContent(docxZip, 'spec.docx');
assert.equal(docxRes.fileType, 'docx');
assert.equal(docxRes.extractState, 'done');
assert.match(docxRes.extractedText, /Project Spec/);
assert.match(docxRes.extractedText, /Deadline: Friday & Monday/);

// 8. Test XLSX (sharedStrings + sheet1)
const xlsxZip = buildZip([
  {
    name: 'xl/sharedStrings.xml',
    deflate: true,
    data: Buffer.from('<sst><si><t>Product</t></si><si><t>Revenue</t></si><si><t>Widget</t></si></sst>', 'utf8'),
  },
  {
    name: 'xl/worksheets/sheet1.xml',
    deflate: true,
    data: Buffer.from(
      '<worksheet><sheetData><row><c t="s"><v>0</v></c><c t="s"><v>1</v></c></row><row><c t="s"><v>2</v></c><c><v>4200</v></c></row></sheetData></worksheet>',
      'utf8',
    ),
  },
]);
const xlsxRes = extractFileContent(xlsxZip, 'sales.xlsx');
assert.equal(xlsxRes.fileType, 'xlsx');
assert.equal(xlsxRes.extractState, 'done');
assert.match(xlsxRes.extractedText, /Product \| Revenue/);
assert.match(xlsxRes.extractedText, /Widget \| 4200/);

// 9. Test unknown extension that is readable UTF-8 (all other file types!)
const customRes = extractFileContent(
  new Uint8Array(Buffer.from('server=localhost\nport=8080\n', 'utf8')),
  'config.customext',
);
assert.equal(customRes.extractState, 'done');
assert.match(customRes.extractedText, /port=8080/);

// 10. Test binary file rejection
const binaryBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x01, 0xff, 0x02]);
const binRes = extractFileContent(binaryBytes, 'archive.bin', 'application/octet-stream');
assert.equal(binRes.extractState, 'unsupported');

// 11. Test excerpt retrieval on large document
const longSections = Array.from({ length: 20 }, (_, i) =>
  `Section ${i + 1}: ` +
  (i === 14
    ? 'The refund policy guarantees a full refund within 30 days of purchase if the receipt is provided.'
    : 'General background information about company operations and standard procedures across departments.'),
).join('\n\n');

const excerpt = selectFileExcerpts(longSections, 'What is the refund policy?', 900);
assert.equal(excerpt.excerpted, true);
assert.match(excerpt.content, /30 days of purchase/);

const formatted = formatFileForPrompt(
  {
    id: '1',
    name: 'handbook.pdf',
    uri: 'file:///handbook.pdf',
    size: 4096,
    fileType: 'pdf',
    extractedText: longSections,
    extractedChars: longSections.length,
    extractState: 'done',
    extractNote: '20 page(s)',
  },
  'What is the refund policy?',
  1200,
);
assert.match(formatted, /handbook\.pdf/);
assert.match(formatted, /30 days of purchase/);

console.log('ALL_FILE_PARSER_AND_PROMPT_TESTS_PASSED');
