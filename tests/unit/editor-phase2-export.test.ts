import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import { createDocumentFromSource } from '../../src/scripts/editor/model/documentModel';
import { DEFAULT_TEXT_STYLE } from '../../src/scripts/editor/model/sections';
import { CommandStack, RotatePagesCommand } from '../../src/scripts/editor/commands/commandStack';
import {
  InsertHeaderFooterImageCommand,
  InsertSectionBreakCommand,
  SetHeaderFooterContentCommand,
  SetHeaderFooterOptionsCommand,
  SetNumberingConfigCommand,
} from '../../src/scripts/editor/commands/sectionCommands';
import {
  exportDocumentToPdfWithMeta,
  visualToPdfCoords,
} from '../../src/scripts/editor/export/exportCore';
import type { HFContent } from '../../src/scripts/editor/model/types';

// 1x1 valid PNG pixel
const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

function toArrayBuffer(u8: Uint8Array): ArrayBuffer {
  const ab = new ArrayBuffer(u8.byteLength);
  new Uint8Array(ab).set(u8);
  return ab;
}

async function buildLabManualFixture(
  pages: Array<{ width: number; height: number; label: string }>
): Promise<ArrayBuffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const p of pages) {
    const page = doc.addPage([p.width, p.height]);
    page.drawText(p.label, { x: 60, y: p.height / 2, size: 14, font });
  }
  const bytes = await doc.save();
  return toArrayBuffer(bytes);
}

async function extractTextPerPage(pdfBytes: Uint8Array): Promise<string[]> {
  const stdFontDir = pathToFileURL(
    path.resolve(process.cwd(), 'node_modules/pdfjs-dist/standard_fonts')
  ).href.replace(/\/?$/, '/');
  const loadingTask = pdfjsLib.getDocument({
    data: pdfBytes.slice(0),
    standardFontDataUrl: stdFontDir,
  });
  const pdf = await loadingTask.promise;
  const pagesText: string[] = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    const pg = await pdf.getPage(i);
    const tc = await pg.getTextContent();
    const joined = tc.items
      .map((item) => ('str' in item ? item.str : ''))
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
    pagesText.push(joined);
  }
  await loadingTask.destroy();
  return pagesText;
}

describe('Phase 2 Export Pipeline (Headers, Footers, Numbering, Fonts, Images, Rotation)', () => {
  it('exports the 3-section lab manual and verifies stamped headers, first-page variant, and Roman/Arabic numbers', async () => {
    const specs = [
      { width: 595.28, height: 841.89, label: 'Cover Page' },
      { width: 595.28, height: 841.89, label: 'Certificate' },
      { width: 595.28, height: 841.89, label: 'Acknowledgement' },
      { width: 595.28, height: 841.89, label: 'Index 1' },
      { width: 595.28, height: 841.89, label: 'Index 2' },
      { width: 595.28, height: 841.89, label: 'Index 3' },
      { width: 595.28, height: 841.89, label: 'Experiment 1' },
      { width: 841.89, height: 595.28, label: 'Experiment 2 Landscape' },
      { width: 595.28, height: 841.89, label: 'Experiment 3' },
    ];
    const srcBuf = await buildLabManualFixture(specs);
    const docModel = createDocumentFromSource(
      { id: 'src-lab', name: 'lab-manual.pdf', sizeBytes: srcBuf.byteLength, pageCount: specs.length },
      specs.map((s) => ({ width: s.width, height: s.height, rotation: 0 as const }))
    );

    const stack = new CommandStack(docModel);
    const pages = stack.getDocument().pages;

    // 3 sections: Front (p0..2), Index (p3..5), Experiments (p6..8)
    stack.execute(new InsertSectionBreakCommand(pages[3].id, 'sec-index'));
    stack.execute(new InsertSectionBreakCommand(pages[6].id, 'sec-exp'));

    // Header typed once on Section 1; Sec 2 & 3 linkToPrevious=true
    const headerContent: HFContent = {
      left: [
        {
          type: 'text',
          runs: [
            {
              ...DEFAULT_TEXT_STYLE,
              fontFamily: 'Inter',
              text: 'Computer Engineering | Operating Systems Lab Manual',
            },
          ],
        },
      ],
      center: [],
      right: [],
    };
    stack.execute(
      new SetHeaderFooterContentCommand('sec-default', 'header', 'default', headerContent)
    );
    stack.execute(
      new SetHeaderFooterOptionsCommand('sec-default', 'header', { differentFirstPage: true })
    );
    stack.execute(
      new SetHeaderFooterContentCommand('sec-default', 'header', 'first', {
        left: [
          {
            type: 'text',
            runs: [{ ...DEFAULT_TEXT_STYLE, text: 'Cover Only Header' }],
          },
        ],
        center: [],
        right: [],
      })
    );

    // Section 2 unlinks so its first page doesn't inherit Cover's differentFirstPage=true;
    // Section 3 remains linked to Section 2.
    stack.execute(
      new SetHeaderFooterOptionsCommand('sec-index', 'header', {
        linkToPrevious: false,
        differentFirstPage: false,
      })
    );

    // Numbering: Sec 1 off, Sec 2 lowerRoman, Sec 3 decimal
    stack.execute(
      new SetNumberingConfigCommand('sec-index', {
        enabled: true,
        position: 'footer',
        align: 'center',
        format: 'lowerRoman',
        startAt: 1,
        continueFromPrevious: false,
        hideOnFirstPage: false,
        textTemplate: '{page}',
      })
    );
    stack.execute(
      new SetNumberingConfigCommand('sec-exp', {
        enabled: true,
        position: 'footer',
        align: 'right',
        format: 'decimal',
        startAt: 1,
        continueFromPrevious: false,
        hideOnFirstPage: false,
        textTemplate: 'Page {page}',
      })
    );

    // Embed PNG logo in header right zone
    const pngBytes = Buffer.from(TINY_PNG_BASE64, 'base64');
    const imgAb = toArrayBuffer(pngBytes);
    stack.execute(
      new InsertHeaderFooterImageCommand(
        'sec-default',
        'header',
        'default',
        'right',
        {
          id: 'logo-1',
          name: 'logo.png',
          mimeType: 'image/png',
          width: 1,
          height: 1,
          sizeBytes: pngBytes.byteLength,
        },
        20,
        20
      )
    );

    // Rotate Experiment 3 by 90 degrees
    stack.execute(new RotatePagesCommand([pages[8].id], 90));

    // Load bundled Inter + Tinos font buffers from disk
    const interPath = path.resolve(process.cwd(), 'public/fonts/editor/Inter-Regular.ttf');
    const interBytes = fs.readFileSync(interPath);
    const tinosPath = path.resolve(process.cwd(), 'public/fonts/editor/Tinos-Regular.ttf');
    const tinosBytes = fs.readFileSync(tinosPath);

    const { bytes, warnings } = await exportDocumentToPdfWithMeta(
      stack.getDocument(),
      new Map([['src-lab', srcBuf]]),
      {
        fontBuffers: {
          'Inter-Regular.ttf': toArrayBuffer(interBytes),
          'Tinos-Regular.ttf': toArrayBuffer(tinosBytes),
        },
        imageBuffers: { 'logo-1': imgAb },
      }
    );

    expect(warnings).toEqual([]);

    const texts = await extractTextPerPage(bytes);
    expect(texts).toHaveLength(9);

    // Page 1 (Cover): first-page header only, no page number
    expect(texts[0]).toContain('Cover Only Header');
    expect(texts[0]).not.toContain('Operating Systems Lab Manual');

    // Page 2-3 (Cert, Ack): repeating header, no page number
    expect(texts[1]).toContain('Operating Systems Lab Manual');
    expect(texts[1]).not.toContain('Cover Only Header');
    expect(texts[2]).toContain('Operating Systems Lab Manual');

    // Page 4-6 (Index): repeating header + i, ii, iii
    expect(texts[3]).toContain('Operating Systems Lab Manual');
    expect(texts[3]).toContain('i');
    expect(texts[4]).toContain('ii');
    expect(texts[5]).toContain('iii');

    // Page 7-9 (Experiments, including Landscape and 90-deg rotated): Page 1, Page 2, Page 3
    expect(texts[6]).toContain('Page 1');
    expect(texts[7]).toContain('Page 2');
    expect(texts[8]).toContain('Page 3');
  });

  it('warns instead of silently substituting when a requested font buffer is missing', async () => {
    const srcBuf = await buildLabManualFixture([
      { width: 595.28, height: 841.89, label: 'Single Page' },
    ]);
    const docModel = createDocumentFromSource(
      { id: 'src-1', name: 'single.pdf', sizeBytes: srcBuf.byteLength, pageCount: 1 },
      [{ width: 595.28, height: 841.89, rotation: 0 }]
    );
    const stack = new CommandStack(docModel);
    stack.execute(
      new SetHeaderFooterContentCommand('sec-default', 'header', 'default', {
        left: [
          {
            type: 'text',
            runs: [{ ...DEFAULT_TEXT_STYLE, fontFamily: 'Inter', text: 'Fallback Test' }],
          },
        ],
        center: [],
        right: [],
      })
    );

    const { warnings } = await exportDocumentToPdfWithMeta(
      stack.getDocument(),
      new Map([['src-1', srcBuf]]),
      { fontBuffers: {} }
    );
    expect(warnings.length).toBeGreaterThan(0);
    expect(warnings[0]).toContain('Inter');
  });

  it('maps rotated visual coordinates consistently across 0, 90, 180, and 270 degrees', () => {
    expect(visualToPdfCoords(54, 24, 595, 842, 0)).toEqual({ x: 54, y: 818, angle: 0 });
    expect(visualToPdfCoords(54, 24, 595, 842, 90)).toEqual({ x: 24, y: 54, angle: 90 });
    expect(visualToPdfCoords(54, 24, 595, 842, 180)).toEqual({ x: 541, y: 24, angle: 180 });
    expect(visualToPdfCoords(54, 24, 595, 842, 270)).toEqual({ x: 571, y: 788, angle: 270 });
  });

  it('places default header at 36 pt from top edge within 1 pt (WYSIWYG)', async () => {
    const srcBuf = await buildLabManualFixture([
      { width: 595.28, height: 841.89, label: 'Body' },
    ]);
    const docModel = createDocumentFromSource(
      { id: 'src-wysiwyg', name: 'wysiwyg.pdf', sizeBytes: srcBuf.byteLength, pageCount: 1 },
      [{ width: 595.28, height: 841.89, rotation: 0 }]
    );
    const stack = new CommandStack(docModel);
    stack.execute(
      new SetHeaderFooterContentCommand('sec-default', 'header', 'default', {
        left: [
          {
            type: 'text',
            runs: [{ ...DEFAULT_TEXT_STYLE, fontFamily: 'Helvetica', fontSize: 10, text: 'Header36pt' }],
          },
        ],
        center: [],
        right: [],
      })
    );

    const { bytes } = await exportDocumentToPdfWithMeta(
      stack.getDocument(),
      new Map([['src-wysiwyg', srcBuf]])
    );
    const stdFontDir = pathToFileURL(
      path.resolve(process.cwd(), 'node_modules/pdfjs-dist/standard_fonts')
    ).href.replace(/\/?$/, '/');
    const task = pdfjsLib.getDocument({ data: bytes.slice(0), standardFontDataUrl: stdFontDir });
    const pdf = await task.promise;
    const pg = await pdf.getPage(1);
    const tc = await pg.getTextContent();
    const hdrItem = tc.items.find((it) => 'str' in it && it.str.includes('Header36pt'));
    expect(hdrItem).toBeDefined();
    if (hdrItem && 'transform' in hdrItem) {
      // Baseline is at distanceFromEdge (36) + fontSize (10) = 46 pt from top -> 841.89 - 46 = 795.89
      const distFromTop = 841.89 - hdrItem.transform[5] - 10;
      expect(Math.abs(distFromTop - 36)).toBeLessThanOrEqual(1);
    }
    await task.destroy();
  });
});
