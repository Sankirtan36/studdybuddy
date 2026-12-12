import type { APIRoute } from 'astro';
import { getResourceById } from '../../../../server/repositories/resourceRepository';
import { getLocalUploadsDir } from '../../../../server/storage/storage';
import { convertOfficeBufferToPdf, convertOfficeFileWithNativeEngine } from '../../../../server/pdf/officePreview';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import fs from 'node:fs';
import path from 'node:path';

function serveBufferWithRange(
  buffer: Buffer | Uint8Array,
  mimeType: string,
  filename: string,
  rangeHeader: string | null
): Response {
  const total = buffer.byteLength;
  const safeFilename = filename.replace(/["\r\n\\]/g, '');

  const baseHeaders: Record<string, string> = {
    'Content-Type': mimeType,
    'Content-Disposition': `inline; filename="${safeFilename}"`,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
  };

  if (rangeHeader && rangeHeader.startsWith('bytes=')) {
    const match = rangeHeader.replace('bytes=', '').split('-');
    const start = parseInt(match[0], 10);
    const end = match[1] ? parseInt(match[1], 10) : total - 1;

    if (!isNaN(start) && start >= 0 && start < total && end >= start && end < total) {
      const chunk = buffer.subarray(start, end + 1);
      return new Response(new Uint8Array(chunk), {
        status: 206,
        headers: {
          ...baseHeaders,
          'Content-Range': `bytes ${start}-${end}/${total}`,
          'Content-Length': chunk.byteLength.toString(),
        },
      });
    }
  }

  return new Response(new Uint8Array(buffer), {
    status: 200,
    headers: {
      ...baseHeaders,
      'Content-Length': total.toString(),
    },
  });
}

export const GET: APIRoute = async ({ params, request }) => {
  const { id } = params;
  if (!id) {
    return new Response('Missing resource ID', { status: 400 });
  }

  const resource = await getResourceById(id);
  if (!resource || (resource.status !== 'approved' && (resource.status as string) !== 'published')) {
    return new Response('Resource not found', { status: 404 });
  }

  const rangeHeader = request.headers.get('range');
  const filename = resource.originalFilename || `${resource.title}.${resource.fileExtension || 'pdf'}`;
  const mimeType =
    resource.mimeType && resource.mimeType !== 'application/octet-stream'
      ? resource.mimeType
      : resource.fileExtension === 'pdf'
      ? 'application/pdf'
      : 'application/octet-stream';

  try {
    const uploadsDir = getLocalUploadsDir();
    const localFilePath = path.join(uploadsDir, resource.storageKey);
    if (fs.existsSync(localFilePath)) {
      const ext = (resource.fileExtension || 'pdf').toLowerCase();
      if (['pptx', 'ppt', 'docx', 'doc'].includes(ext)) {
        const pdfFilename = filename.replace(/\.[^/.]+$/, '') + '.pdf';
        const previewsDir = path.join(path.dirname(uploadsDir), 'previews');
        const safeId = id.replace(/[^a-zA-Z0-9_-]/g, '');
        const cachedPdfPath = path.join(previewsDir, `${safeId}.pdf`);

        if (fs.existsSync(cachedPdfPath) && fs.statSync(cachedPdfPath).size > 0) {
          const cachedBytes = fs.readFileSync(cachedPdfPath);
          return serveBufferWithRange(cachedBytes, 'application/pdf', pdfFilename, rangeHeader);
        }

        const nativeOk = await convertOfficeFileWithNativeEngine(localFilePath, cachedPdfPath, ext);
        if (nativeOk && fs.existsSync(cachedPdfPath)) {
          const nativeBytes = fs.readFileSync(cachedPdfPath);
          return serveBufferWithRange(nativeBytes, 'application/pdf', pdfFilename, rangeHeader);
        }

        const fileBuffer = fs.readFileSync(localFilePath);
        const pdfBytes = await convertOfficeBufferToPdf(fileBuffer, ext, resource.title);
        return serveBufferWithRange(pdfBytes, 'application/pdf', pdfFilename, rangeHeader);
      }
      const fileBuffer = fs.readFileSync(localFilePath);
      return serveBufferWithRange(fileBuffer, mimeType, filename, rangeHeader);
    }
  } catch (err: any) {
    console.warn('[Preview] Local file read error:', err?.message);
  }

  // Fallback standards-compliant PDF preview for metadata-only records
  if (['pdf', 'pptx', 'ppt', 'docx', 'doc'].includes((resource.fileExtension || 'pdf').toLowerCase())) {
    try {
      const pdfDoc = await PDFDocument.create();
      const page = pdfDoc.addPage([595.28, 841.89]);
      const font = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
      const fontRegular = await pdfDoc.embedFont(StandardFonts.Helvetica);

      page.drawText('StuddyBuddy Document Preview', {
        x: 50,
        y: 780,
        size: 18,
        font,
        color: rgb(0.31, 0.27, 0.9),
      });
      page.drawText(resource.title, {
        x: 50,
        y: 745,
        size: 13,
        font,
        color: rgb(0.2, 0.2, 0.25),
      });
      page.drawText(`Category: ${resource.category}  |  Subject: ${resource.subjectId || 'General'}`, {
        x: 50,
        y: 720,
        size: 10,
        font: fontRegular,
        color: rgb(0.4, 0.4, 0.45),
      });
      page.drawText(`Contributed by: ${resource.contributorName}`, {
        x: 50,
        y: 700,
        size: 10,
        font: fontRegular,
        color: rgb(0.4, 0.4, 0.45),
      });

      const pdfBytes = await pdfDoc.save();
      return serveBufferWithRange(pdfBytes, 'application/pdf', filename, rangeHeader);
    } catch {}
  }

  return new Response('File preview not available', { status: 404 });
};
