import { describe, it, expect } from 'vitest';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { createDocumentFromSource } from '../../src/scripts/editor/model/documentModel';
import {
  AddBlankPageCommand,
  CommandStack,
  DeletePagesCommand,
  MergePdfCommand,
  ReorderPagesCommand,
  RotatePagesCommand,
} from '../../src/scripts/editor/commands/commandStack';
import { exportDocumentToPdf } from '../../src/scripts/editor/export/exportCore';

async function buildFixturePdf(
  pages: Array<{ width: number; height: number; label: string }>
): Promise<ArrayBuffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const p of pages) {
    const page = doc.addPage([p.width, p.height]);
    page.drawText(p.label, { x: 40, y: p.height - 60, size: 16, font });
  }
  const bytes = await doc.save();
  const ab = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(ab).set(bytes);
  return ab;
}

describe('Phase 1 Editor Export Pipeline (pdf-lib)', () => {
  it('exports reordered, rotated, blank-inserted, and mixed-size pages accurately', async () => {
    const mixedBytes = await buildFixturePdf([
      { width: 595.28, height: 841.89, label: 'Portrait A4' },
      { width: 841.89, height: 595.28, label: 'Landscape A4' },
      { width: 612, height: 792, label: 'US Letter' },
    ]);

    const docModel = createDocumentFromSource(
      { id: 'src-mixed', name: 'mixed.pdf', sizeBytes: mixedBytes.byteLength, pageCount: 3 },
      [
        { width: 595.28, height: 841.89, rotation: 0 },
        { width: 841.89, height: 595.28, rotation: 0 },
        { width: 612, height: 792, rotation: 0 },
      ]
    );

    const stack = new CommandStack(docModel);
    // Rotate page 2 by 90°, insert blank page after page 1, move page 3 to first
    stack.execute(new RotatePagesCommand([docModel.pages[1].id], 90));
    stack.execute(new AddBlankPageCommand(docModel.pages[0].id));
    stack.execute(new ReorderPagesCommand([3], 0));

    const buffers = new Map<string, ArrayBuffer>([['src-mixed', mixedBytes]]);
    const exportedBytes = await exportDocumentToPdf(stack.getDocument(), buffers, {
      compress: true,
    });

    const outDoc = await PDFDocument.load(exportedBytes);
    expect(outDoc.getPageCount()).toBe(4);

    // Page 0: moved US Letter (612 x 792)
    expect(Math.round(outDoc.getPage(0).getWidth())).toBe(612);
    expect(Math.round(outDoc.getPage(0).getHeight())).toBe(792);

    // Page 2: inserted blank A4
    expect(Math.round(outDoc.getPage(2).getWidth())).toBe(595);

    // Page 3: rotated Landscape A4 (rotation = 90)
    expect(outDoc.getPage(3).getRotation().angle).toBe(90);
  });

  it('merges two PDFs and supports split/selected-page export', async () => {
    const pdfA = await buildFixturePdf([
      { width: 595.28, height: 841.89, label: 'A1' },
      { width: 595.28, height: 841.89, label: 'A2' },
    ]);
    const pdfB = await buildFixturePdf([
      { width: 612, height: 792, label: 'B1' },
      { width: 612, height: 792, label: 'B2' },
    ]);

    const model = createDocumentFromSource(
      { id: 'src-a', name: 'a.pdf', sizeBytes: pdfA.byteLength, pageCount: 2 },
      [
        { width: 595.28, height: 841.89, rotation: 0 },
        { width: 595.28, height: 841.89, rotation: 0 },
      ]
    );
    const stack = new CommandStack(model);
    stack.execute(
      new MergePdfCommand(
        { id: 'src-b', name: 'b.pdf', sizeBytes: pdfB.byteLength, pageCount: 2 },
        [
          { width: 612, height: 792, rotation: 0 },
          { width: 612, height: 792, rotation: 0 },
        ],
        model.pages[1].id
      )
    );
    // Delete A1, leaving A2, B1, B2
    stack.execute(new DeletePagesCommand([model.pages[0].id]));

    const buffers = new Map<string, ArrayBuffer>([
      ['src-a', pdfA],
      ['src-b', pdfB],
    ]);

    const fullExport = await exportDocumentToPdf(stack.getDocument(), buffers);
    const fullDoc = await PDFDocument.load(fullExport);
    expect(fullDoc.getPageCount()).toBe(3);

    // Split export using custom range "2-3" -> B1, B2
    const splitExport = await exportDocumentToPdf(stack.getDocument(), buffers, {
      pageRange: '2-3',
    });
    const splitDoc = await PDFDocument.load(splitExport);
    expect(splitDoc.getPageCount()).toBe(2);
    expect(Math.round(splitDoc.getPage(0).getWidth())).toBe(612);
  });

  it('handles 100-page PDF export efficiently without freezing', async () => {
    const pagesSpec = Array.from({ length: 100 }, (_, i) => ({
      width: 595.28,
      height: 841.89,
      label: `Page ${i + 1}`,
    }));
    const largeBytes = await buildFixturePdf(pagesSpec);

    const model = createDocumentFromSource(
      { id: 'src-100', name: '100pages.pdf', sizeBytes: largeBytes.byteLength, pageCount: 100 },
      pagesSpec.map(() => ({ width: 595.28, height: 841.89, rotation: 0 as const }))
    );

    const startMs = performance.now();
    const exported = await exportDocumentToPdf(
      model,
      new Map([['src-100', largeBytes]]),
      { compress: true }
    );
    const elapsedMs = performance.now() - startMs;

    const loaded = await PDFDocument.load(exported);
    expect(loaded.getPageCount()).toBe(100);
    expect(elapsedMs).toBeLessThan(10000);
  });
});
