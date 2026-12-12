import { exportDocumentToPdfWithMeta, type ExportOptions } from '../export/exportCore';
import type { EditorDocument } from '../model/types';

export interface ExportWorkerRequest {
  doc: EditorDocument;
  sourceEntries: Array<{ id: string; bytes: ArrayBuffer }>;
  imageEntries: Array<{ id: string; bytes: ArrayBuffer }>;
  fontEntries: Array<{ name: string; bytes: ArrayBuffer }>;
  options: ExportOptions;
}

export type ExportWorkerResponse =
  | { ok: true; bytes: Uint8Array; warnings: string[] }
  | { ok: false; error: string };

self.addEventListener('message', async (event: MessageEvent<ExportWorkerRequest>) => {
  const { doc, sourceEntries, imageEntries, fontEntries, options } = event.data;
  try {
    const bufferMap = new Map<string, ArrayBuffer>();
    for (const entry of sourceEntries) {
      bufferMap.set(entry.id, entry.bytes);
    }
    const imageBuffers: Record<string, ArrayBuffer> = {};
    for (const entry of imageEntries) {
      imageBuffers[entry.id] = entry.bytes;
    }
    const fontBuffers: Record<string, ArrayBuffer> = {};
    for (const entry of fontEntries) {
      fontBuffers[entry.name] = entry.bytes;
    }

    const result = await exportDocumentToPdfWithMeta(doc, bufferMap, {
      ...options,
      imageBuffers,
      fontBuffers,
    });
    const response: ExportWorkerResponse = {
      ok: true,
      bytes: result.bytes,
      warnings: result.warnings,
    };
    self.postMessage(response, { transfer: [result.bytes.buffer] });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'PDF export failed.';
    const response: ExportWorkerResponse = { ok: false, error: message };
    self.postMessage(response);
  }
});
