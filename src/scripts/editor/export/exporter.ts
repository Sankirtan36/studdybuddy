import {
  exportDocumentToPdfWithMeta,
  type ExportOptions,
  type ExportResult,
} from './exportCore';
import type { EditorDocument, HFContent } from '../model/types';
import type { ExportWorkerRequest, ExportWorkerResponse } from '../workers/exportWorker';

const FONT_FILE_MAP: Record<string, string[]> = {
  Inter: ['Inter-Regular.ttf'],
  'Noto Serif': ['NotoSerif-Regular.ttf'],
  'Liberation Serif': ['NotoSerif-Regular.ttf'],
  'JetBrains Mono': ['JetBrainsMono-Regular.ttf', 'JetBrainsMono-Bold.ttf'],
};

const fontBufferCache = new Map<string, ArrayBuffer>();

function collectUsedFontFamilies(doc: EditorDocument): Set<string> {
  const used = new Set<string>();
  const scanContent = (c?: HFContent) => {
    if (!c) return;
    for (const zone of [c.left, c.center, c.right]) {
      for (const b of zone) {
        if (b.type === 'text') {
          for (const r of b.runs) used.add(r.fontFamily);
        } else if (b.type === 'field' && b.style?.fontFamily) {
          used.add(b.style.fontFamily);
        }
      }
    }
  };
  for (const sec of doc.sections) {
    for (const hf of [sec.header, sec.footer]) {
      scanContent(hf.content.default);
      scanContent(hf.content.first);
      scanContent(hf.content.odd);
      scanContent(hf.content.even);
    }
  }
  return used;
}

async function loadNeededFontBuffers(doc: EditorDocument): Promise<Record<string, ArrayBuffer>> {
  const used = collectUsedFontFamilies(doc);
  const out: Record<string, ArrayBuffer> = {};
  for (const family of used) {
    const files = FONT_FILE_MAP[family];
    if (!files) continue;
    for (const fileName of files) {
      let buf = fontBufferCache.get(fileName);
      if (!buf && typeof fetch === 'function') {
        try {
          const res = await fetch(`/fonts/editor/${fileName}`);
          if (res.ok) {
            buf = await res.arrayBuffer();
            fontBufferCache.set(fileName, buf);
          }
        } catch {
          // Handled gracefully by exportCore fallback + warning
        }
      }
      if (buf) {
        out[fileName] = buf;
      }
    }
  }
  return out;
}

export async function runPdfExport(
  doc: EditorDocument,
  sourceBuffers: Map<string, ArrayBuffer>,
  options: ExportOptions = {},
  imageBuffers: Map<string, ArrayBuffer> = new Map()
): Promise<ExportResult> {
  const fontBuffers = await loadNeededFontBuffers(doc);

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
