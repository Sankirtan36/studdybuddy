import {
  exportDocumentToPdfWithMeta,
  type ExportOptions,
  type ExportResult,
} from './exportCore';
import type { EditorDocument, HFContent, RichParagraph } from '../model/types';
import type { ExportWorkerRequest, ExportWorkerResponse } from '../workers/exportWorker';
import { loadFontBytes } from '../fonts/fontManager';
import { detectScriptFallbackFont } from '../fonts/wordFontMap';
import { getCachedFontBlob, putCachedFontBlob } from '../storage/autosave';

interface FontSpec {
  family: string;
  bold: boolean;
  italic: boolean;
}

function collectUsedFontSpecs(doc: EditorDocument): FontSpec[] {
  const specs = new Map<string, FontSpec>();
  const add = (family: string, bold = false, italic = false) => {
    const k = `${family}:${bold ? '1' : '0'}:${italic ? '1' : '0'}`;
    if (!specs.has(k)) specs.set(k, { family, bold, italic });
  };
  const scanTextFallback = (text: string, bold: boolean, italic: boolean) => {
    for (const ch of Array.from(text)) {
      const fb = detectScriptFallbackFont(ch);
      if (fb) add(fb, bold, italic);
    }
  };
  const scanParagraphs = (paras: RichParagraph[]) => {
    for (const p of paras) {
      for (const r of p.runs) {
        add(r.fontFamily, r.bold, r.italic);
        scanTextFallback(r.text, r.bold, r.italic);
      }
    }
  };
  const scanHFContent = (c?: HFContent) => {
    if (!c) return;
    for (const zone of [c.left, c.center, c.right]) {
      for (const b of zone) {
        if (b.type === 'text') {
          for (const r of b.runs) {
            add(r.fontFamily, r.bold, r.italic);
            scanTextFallback(r.text, r.bold, r.italic);
          }
        } else if (b.type === 'field' && b.style?.fontFamily) {
          add(b.style.fontFamily, Boolean(b.style.bold), Boolean(b.style.italic));
        }
      }
    }
  };

  for (const sec of doc.sections) {
    for (const hf of [sec.header, sec.footer]) {
      scanHFContent(hf.content.default);
      scanHFContent(hf.content.first);
      scanHFContent(hf.content.odd);
      scanHFContent(hf.content.even);
    }
  }

  for (const obj of doc.objects) {
    if (obj.type === 'textbox') {
      scanParagraphs(obj.paragraphs);
    } else if (obj.type === 'table') {
      for (const row of obj.rows) {
        for (const cell of row.cells) {
          scanParagraphs(cell.paragraphs);
        }
      }
    }
  }

  return Array.from(specs.values());
}

async function loadNeededFontBuffers(
  doc: EditorDocument,
  uploadedFontBuffers: Map<string, ArrayBuffer>
): Promise<Record<string, ArrayBuffer>> {
  const specs = collectUsedFontSpecs(doc);
  const out: Record<string, ArrayBuffer> = {};

  for (const [id, buf] of uploadedFontBuffers.entries()) {
    const meta = doc.uploadedFonts?.[id];
    if (meta) {
      out[`uploaded:${meta.family}`] = buf;
    }
  }

  for (const spec of specs) {
    if (
      spec.family === 'Helvetica' ||
      spec.family === 'Times-Roman' ||
      spec.family === 'Courier' ||
      out[`uploaded:${spec.family}`]
    ) {
      continue;
    }
    const loaded = await loadFontBytes(
      spec.family,
      spec.bold,
      spec.italic,
      getCachedFontBlob,
      putCachedFontBlob
    );
    if (loaded) {
      out[loaded.key] = loaded.bytes;
    }
  }

  return out;
}

export async function runPdfExport(
  doc: EditorDocument,
  sourceBuffers: Map<string, ArrayBuffer>,
  options: ExportOptions = {},
  imageBuffers: Map<string, ArrayBuffer> = new Map(),
  uploadedFontBuffers: Map<string, ArrayBuffer> = new Map()
): Promise<ExportResult> {
  const fontBuffers = await loadNeededFontBuffers(doc, uploadedFontBuffers);

  if (typeof Worker !== 'undefined') {
    try {
      return await new Promise<ExportResult>((resolve, reject) => {
        const worker = new Worker(new URL('../workers/exportWorker.ts', import.meta.url), {
          type: 'module',
        });

        const sourceEntries: Array<{ id: string; bytes: ArrayBuffer }> = [];
        for (const sf of doc.sourceFiles) {
          const buf = sourceBuffers.get(sf.id);
          if (buf) {
            sourceEntries.push({ id: sf.id, bytes: buf.slice(0) });
          }
        }

        const imageEntries: Array<{ id: string; bytes: ArrayBuffer }> = [];
        for (const [id, buf] of imageBuffers.entries()) {
          imageEntries.push({ id, bytes: buf.slice(0) });
        }

        const fontEntries: Array<{ name: string; bytes: ArrayBuffer }> = [];
        for (const [name, buf] of Object.entries(fontBuffers)) {
          fontEntries.push({ name, bytes: buf.slice(0) });
        }

        worker.onmessage = (event: MessageEvent<ExportWorkerResponse>) => {
          worker.terminate();
          if (event.data.ok) {
            resolve({ bytes: event.data.bytes, warnings: event.data.warnings });
          } else {
            reject(new Error(event.data.error));
          }
        };

        worker.onerror = (err) => {
          worker.terminate();
          reject(new Error(err.message || 'Export worker failed.'));
        };

        const payload: ExportWorkerRequest = {
          doc,
          sourceEntries,
          imageEntries,
          fontEntries,
          options,
        };
        const transferables = [
          ...sourceEntries.map((e) => e.bytes),
          ...imageEntries.map((e) => e.bytes),
          ...fontEntries.map((e) => e.bytes),
        ];
        worker.postMessage(payload, transferables);
      });
    } catch {
      // Fallback to main-thread export if Worker instantiation fails
    }
  }

  const imageMapObj: Record<string, ArrayBuffer> = {};
  for (const [id, buf] of imageBuffers.entries()) {
    imageMapObj[id] = buf;
  }
  return exportDocumentToPdfWithMeta(doc, sourceBuffers, {
    ...options,
    fontBuffers,
    imageBuffers: imageMapObj,
  });
}

export function downloadPdfBytes(bytes: Uint8Array, filename: string): void {
  const safeName = filename.toLowerCase().endsWith('.pdf') ? filename : `${filename}.pdf`;
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = safeName;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
