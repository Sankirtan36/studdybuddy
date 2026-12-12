import { inflateRawSync } from 'node:zlib';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import { PDFDocument, StandardFonts, rgb, type PDFFont } from 'pdf-lib';

const execFileAsync = promisify(execFile);
const inFlightConversions = new Map<string, Promise<boolean>>();

/**
 * Convert an Office file (.pptx, .ppt, .docx, .doc) on disk to a pixel-accurate PDF
 * using Microsoft PowerPoint / Word (Windows) or LibreOffice (soffice) if available.
 * Deduplicates concurrent conversions for the same output path and writes atomically.
 */
export async function convertOfficeFileWithNativeEngine(
  inputPath: string,
  outputPdfPath: string,
  extension: string
): Promise<boolean> {
  const absOutput = path.resolve(outputPdfPath);
  if (fs.existsSync(absOutput) && fs.statSync(absOutput).size > 0) {
    return true;
  }

  const existing = inFlightConversions.get(absOutput);
  if (existing) {
    return existing;
  }

  const task = runNativeConversion(inputPath, absOutput, extension).finally(() => {
    inFlightConversions.delete(absOutput);
  });
  inFlightConversions.set(absOutput, task);
  return task;
}

async function runNativeConversion(
  inputPath: string,
  absOutput: string,
  extension: string
): Promise<boolean> {
  const ext = extension.toLowerCase();
  const absInput = path.resolve(inputPath);
  const outDir = path.dirname(absOutput);
  if (!fs.existsSync(outDir)) {
    fs.mkdirSync(outDir, { recursive: true });
  }
  const tmpOut = path.join(outDir, `${path.basename(absOutput, '.pdf')}.${Date.now()}.tmp.pdf`);

  // 1. Try LibreOffice (soffice) if installed
  try {
    await execFileAsync(
      'soffice',
      ['--headless', '--norestore', '--convert-to', 'pdf', '--outdir', outDir, absInput],
      { timeout: 30000 }
    );
    const expectedOut = path.join(outDir, `${path.basename(absInput, path.extname(absInput))}.pdf`);
    if (fs.existsSync(expectedOut) && fs.statSync(expectedOut).size > 0) {
      if (expectedOut !== absOutput) {
        fs.renameSync(expectedOut, absOutput);
      }
      return true;
    }
  } catch {
    // LibreOffice not available, try Windows Office COM
  }

  // 2. On Windows, use installed Microsoft PowerPoint / Word COM automation
  if (process.platform === 'win32') {
    const escapedIn = absInput.replace(/'/g, "''");
    const escapedOut = tmpOut.replace(/'/g, "''");
    let psScript = '';

    if (ext === 'pptx' || ext === 'ppt') {
      psScript = `
$ErrorActionPreference = 'Stop'
$ppt = $null
$pres = $null
try {
  $ppt = New-Object -ComObject PowerPoint.Application
  $pres = $ppt.Presentations.Open('${escapedIn}', $true, $false, $false)
  $pres.SaveAs('${escapedOut}', 32)
} finally {
  if ($pres -ne $null) { try { $pres.Close() } catch {} }
  if ($ppt -ne $null) { try { $ppt.Quit() } catch {} }
}`;
    } else if (ext === 'docx' || ext === 'doc') {
      psScript = `
$ErrorActionPreference = 'Stop'
$word = $null
$doc = $null
try {
  $word = New-Object -ComObject Word.Application
  $word.Visible = $false
  $word.DisplayAlerts = 0
  $doc = $word.Documents.Open('${escapedIn}', $false, $true)
  $doc.ExportAsFixedFormat('${escapedOut}', 17)
} finally {
  if ($doc -ne $null) { try { $doc.Close($false) } catch {} }
  if ($word -ne $null) { try { $word.Quit($false) } catch {} }
}`;
    }

    if (psScript) {
      try {
        await execFileAsync(
          'powershell.exe',
          ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', psScript],
          { timeout: 45000 }
        );
        if (fs.existsSync(tmpOut) && fs.statSync(tmpOut).size > 0) {
          fs.renameSync(tmpOut, absOutput);
          return true;
        }
      } catch (err: any) {
        console.warn('[OfficePreview] Windows Office COM conversion failed:', err?.message);
        try {
          if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut);
        } catch {}
      }
    }
  }

  return false;
}

interface ZipEntry {
  name: string;
  data: Buffer;
}

/**
 * Minimal, dependency-free ZIP reader for OOXML (.pptx, .docx) buffers.
 * Reads via Central Directory (PK\x01\x02) so data-descriptor entries work reliably.
 */
function extractZipEntries(zipBuffer: Buffer, filterFn?: (name: string) => boolean): ZipEntry[] {
  const entries: ZipEntry[] = [];
  // Find End of Central Directory (PK\x05\x06) from the end
  let eocdOffset = -1;
  const minOffset = Math.max(0, zipBuffer.length - 65557);
  for (let i = zipBuffer.length - 22; i >= minOffset; i--) {
    if (
      zipBuffer[i] === 0x50 &&
      zipBuffer[i + 1] === 0x4b &&
      zipBuffer[i + 2] === 0x05 &&
      zipBuffer[i + 3] === 0x06
    ) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) return entries;

  const totalEntries = zipBuffer.readUInt16LE(eocdOffset + 10);
  let cdOffset = zipBuffer.readUInt32LE(eocdOffset + 16);

  for (let i = 0; i < totalEntries && cdOffset + 46 <= zipBuffer.length; i++) {
    if (
      zipBuffer[cdOffset] !== 0x50 ||
      zipBuffer[cdOffset + 1] !== 0x4b ||
      zipBuffer[cdOffset + 2] !== 0x01 ||
      zipBuffer[cdOffset + 3] !== 0x02
    ) {
      break;
    }

    const compressionMethod = zipBuffer.readUInt16LE(cdOffset + 10);
    const compressedSize = zipBuffer.readUInt32LE(cdOffset + 20);
    const nameLen = zipBuffer.readUInt16LE(cdOffset + 28);
    const extraLen = zipBuffer.readUInt16LE(cdOffset + 30);
    const commentLen = zipBuffer.readUInt16LE(cdOffset + 32);
    const localHeaderOffset = zipBuffer.readUInt32LE(cdOffset + 42);

    const name = zipBuffer.subarray(cdOffset + 46, cdOffset + 46 + nameLen).toString('utf8');
    cdOffset += 46 + nameLen + extraLen + commentLen;

    if (filterFn && !filterFn(name)) continue;
    if (localHeaderOffset + 30 > zipBuffer.length) continue;

    const localNameLen = zipBuffer.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = zipBuffer.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > zipBuffer.length) continue;

    const compressed = zipBuffer.subarray(dataStart, dataEnd);
    try {
      const data =
        compressionMethod === 0
          ? Buffer.from(compressed)
          : compressionMethod === 8
          ? inflateRawSync(compressed)
          : null;
      if (data) entries.push({ name, data });
    } catch {
      // Skip corrupt entry
    }
  }

  return entries;
}

function decodeXmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)));
}

/**
 * Sanitize text for WinAnsi encoding used by pdf-lib standard fonts.
 */
function toWinAnsiSafe(text: string): string {
  return text
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u2022/g, '*')
    .replace(/\u2026/g, '...')
    .replace(/\t/g, '  ')
    .replace(/[^\x20-\x7E\xA0-\xFF]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractXmlParagraphs(xml: string, paragraphTag: string, textTag: string): string[] {
  const paragraphs: string[] = [];
  const pRegex = new RegExp(`<${paragraphTag}\\b[^>]*>([\\s\\S]*?)</${paragraphTag}>`, 'g');
  const tRegex = new RegExp(`<${textTag}\\b[^>]*>([\\s\\S]*?)</${textTag}>`, 'g');

  let pMatch: RegExpExecArray | null;
  while ((pMatch = pRegex.exec(xml)) !== null) {
    const pBody = pMatch[1];
    const parts: string[] = [];
    let tMatch: RegExpExecArray | null;
    tRegex.lastIndex = 0;
    while ((tMatch = tRegex.exec(pBody)) !== null) {
      parts.push(decodeXmlEntities(tMatch[1]));
    }
    const line = toWinAnsiSafe(parts.join(''));
    if (line) paragraphs.push(line);
  }
  return paragraphs;
}

function wrapText(text: string, font: PDFFont, fontSize: number, maxWidth: number): string[] {
  const words = text.split(' ').filter(Boolean);
  if (words.length === 0) return [];
  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (font.widthOfTextAtSize(candidate, fontSize) <= maxWidth) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      // If a single word is wider than maxWidth, hard-break it
      if (font.widthOfTextAtSize(word, fontSize) > maxWidth) {
        let chunk = '';
        for (const ch of word) {
          if (font.widthOfTextAtSize(chunk + ch, fontSize) <= maxWidth) {
            chunk += ch;
          } else {
            if (chunk) lines.push(chunk);
            chunk = ch;
          }
        }
        current = chunk;
      } else {
        current = word;
      }
    }
  }
  if (current) lines.push(current);
  return lines;
}

function extractLegacyBinaryText(buffer: Buffer): string[] {
  const raw = buffer.toString('latin1');
  const matches = raw.match(/[\x20-\x7E]{5,}/g) || [];
  const lines: string[] = [];
  for (const m of matches) {
    const cleaned = toWinAnsiSafe(m);
    if (cleaned.length >= 5 && /[a-zA-Z]{2,}/.test(cleaned)) {
      lines.push(cleaned);
    }
    if (lines.length >= 250) break;
  }
  return lines;
}

/**
 * Convert PPTX, DOCX, PPT, or DOC buffer into a readable PDF preview buffer
 * so StuddyBuddy's integrated PdfReader and all its tools work on any uploaded document.
 */
export async function convertOfficeBufferToPdf(
  buffer: Buffer,
  extension: string,
  title: string
): Promise<Uint8Array> {
  const ext = extension.toLowerCase();
  const safeTitle = toWinAnsiSafe(title) || 'Document Preview';

  const pdfDoc = await PDFDocument.create();
  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const fontRegular = await pdfDoc.embedFont(StandardFonts.Helvetica);

  if (ext === 'pptx') {
    const slideEntries = extractZipEntries(buffer, (name) => /^ppt\/slides\/slide\d+\.xml$/i.test(name));
    slideEntries.sort((a, b) => {
      const numA = parseInt(a.name.match(/slide(\d+)\.xml/i)?.[1] || '0', 10);
      const numB = parseInt(b.name.match(/slide(\d+)\.xml/i)?.[1] || '0', 10);
      return numA - numB;
    });

    if (slideEntries.length === 0) {
      const page = pdfDoc.addPage([841.89, 595.28]);
      page.drawText(safeTitle, { x: 48, y: 530, size: 18, font: fontBold, color: rgb(0.15, 0.17, 0.25) });
      page.drawText('No readable text slides found in this presentation.', {
        x: 48,
        y: 495,
        size: 12,
        font: fontRegular,
        color: rgb(0.4, 0.42, 0.48),
      });
      return pdfDoc.save();
    }

    const pageWidth = 841.89;
    const pageHeight = 595.28;
    const marginX = 52;
    const maxWidth = pageWidth - marginX * 2;

    slideEntries.forEach((entry, idx) => {
      const xml = entry.data.toString('utf8');
      const paragraphs = extractXmlParagraphs(xml, 'a:p', 'a:t');
      const page = pdfDoc.addPage([pageWidth, pageHeight]);

      // Subtle top accent bar
      page.drawRectangle({
        x: 0,
        y: pageHeight - 6,
        width: pageWidth,
        height: 6,
        color: rgb(0.31, 0.27, 0.9),
      });

      // Slide header
      page.drawText(`Slide ${idx + 1} of ${slideEntries.length}`, {
        x: marginX,
        y: pageHeight - 36,
        size: 10,
        font: fontBold,
        color: rgb(0.31, 0.27, 0.9),
      });

      let y = pageHeight - 70;
      if (paragraphs.length === 0) {
        page.drawText('(Visual / image-only slide)', {
          x: marginX,
          y,
          size: 12,
          font: fontRegular,
          color: rgb(0.45, 0.47, 0.52),
        });
        return;
      }

      paragraphs.forEach((para, pIdx) => {
        if (y < 48) return;
        const isHeading = pIdx === 0;
        const fontSize = isHeading ? 18 : 12.5;
        const font = isHeading ? fontBold : fontRegular;
        const lineHeight = isHeading ? 24 : 18;
        const textToWrap = isHeading ? para : `- ${para}`;
        const lines = wrapText(textToWrap, font, fontSize, maxWidth);

        for (const line of lines) {
          if (y < 48) break;
          page.drawText(line, {
            x: marginX,
            y,
            size: fontSize,
            font,
            color: isHeading ? rgb(0.12, 0.14, 0.2) : rgb(0.22, 0.24, 0.3),
          });
          y -= lineHeight;
        }
        y -= isHeading ? 10 : 6;
      });
    });

    return pdfDoc.save();
  }

  // DOCX or legacy DOC / PPT
  let paragraphs: string[] = [];
  if (ext === 'docx') {
    const docEntries = extractZipEntries(buffer, (name) => name === 'word/document.xml');
    if (docEntries.length > 0) {
      paragraphs = extractXmlParagraphs(docEntries[0].data.toString('utf8'), 'w:p', 'w:t');
    }
  } else {
    paragraphs = extractLegacyBinaryText(buffer);
  }

  const pageWidth = 595.28;
  const pageHeight = 841.89;
  const marginX = 48;
  const maxWidth = pageWidth - marginX * 2;

  let page = pdfDoc.addPage([pageWidth, pageHeight]);
  let y = pageHeight - 54;

  // Title header on first page
  for (const tLine of wrapText(safeTitle, fontBold, 16, maxWidth)) {
    page.drawText(tLine, { x: marginX, y, size: 16, font: fontBold, color: rgb(0.12, 0.14, 0.2) });
    y -= 22;
  }
  page.drawText(`${ext.toUpperCase()} Document Preview`, {
    x: marginX,
    y,
    size: 10,
    font: fontRegular,
    color: rgb(0.31, 0.27, 0.9),
  });
  y -= 24;

  if (paragraphs.length === 0) {
    page.drawText('No readable text content found in this document.', {
      x: marginX,
      y,
      size: 11,
      font: fontRegular,
      color: rgb(0.45, 0.47, 0.52),
    });
    return pdfDoc.save();
  }

  for (const para of paragraphs) {
    const lines = wrapText(para, fontRegular, 11, maxWidth);
    for (const line of lines) {
      if (y < 52) {
        page = pdfDoc.addPage([pageWidth, pageHeight]);
        y = pageHeight - 52;
      }
      page.drawText(line, {
        x: marginX,
        y,
        size: 11,
        font: fontRegular,
        color: rgb(0.2, 0.22, 0.28),
      });
      y -= 16;
    }
    y -= 6;
  }

  return pdfDoc.save();
}
