import {
  PDFDocument,
  StandardFonts,
  degrees,
  rgb,
  type PDFFont,
  type PDFImage,
  type PDFPage,
} from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import type {
  EditorDocument,
  HFBlock,
  HFZoneName,
  Page,
  PageRotation,
  TextRunStyle,
} from '../model/types';
import {
  DEFAULT_TEXT_STYLE,
  reconcileSections,
  getPageSectionMap,
} from '../model/sections';
import { resolveNumbering } from '../model/numbering';
import {
  buildEffectiveZoneContent,
  computeHeaderFooterLayout,
  expandFieldValue,
  type FieldExpansionContext,
} from '../model/headerFooter';
import { getSelfHostedFontFiles, resolveFontFamilyName } from '../fonts/wordFontMap';
import { exportPageObjects } from './exportObjects';

export interface ExportOptions {
  selectedPageIds?: string[];
  pageRange?: string;
  compress?: boolean;
  fontBuffers?: Record<string, ArrayBuffer>;
  imageBuffers?: Record<string, ArrayBuffer>;
}

export interface ExportResult {
  bytes: Uint8Array;
  warnings: string[];
}

export function parsePageRange(rangeStr: string, totalPages: number): number[] {
  const trimmed = rangeStr.trim();
  if (!trimmed) return [];

  const indices: number[] = [];
  const seen = new Set<number>();
  const parts = trimmed.split(',').map((s) => s.trim()).filter(Boolean);

  for (const part of parts) {
    if (part.includes('-')) {
      const [startRaw, endRaw] = part.split('-').map((s) => parseInt(s.trim(), 10));
      if (isNaN(startRaw) || isNaN(endRaw)) {
        throw new Error(`Invalid page range "${part}". Use numbers like "1-3, 5".`);
      }
      const start = Math.max(1, Math.min(startRaw, totalPages));
      const end = Math.max(1, Math.min(endRaw, totalPages));
      const step = start <= end ? 1 : -1;
      for (let p = start; step > 0 ? p <= end : p >= end; p += step) {
        if (!seen.has(p - 1)) {
          seen.add(p - 1);
          indices.push(p - 1);
        }
      }
    } else {
      const num = parseInt(part, 10);
      if (isNaN(num) || num < 1 || num > totalPages) {
        throw new Error(`Page "${part}" is out of range (1–${totalPages}).`);
      }
      if (!seen.has(num - 1)) {
        seen.add(num - 1);
        indices.push(num - 1);
      }
    }
  }

  return indices;
}

export function resolveExportPages(doc: EditorDocument, options: ExportOptions): Page[] {
  if (options.pageRange && options.pageRange.trim()) {
    const idxs = parsePageRange(options.pageRange, doc.pages.length);
    if (idxs.length === 0) {
      throw new Error('No pages matched the specified range.');
    }
    return idxs.map((i) => doc.pages[i]);
  }

  if (options.selectedPageIds && options.selectedPageIds.length > 0) {
    const idSet = new Set(options.selectedPageIds);
    const filtered = doc.pages.filter((p) => idSet.has(p.id));
    if (filtered.length === 0) {
      throw new Error('No selected pages found to export.');
    }
    return filtered;
  }

  return doc.pages;
}

/**
 * Builds a subset EditorDocument for split/selected-page exports, preserving
 * applicable section settings and restarting numbering cleanly on the subset.
 */
function buildSubsetDocument(doc: EditorDocument, targetPages: Page[]): EditorDocument {
  if (targetPages.length === doc.pages.length) {
    return reconcileSections(doc);
  }
  const reconciled = reconcileSections(doc);
  const pageSectionMap = getPageSectionMap(reconciled);

  // Assign each kept page to its original section, creating section starts where a new
  // original section begins in the subset.
  const newSections: EditorDocument['sections'] = [];
  let lastOrigSecId: string | null = null;

  for (const page of targetPages) {
    const info = pageSectionMap.get(page.id);
    if (!info) continue;
    if (info.section.id !== lastOrigSecId) {
      lastOrigSecId = info.section.id;
      const cloned = {
        ...info.section,
        startPageId: page.id,
        header: { ...info.section.header },
        footer: { ...info.section.footer },
        numbering: {
          ...info.section.numbering,
          // For the first section of a split export, don't depend on excluded prior sections
          continueFromPrevious:
            newSections.length === 0 ? false : info.section.numbering.continueFromPrevious,
        },
      };
      if (newSections.length === 0) {
        cloned.header.linkToPrevious = false;
        cloned.footer.linkToPrevious = false;
      }
      newSections.push(cloned);
    }
  }

  return reconcileSections({
    ...reconciled,
    pages: targetPages,
    sections: newSections,
  });
}

function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const clean = hex.replace('#', '').trim();
  if (clean.length === 3) {
    const r = parseInt(clean[0] + clean[0], 16) / 255;
    const g = parseInt(clean[1] + clean[1], 16) / 255;
    const b = parseInt(clean[2] + clean[2], 16) / 255;
    if (!isNaN(r) && !isNaN(g) && !isNaN(b)) return { r, g, b };
  } else if (clean.length === 6) {
    const r = parseInt(clean.slice(0, 2), 16) / 255;
    const g = parseInt(clean.slice(2, 4), 16) / 255;
    const b = parseInt(clean.slice(4, 6), 16) / 255;
    if (!isNaN(r) && !isNaN(g) && !isNaN(b)) return { r, g, b };
  }
  return { r: 0.21, g: 0.23, b: 0.27 };
}

/**
 * Maps a visual coordinate (vx from visual left, vyTop from visual top) onto
 * PDF unrotated page coordinates + the CCW text/element rotation angle.
 */
export function visualToPdfCoords(
  vx: number,
  vyTop: number,
  unrotatedW: number,
  unrotatedH: number,
  rotation: PageRotation
): { x: number; y: number; angle: number } {
  switch (rotation) {
    case 90:
      return { x: vyTop, y: vx, angle: 90 };
    case 180:
      return { x: unrotatedW - vx, y: vyTop, angle: 180 };
    case 270:
      return { x: unrotatedW - vyTop, y: unrotatedH - vx, angle: 270 };
    case 0:
    default:
      return { x: vx, y: unrotatedH - vyTop, angle: 0 };
  }
}

interface FontRegistry {
  getFont(family: string, bold: boolean, italic: boolean): Promise<PDFFont>;
  warnings: string[];
}

function createFontRegistry(
  pdfDoc: PDFDocument,
  fontBuffers?: Record<string, ArrayBuffer>
): FontRegistry {
  const cache = new Map<string, PDFFont>();
  const warnings: string[] = [];
  const warnedKeys = new Set<string>();

  const warnOnce = (key: string, msg: string) => {
    if (!warnedKeys.has(key)) {
      warnedKeys.add(key);
      warnings.push(msg);
    }
  };

  async function embedStandard(family: string, bold: boolean, italic: boolean): Promise<PDFFont> {
    const norm = family.toLowerCase();
    let stdFont = StandardFonts.Helvetica;
    if (norm.includes('times') || norm.includes('serif')) {
      if (bold && italic) stdFont = StandardFonts.TimesRomanBoldItalic;
      else if (bold) stdFont = StandardFonts.TimesRomanBold;
      else if (italic) stdFont = StandardFonts.TimesRomanItalic;
      else stdFont = StandardFonts.TimesRoman;
    } else if (norm.includes('courier') || norm.includes('mono')) {
      if (bold && italic) stdFont = StandardFonts.CourierBoldOblique;
      else if (bold) stdFont = StandardFonts.CourierBold;
      else if (italic) stdFont = StandardFonts.CourierOblique;
      else stdFont = StandardFonts.Courier;
    } else {
      if (bold && italic) stdFont = StandardFonts.HelveticaBoldOblique;
      else if (bold) stdFont = StandardFonts.HelveticaBold;
      else if (italic) stdFont = StandardFonts.HelveticaOblique;
      else stdFont = StandardFonts.Helvetica;
    }
    const cacheKey = `std:${stdFont}`;
    const cached = cache.get(cacheKey);
    if (cached) return cached;
    const embedded = await pdfDoc.embedFont(stdFont);
    cache.set(cacheKey, embedded);
    return embedded;
  }

  return {
    warnings,
    async getFont(family: string, bold: boolean, italic: boolean): Promise<PDFFont> {
      const key = `${family}:${bold ? 'b' : 'r'}:${italic ? 'i' : 'n'}`;
      const existing = cache.get(key);
      if (existing) return existing;

      // Standard built-in PDF fonts
      if (family === 'Helvetica' || family === 'Times-Roman' || family === 'Courier') {
        const font = await embedStandard(family, bold, italic);
        cache.set(key, font);
        return font;
      }

      // Resolve Word-compatible / Google / Uploaded / Self-hosted fonts via fontkit
      const { actualFamily } = resolveFontFamilyName(family);
      const selfFiles = getSelfHostedFontFiles(actualFamily);
      const variantTag = bold ? '700' : italic ? '400i' : '400';

      const candidateKeys: string[] = [];
      if (selfFiles) {
        if (bold && selfFiles.bold) candidateKeys.push(selfFiles.bold);
        if (italic && selfFiles.italic) candidateKeys.push(selfFiles.italic);
        candidateKeys.push(selfFiles.regular);
      }
      candidateKeys.push(
        `uploaded:${family}`,
        `uploaded:${actualFamily}`,
        `${actualFamily}:${variantTag}`,
        `${actualFamily}:400`
      );

      let buf: ArrayBuffer | undefined;
      if (fontBuffers) {
        for (const ck of candidateKeys) {
          if (fontBuffers[ck]) {
            buf = fontBuffers[ck];
            break;
          }
        }
      }
      if (buf) {
        try {
          const embedded = await pdfDoc.embedFont(buf, { subset: true });
          cache.set(key, embedded);
          return embedded;
        } catch {
          warnOnce(
            key,
            `Failed to embed font "${family}"; fell back to closest standard font.`
          );
        }
      } else {
        warnOnce(
          key,
          `Font "${family}" buffer not available; fell back to closest standard font.`
        );
      }

      const fallback = await embedStandard(family, bold, italic);
      cache.set(key, fallback);
      return fallback;
    },
  };
}

interface RenderPiece {
  kind: 'text' | 'image';
  text?: string;
  style?: TextRunStyle;
  assetId?: string;
  width: number;
  height: number;
  font?: PDFFont;
}

async function stampZoneLines(
  pdfPage: PDFPage,
  page: Page,
  lines: HFBlock[][],
  zone: HFZoneName,
  startX: number,
  zoneWidth: number,
  topY: number,
  ctx: FieldExpansionContext,
  fonts: FontRegistry,
  imageCache: Map<string, PDFImage>,
  pdfDoc: PDFDocument,
  imageBuffers?: Record<string, ArrayBuffer>,
  warnings?: string[]
): Promise<void> {
  const unrotSize = pdfPage.getSize();
  let cursorY = topY;

  for (const line of lines) {
    const pieces: RenderPiece[] = [];
    let totalWidth = 0;
    let maxLineHeight = 12;
    let maxFontSize = 10;

    for (const block of line) {
      if (block.type === 'text') {
        for (const run of block.runs) {
          if (!run.text) continue;
          const font = await fonts.getFont(run.fontFamily, run.bold, run.italic);
          const w = font.widthOfTextAtSize(run.text, run.fontSize);
          pieces.push({
            kind: 'text',
            text: run.text,
            style: run,
            width: w,
            height: run.fontSize * 1.2,
            font,
          });
          totalWidth += w;
          maxFontSize = Math.max(maxFontSize, run.fontSize);
          maxLineHeight = Math.max(maxLineHeight, run.fontSize * 1.35);
        }
      } else if (block.type === 'field') {
        const val = expandFieldValue(block.field, ctx, block.format);
        if (!val) continue;
        const style: TextRunStyle = { ...DEFAULT_TEXT_STYLE, ...(block.style ?? {}) };
        const font = await fonts.getFont(style.fontFamily, style.bold, style.italic);
        const w = font.widthOfTextAtSize(val, style.fontSize);
        pieces.push({
          kind: 'text',
          text: val,
          style,
          width: w,
          height: style.fontSize * 1.2,
          font,
        });
        totalWidth += w;
        maxFontSize = Math.max(maxFontSize, style.fontSize);
        maxLineHeight = Math.max(maxLineHeight, style.fontSize * 1.35);
      } else if (block.type === 'image') {
        let embeddedImg = imageCache.get(block.assetId);
        if (!embeddedImg && imageBuffers?.[block.assetId]) {
          const buf = imageBuffers[block.assetId];
          try {
            const bytes = new Uint8Array(buf);
            const isPng =
              bytes.length >= 4 &&
              bytes[0] === 0x89 &&
              bytes[1] === 0x50 &&
              bytes[2] === 0x4e &&
              bytes[3] === 0x47;
            embeddedImg = isPng ? await pdfDoc.embedPng(buf) : await pdfDoc.embedJpg(buf);
            imageCache.set(block.assetId, embeddedImg);
          } catch {
            warnings?.push(`Could not embed header/footer image "${block.assetId}".`);
          }
        }
        if (embeddedImg) {
          pieces.push({
            kind: 'image',
            assetId: block.assetId,
            width: block.width,
            height: block.height,
          });
          totalWidth += block.width + 4;
          maxLineHeight = Math.max(maxLineHeight, block.height + 2);
        }
      }
    }

    if (pieces.length === 0) {
      cursorY += maxLineHeight;
      continue;
    }

    let cursorX = startX;
    if (zone === 'center') {
      cursorX = startX + (zoneWidth - totalWidth) / 2;
    } else if (zone === 'right') {
      cursorX = startX + zoneWidth - totalWidth;
    }

    const baselineVyTop = cursorY + maxFontSize;

    for (const piece of pieces) {
      if (piece.kind === 'text' && piece.text && piece.style && piece.font) {
        const { r, g, b } = hexToRgb(piece.style.color);
        const pos = visualToPdfCoords(
          cursorX,
          baselineVyTop,
          unrotSize.width,
          unrotSize.height,
          page.rotation
        );
        pdfPage.drawText(piece.text, {
          x: pos.x,
          y: pos.y,
          size: piece.style.fontSize,
          font: piece.font,
          color: rgb(r, g, b),
          rotate: degrees(pos.angle),
        });

        if (piece.style.underline) {
          const ulStart = visualToPdfCoords(
            cursorX,
            baselineVyTop + 2,
            unrotSize.width,
            unrotSize.height,
            page.rotation
          );
          const ulEnd = visualToPdfCoords(
            cursorX + piece.width,
            baselineVyTop + 2,
            unrotSize.width,
            unrotSize.height,
            page.rotation
          );
          pdfPage.drawLine({
            start: { x: ulStart.x, y: ulStart.y },
            end: { x: ulEnd.x, y: ulEnd.y },
            thickness: Math.max(0.6, piece.style.fontSize * 0.07),
            color: rgb(r, g, b),
          });
        }

        if (piece.style.strike) {
          const stOffset = piece.style.fontSize * 0.32;
          const stStart = visualToPdfCoords(
            cursorX,
            baselineVyTop - stOffset,
            unrotSize.width,
            unrotSize.height,
            page.rotation
          );
          const stEnd = visualToPdfCoords(
            cursorX + piece.width,
            baselineVyTop - stOffset,
            unrotSize.width,
            unrotSize.height,
            page.rotation
          );
          pdfPage.drawLine({
            start: { x: stStart.x, y: stStart.y },
            end: { x: stEnd.x, y: stEnd.y },
            thickness: Math.max(0.6, piece.style.fontSize * 0.07),
            color: rgb(r, g, b),
          });
        }
      } else if (piece.kind === 'image' && piece.assetId) {
        const img = imageCache.get(piece.assetId);
        if (img) {
          // Bottom-left of the image in visual space is (cursorX, cursorY + piece.height)
          const imgPos = visualToPdfCoords(
            cursorX,
            cursorY + piece.height,
            unrotSize.width,
            unrotSize.height,
            page.rotation
          );
          pdfPage.drawImage(img, {
            x: imgPos.x,
            y: imgPos.y,
            width: piece.width,
            height: piece.height,
            rotate: degrees(imgPos.angle),
          });
        }
      }

      cursorX += piece.width + (piece.kind === 'image' ? 4 : 0);
    }

    cursorY += maxLineHeight;
  }
}

export async function exportDocumentToPdfWithMeta(
  doc: EditorDocument,
  sourceBuffers: Map<string, ArrayBuffer>,
  options: ExportOptions = {}
): Promise<ExportResult> {
  const targetPages = resolveExportPages(doc, options);
  if (targetPages.length === 0) {
    throw new Error('Cannot export an empty document.');
  }

  const exportDoc = buildSubsetDocument(doc, targetPages);
  const sectionMap = getPageSectionMap(exportDoc);
  const numberingMap = resolveNumbering(exportDoc);

  const outPdf = await PDFDocument.create();
  outPdf.registerFontkit(fontkit);
  const fonts = createFontRegistry(outPdf, options.fontBuffers);
  const imageCache = new Map<string, PDFImage>();
  const loadedSources = new Map<string, PDFDocument>();
  const warnings: string[] = [];

  for (const page of exportDoc.pages) {
    let outPage: PDFPage;

    if (page.source.type === 'blank') {
      outPage = outPdf.addPage([page.width, page.height]);
      if (page.rotation !== 0) {
        outPage.setRotation(degrees(page.rotation));
      }
    } else {
      const { fileId, pageIndex } = page.source;
      let srcDoc = loadedSources.get(fileId);
      if (!srcDoc) {
        const rawBytes = sourceBuffers.get(fileId);
        if (!rawBytes) {
          throw new Error(`Source PDF bytes missing for file "${fileId}".`);
        }
        srcDoc = await PDFDocument.load(rawBytes, { ignoreEncryption: true });
        loadedSources.set(fileId, srcDoc);
      }

      if (pageIndex < 0 || pageIndex >= srcDoc.getPageCount()) {
        throw new Error(`Source page index ${pageIndex + 1} is out of bounds.`);
      }

      const [copiedPage] = await outPdf.copyPages(srcDoc, [pageIndex]);
      copiedPage.setRotation(degrees(page.rotation));
      outPage = outPdf.addPage(copiedPage);
    }

    // Draw Phase 3 page objects in z-order before stamping virtual header/footer
    const pageObjects = exportDoc.objects.filter((o) => o.pageId === page.id);
    if (pageObjects.length > 0) {
      await exportPageObjects(pageObjects, {
        pdfDoc: outPdf,
        pdfPage: outPage,
        page,
        getFont: (fam, b, it) => fonts.getFont(fam, b, it),
        getImage: async (assetId) => {
          const cached = imageCache.get(assetId);
          if (cached) return cached;
          const buf = options.imageBuffers?.[assetId];
          if (!buf) {
            warnings.push(`Image asset "${assetId}" bytes were missing during export.`);
            return null;
          }
          try {
            const bytes = new Uint8Array(buf);
            const isPng =
              bytes.length >= 4 &&
              bytes[0] === 0x89 &&
              bytes[1] === 0x50 &&
              bytes[2] === 0x4e &&
              bytes[3] === 0x47;
            const embedded = isPng ? await outPdf.embedPng(buf) : await outPdf.embedJpg(buf);
            imageCache.set(assetId, embedded);
            return embedded;
          } catch {
            warnings.push(`Could not embed image "${assetId}".`);
            return null;
          }
        },
        assets: exportDoc.assets ?? {},
        visualToPdf: visualToPdfCoords,
        hexToRgb,
        warn: (msg) => {
          if (!warnings.includes(msg)) warnings.push(msg);
        },
      });
    }

    // Stamp virtual Header & Footer + Page Numbering
    const secInfo = sectionMap.get(page.id);
    const numInfo = numberingMap.get(page.id);
    if (secInfo && numInfo) {
      const headerEff = buildEffectiveZoneContent(
        exportDoc,
        page.id,
        'header',
        numInfo,
        exportDoc.pages.length
      );
      const footerEff = buildEffectiveZoneContent(
        exportDoc,
        page.id,
        'footer',
        numInfo,
        exportDoc.pages.length
      );

      const layout = computeHeaderFooterLayout(
        exportDoc,
        page,
        secInfo.section,
        headerEff.estimatedHeight,
        footerEff.estimatedHeight
      );

      const ctx: FieldExpansionContext = {
        displayNumber: numInfo.displayNumber,
        totalPages: exportDoc.pages.length,
        sectionPages: numInfo.sectionPageCount,
      };

      const stampKind = async (eff: typeof headerEff, topY: number) => {
        const zones: HFZoneName[] = ['left', 'center', 'right'];
        for (let zIdx = 0; zIdx < zones.length; zIdx++) {
          const z = zones[zIdx];
          if (eff.zones[z].lines.length === 0) continue;
          const zoneStartX = layout.contentLeftX + zIdx * layout.zoneWidth;
          await stampZoneLines(
            outPage,
            page,
            eff.zones[z].lines,
            z,
            zoneStartX,
            layout.zoneWidth,
            topY,
            ctx,
            fonts,
            imageCache,
            outPdf,
            options.imageBuffers,
            warnings
          );
        }
      };

      await stampKind(headerEff, layout.headerTopY);

      const footerTopY =
        layout.visualHeight - layout.footerBottomY - Math.max(14, footerEff.estimatedHeight);
      await stampKind(footerEff, footerTopY);
    }
  }

  const allWarnings = Array.from(new Set([...fonts.warnings, ...warnings]));
  const bytes = await outPdf.save({ useObjectStreams: Boolean(options.compress) });
  return { bytes, warnings: allWarnings };
}

export async function exportDocumentToPdf(
  doc: EditorDocument,
  sourceBuffers: Map<string, ArrayBuffer>,
  options: ExportOptions = {}
): Promise<Uint8Array> {
  const { bytes } = await exportDocumentToPdfWithMeta(doc, sourceBuffers, options);
  return bytes;
}
