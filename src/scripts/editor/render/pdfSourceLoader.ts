import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { PageRotation, SourceFileMeta } from '../model/types';
import { normalizeRotation } from '../model/documentModel';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export const MAX_EDITOR_FILE_SIZE_BYTES = 50 * 1024 * 1024; // 50 MB client-side limit

export type PdfLoadErrorKind =
  | 'invalid-type'
  | 'file-too-large'
  | 'password-required'
  | 'incorrect-password'
  | 'corrupted';

export class PdfLoadError extends Error {
  readonly kind: PdfLoadErrorKind;
  constructor(kind: PdfLoadErrorKind, message: string) {
    super(message);
    this.kind = kind;
  }
}

export interface LoadedPdfSource {
  meta: SourceFileMeta;
  bytes: ArrayBuffer;
  proxy: PDFDocumentProxy;
  pageDimensions: Array<{ width: number; height: number; rotation: PageRotation }>;
}

export function hasPdfMagicHeader(bytes: ArrayBuffer): boolean {
  if (bytes.byteLength < 5) return false;
  const header = new Uint8Array(bytes, 0, Math.min(1024, bytes.byteLength));
  // %PDF- can appear within first 1024 bytes per PDF spec
  for (let i = 0; i <= header.length - 5; i++) {
    if (
      header[i] === 0x25 && // %
      header[i + 1] === 0x50 && // P
      header[i + 2] === 0x44 && // D
      header[i + 3] === 0x46 && // F
      header[i + 4] === 0x2d // -
    ) {
      return true;
    }
  }
  return false;
}

export async function validatePdfFile(file: File): Promise<ArrayBuffer> {
  const isPdfType =
    file.type === 'application/pdf' ||
    file.name.toLowerCase().endsWith('.pdf');
  if (!isPdfType) {
    throw new PdfLoadError(
      'invalid-type',
      `"${file.name}" is not a PDF file. Please select a valid .pdf document.`
    );
  }

  if (file.size <= 0) {
    throw new PdfLoadError('corrupted', `"${file.name}" is empty (0 bytes).`);
  }

  if (file.size > MAX_EDITOR_FILE_SIZE_BYTES) {
    const mb = (file.size / (1024 * 1024)).toFixed(1);
    throw new PdfLoadError(
      'file-too-large',
      `"${file.name}" is ${mb} MB, which exceeds the 50 MB browser editor limit.`
    );
  }

  const buffer = await file.arrayBuffer();
  if (!hasPdfMagicHeader(buffer)) {
    throw new PdfLoadError(
      'corrupted',
      `"${file.name}" does not have a valid %PDF- header and may be corrupted.`
    );
  }

  return buffer;
}

export async function loadPdfSourceFromBuffer(
  fileId: string,
  fileName: string,
  bytes: ArrayBuffer,
  options?: {
    password?: string;
    onProgress?: (loaded: number, total: number) => void;
  }
): Promise<LoadedPdfSource> {
  if (!hasPdfMagicHeader(bytes)) {
    throw new PdfLoadError(
      'corrupted',
      `"${fileName}" does not have a valid %PDF- header and may be corrupted.`
    );
  }

  // Pass a copy to pdf.js so pdf.js worker transfer/detachment never detaches our stored ArrayBuffer
  const workerCopy = bytes.slice(0);
  const loadingTask = pdfjsLib.getDocument({
    data: new Uint8Array(workerCopy),
    password: options?.password,
  });

  loadingTask.onProgress = (progress: { loaded: number; total: number }) => {
    if (options?.onProgress && progress.total > 0) {
      options.onProgress(progress.loaded, progress.total);
    }
  };

  let proxy: PDFDocumentProxy;
  try {
    proxy = await loadingTask.promise;
  } catch (err: unknown) {
    const errObj = err as { name?: string; code?: number; message?: string };
    if (errObj?.name === 'PasswordException') {
      if (errObj.code === pdfjsLib.PasswordResponses.INCORRECT_PASSWORD) {
        throw new PdfLoadError('incorrect-password', 'Incorrect password. Please try again.');
      }
      throw new PdfLoadError(
        'password-required',
        `"${fileName}" is password-protected. Enter the password to unlock it.`
      );
    }
    throw new PdfLoadError(
      'corrupted',
      errObj?.message || `Failed to parse "${fileName}". The PDF may be corrupted.`
    );
  }

  const numPages = proxy.numPages;
  if (numPages <= 0) {
    throw new PdfLoadError('corrupted', `"${fileName}" contains 0 pages.`);
  }

  const pageDimensions: Array<{ width: number; height: number; rotation: PageRotation }> = [];
  for (let p = 1; p <= numPages; p++) {
    const page = await proxy.getPage(p);
    // Use unrotated base dimensions + explicit page.rotate metadata
    const vp = page.getViewport({ scale: 1, rotation: 0 });
    pageDimensions.push({
      width: vp.width,
      height: vp.height,
      rotation: normalizeRotation(page.rotate),
    });
    page.cleanup();
  }

  return {
    meta: {
      id: fileId,
      name: fileName,
      sizeBytes: bytes.byteLength,
      pageCount: numPages,
    },
    bytes,
    proxy,
    pageDimensions,
  };
}
