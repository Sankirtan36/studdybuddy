import { describe, it, expect } from 'vitest';
import { deflateRawSync } from 'node:zlib';
import { PDFDocument } from 'pdf-lib';
import { convertOfficeBufferToPdf } from '../../src/server/pdf/officePreview';

function buildMinimalZip(files: Array<{ name: string; content: string }>): Buffer {
  const localParts: Buffer[] = [];
  const cdParts: Buffer[] = [];
  let offset = 0;

  for (const file of files) {
    const nameBuf = Buffer.from(file.name, 'utf8');
    const rawBuf = Buffer.from(file.content, 'utf8');
    const compBuf = deflateRawSync(rawBuf);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(8, 8); // deflate
    localHeader.writeUInt32LE(compBuf.length, 18);
    localHeader.writeUInt32LE(rawBuf.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);

    localParts.push(localHeader, nameBuf, compBuf);

    const cdHeader = Buffer.alloc(46);
    cdHeader.writeUInt32LE(0x02014b50, 0);
    cdHeader.writeUInt16LE(20, 4);
    cdHeader.writeUInt16LE(20, 6);
    cdHeader.writeUInt16LE(8, 10);
    cdHeader.writeUInt32LE(compBuf.length, 20);
    cdHeader.writeUInt32LE(rawBuf.length, 24);
    cdHeader.writeUInt16LE(nameBuf.length, 28);
    cdHeader.writeUInt32LE(offset, 42);

    cdParts.push(cdHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compBuf.length;
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

describe('Office Document Preview Converter (PPTX / DOCX)', () => {
  it('converts a multi-slide PPTX buffer into a multi-page PDF', async () => {
    const pptxBuf = buildMinimalZip([
      {
        name: 'ppt/slides/slide1.xml',
        content: '<p:sld><a:p><a:r><a:t>Operating Systems Lecture 1</a:t></a:r></a:p><a:p><a:r><a:t>Process Scheduling &amp; Threads</a:t></a:r></a:p></p:sld>',
      },
      {
        name: 'ppt/slides/slide2.xml',
        content: '<p:sld><a:p><a:r><a:t>Deadlocks</a:t></a:r></a:p><a:p><a:r><a:t>Mutual Exclusion and Prevention</a:t></a:r></a:p></p:sld>',
      },
    ]);

    const pdfBytes = await convertOfficeBufferToPdf(pptxBuf, 'pptx', 'OS Slides');
    const doc = await PDFDocument.load(pdfBytes);
    expect(doc.getPageCount()).toBe(2);
  });

  it('converts a DOCX buffer into a valid PDF', async () => {
    const docxBuf = buildMinimalZip([
      {
        name: 'word/document.xml',
        content: '<w:document><w:body><w:p><w:r><w:t>DBMS Normalization Notes</w:t></w:r></w:p></w:body></w:document>',
      },
    ]);

    const pdfBytes = await convertOfficeBufferToPdf(docxBuf, 'docx', 'DBMS Notes');
    const doc = await PDFDocument.load(pdfBytes);
    expect(doc.getPageCount()).toBeGreaterThanOrEqual(1);
  });
});
