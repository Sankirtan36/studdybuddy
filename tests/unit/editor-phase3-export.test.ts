import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import {
  createEmptyDocument,
  DEFAULT_DOCUMENT_TEXT_STYLE,
} from '../../src/scripts/editor/model/documentModel';
import { createParagraph } from '../../src/scripts/editor/richText/richTextModel';
import { CommandStack } from '../../src/scripts/editor/commands/commandStack';
import {
  CreateTextBoxCommand,
  InsertImageCommand,
  InsertShapeCommand,
  InsertTableCommand,
} from '../../src/scripts/editor/commands/objectCommands';
import { exportDocumentToPdfWithMeta } from '../../src/scripts/editor/export/exportCore';

const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

function toArrayBuffer(u8: Uint8Array): ArrayBuffer {
  const ab = new ArrayBuffer(u8.byteLength);
  new Uint8Array(ab).set(u8);
  return ab;
}

function loadFontBuf(fileName: string): ArrayBuffer {
  const p = path.resolve(process.cwd(), 'public/fonts/editor', fileName);
  return toArrayBuffer(fs.readFileSync(p));
}

async function extractPageTextAndFonts(bytes: Uint8Array): Promise<{ text: string; fontCount: number }> {
  const stdFontDir = pathToFileURL(
    path.resolve(process.cwd(), 'node_modules/pdfjs-dist/standard_fonts')
  ).href.replace(/\/?$/, '/');
  const task = pdfjsLib.getDocument({ data: bytes.slice(0), standardFontDataUrl: stdFontDir });
  const pdf = await task.promise;
  const page = await pdf.getPage(1);
  const tc = await page.getTextContent();
  const opList = await page.getOperatorList();
  void opList;
  const text = tc.items
    .map((it) => ('str' in it ? it.str : ''))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
  const fontCount = Object.keys(tc.styles).length;
  await task.destroy();
  return { text, fontCount };
}

describe('Phase 3 Export Pipeline (Rich Text, Scripts, Images, Shapes, Tables, Performance)', () => {
  it('exports selectable rich text, Hindi/Gujarati/symbol fallback, image, arrow, and 3x3 table with embedded fonts', async () => {
    const doc = createEmptyDocument('Lab Manual Phase 3.pdf');
    const stack = new CommandStack(doc);
    const pageId = doc.pages[0].id;

    stack.execute(
      new CreateTextBoxCommand({
        id: 'tb-main',
        type: 'textbox',
        pageId,
        x: 54,
        y: 60,
        width: 480,
        height: 120,
        rotation: 0,
        autoHeight: true,
        paragraphs: [
          createParagraph('Experiment 1: Ohm Law Ω µ ±', {
            ...DEFAULT_DOCUMENT_TEXT_STYLE,
            fontFamily: 'Calibri',
            bold: true,
            fontSize: 14,
          }),
          createParagraph('Hindi: कंप्यूटर विज्ञान | Gujarati: કમ્પ્યુટર', {
            ...DEFAULT_DOCUMENT_TEXT_STYLE,
            fontFamily: 'Times New Roman',
            fontSize: 12,
          }),
        ],
      })
    );

    const pngBuf = toArrayBuffer(Buffer.from(TINY_PNG_BASE64, 'base64'));
    stack.execute(
      new InsertImageCommand(
        {
          id: 'img-1',
          type: 'image',
          assetId: 'asset-png',
          pageId,
          x: 54,
          y: 200,
          width: 120,
          height: 80,
          rotation: 0,
          aspectLocked: true,
        },
        { id: 'asset-png', name: 'circuit.png', mimeType: 'image/png', width: 1, height: 1, sizeBytes: pngBuf.byteLength }
      )
    );

    stack.execute(
      new InsertShapeCommand({
        id: 'line-1',
        type: 'line',
        pageId,
        x: 200,
        y: 220,
        width: 120,
        height: 8,
        rotation: 0,
        x1: 200,
        y1: 220,
        x2: 320,
        y2: 220,
        strokeColor: '#4F46E5',
        strokeWidth: 2,
        dashStyle: 'solid',
        startArrow: false,
        endArrow: true,
      })
    );

    stack.execute(
      new InsertTableCommand({
        id: 'tbl-1',
        type: 'table',
        pageId,
        x: 54,
        y: 320,
        width: 300,
        height: 78,
        rotation: 0,
        colWidths: [100, 100, 100],
        rowHeights: [26, 26, 26],
        boldHeaderRow: true,
        rows: [
          {
            id: 'r1',
            cells: [
              { id: 'c1', paragraphs: [createParagraph('Trial', DEFAULT_DOCUMENT_TEXT_STYLE)], shading: '#EEF2FF' },
              { id: 'c2', paragraphs: [createParagraph('Voltage', DEFAULT_DOCUMENT_TEXT_STYLE)], shading: '#EEF2FF' },
              { id: 'c3', paragraphs: [createParagraph('Current', DEFAULT_DOCUMENT_TEXT_STYLE)], shading: '#EEF2FF' },
            ],
          },
          {
            id: 'r2',
            cells: [
              { id: 'c4', paragraphs: [createParagraph('1', DEFAULT_DOCUMENT_TEXT_STYLE)] },
              { id: 'c5', paragraphs: [createParagraph('5V', DEFAULT_DOCUMENT_TEXT_STYLE)] },
              { id: 'c6', paragraphs: [createParagraph('0.5A', DEFAULT_DOCUMENT_TEXT_STYLE)] },
            ],
          },
          {
            id: 'r3',
            cells: [
              { id: 'c7', paragraphs: [createParagraph('2', DEFAULT_DOCUMENT_TEXT_STYLE)] },
              { id: 'c8', paragraphs: [createParagraph('10V', DEFAULT_DOCUMENT_TEXT_STYLE)] },
              { id: 'c9', paragraphs: [createParagraph('1.0A', DEFAULT_DOCUMENT_TEXT_STYLE)] },
            ],
          },
        ],
      })
    );

    const fontBuffers: Record<string, ArrayBuffer> = {
      'Carlito-Bold.ttf': loadFontBuf('Carlito-Bold.ttf'),
      'Carlito-Regular.ttf': loadFontBuf('Carlito-Regular.ttf'),
      'Tinos-Regular.ttf': loadFontBuf('Tinos-Regular.ttf'),
      'Tinos-Bold.ttf': loadFontBuf('Tinos-Bold.ttf'),
      'NotoSansDevanagari-Regular.ttf': loadFontBuf('NotoSansDevanagari-Regular.ttf'),
      'NotoSansGujarati-Regular.ttf': loadFontBuf('NotoSansGujarati-Regular.ttf'),
      'NotoSansSymbols2-Regular.ttf': loadFontBuf('NotoSansSymbols2-Regular.ttf'),
    };

    const { bytes, warnings } = await exportDocumentToPdfWithMeta(stack.getDocument(), new Map(), {
      fontBuffers,
      imageBuffers: { 'asset-png': pngBuf },
    });

    expect(bytes.byteLength).toBeGreaterThan(1000);
    // Fallback notices for Devanagari/Gujarati/Symbols are expected and explicit
    expect(warnings.some((w) => w.includes('Noto Sans'))).toBe(true);

    const { text, fontCount } = await extractPageTextAndFonts(bytes);
    expect(text).toContain('Experiment 1: Ohm Law');
    expect(text).toContain('Trial');
    expect(text).toContain('Voltage');
    expect(text).toContain('0.5A');
    expect(fontCount).toBeGreaterThanOrEqual(4);
  });

  it('exports a page with 50 text boxes and 20 images smoothly', async () => {
    const doc = createEmptyDocument('Perf 50tb 20img.pdf');
    const stack = new CommandStack(doc);
    const pageId = doc.pages[0].id;
    const pngBuf = toArrayBuffer(Buffer.from(TINY_PNG_BASE64, 'base64'));

    for (let i = 0; i < 50; i++) {
      stack.execute(
        new CreateTextBoxCommand({
          id: `tb-${i}`,
          type: 'textbox',
          pageId,
          x: 54 + (i % 5) * 90,
          y: 60 + Math.floor(i / 5) * 60,
          width: 85,
          height: 24,
          rotation: 0,
          autoHeight: true,
          paragraphs: [createParagraph(`Box ${i + 1}`, DEFAULT_DOCUMENT_TEXT_STYLE)],
        })
      );
    }

    for (let i = 0; i < 20; i++) {
      stack.execute(
        new InsertImageCommand(
          {
            id: `img-${i}`,
            type: 'image',
            assetId: 'shared-png',
            pageId,
            x: 60 + (i % 4) * 110,
            y: 450 + Math.floor(i / 4) * 50,
            width: 80,
            height: 40,
            rotation: 0,
            aspectLocked: true,
          },
          { id: 'shared-png', name: 'shared.png', mimeType: 'image/png', width: 1, height: 1, sizeBytes: pngBuf.byteLength }
        )
      );
    }

    const t0 = performance.now();
    const { bytes } = await exportDocumentToPdfWithMeta(stack.getDocument(), new Map(), {
      fontBuffers: { 'Tinos-Regular.ttf': loadFontBuf('Tinos-Regular.ttf') },
      imageBuffers: { 'shared-png': pngBuf },
    });
    const elapsedMs = Math.round(performance.now() - t0);
    expect(bytes.byteLength).toBeGreaterThan(500);
    expect(elapsedMs).toBeLessThan(5000);
  });
});
