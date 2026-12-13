import {
  PDFDocument,
  clip,
  degrees,
  endPath,
  popGraphicsState,
  pushGraphicsState,
  rectangle,
  rgb,
  type PDFFont,
  type PDFImage,
  type PDFPage,
} from 'pdf-lib';
import type {
  ImageAssetMeta,
  ImageObject,
  LineObject,
  MeasuredLine,
  ObjectItem,
  Page,
  PageRotation,
  RichParagraph,
  ShapeObject,
  TableObject,
  TextBoxObject,
  TextRunStyle,
} from '../model/types';
import { DEFAULT_DOCUMENT_TEXT_STYLE } from '../model/documentModel';
import { detectScriptFallbackFont } from '../fonts/wordFontMap';
import { layoutParagraphs } from '../richText/layoutEngine';

export interface ObjectExportContext {
  pdfDoc: PDFDocument;
  pdfPage: PDFPage;
  page: Page;
  getFont: (family: string, bold: boolean, italic: boolean) => Promise<PDFFont>;
  getImage: (assetId: string) => Promise<PDFImage | null>;
  assets: Record<string, ImageAssetMeta>;
  visualToPdf: (
    vx: number,
    vyTop: number,
    unrotatedW: number,
    unrotatedH: number,
    rotation: PageRotation
  ) => { x: number; y: number; angle: number };
  hexToRgb: (hex: string) => { r: number; g: number; b: number };
  warn: (msg: string) => void;
}

function getDashArray(dash: 'solid' | 'dashed' | 'dotted', sw: number): number[] | undefined {
  if (dash === 'dashed') return [Math.max(2, sw * 4), Math.max(2, sw * 2.5)];
  if (dash === 'dotted') return [Math.max(1, sw * 1.2), Math.max(1.5, sw * 2)];
  return undefined;
}

/**
 * Splits a string into segments where characters requiring a script fallback font
 * (Devanagari, Gujarati, Symbols/Math/Arrows) are routed to Noto Sans fallback fonts.
 */
function segmentTextByScript(
  text: string,
  primaryFamily: string
): Array<{ text: string; family: string; isFallback: boolean }> {
  const segments: Array<{ text: string; family: string; isFallback: boolean }> = [];
  for (const ch of Array.from(text)) {
    const fb = detectScriptFallbackFont(ch);
    const fam = fb ?? primaryFamily;
    const isFallback = Boolean(fb && fb !== primaryFamily);
    const prev = segments[segments.length - 1];
    if (prev && prev.family === fam && prev.isFallback === isFallback) {
      prev.text += ch;
    } else {
      segments.push({ text: ch, family: fam, isFallback });
    }
  }
  return segments;
}

async function drawStyledLines(
  lines: MeasuredLine[],
  boxX: number,
  boxY: number,
  boxWidth: number,
  ctx: ObjectExportContext
): Promise<void> {
  const unrot = ctx.pdfPage.getSize();
  let cursorY = boxY;

  for (const line of lines) {
    cursorY += line.spaceBefore;
    const availW = Math.max(16, boxWidth - line.indentLeft - line.indentRight);
    const totalLineW = line.runs.reduce((acc, r) => acc + r.width, 0);

    let startX = boxX + line.indentLeft;
    if (line.align === 'center') {
      startX = boxX + line.indentLeft + Math.max(0, (availW - totalLineW) / 2);
    } else if (line.align === 'right') {
      startX = boxX + line.indentLeft + Math.max(0, availW - totalLineW);
    }

    const baselineVyTop = cursorY + line.fontSizeMax;

    // Draw list marker if present
    if (line.listMarker) {
      const mStyle = line.runs[0]?.style ?? DEFAULT_DOCUMENT_TEXT_STYLE;
      const mFont = await ctx.getFont(mStyle.fontFamily, false, false);
      const mCol = ctx.hexToRgb(mStyle.color);
      const mPos = ctx.visualToPdf(
        Math.max(boxX, boxX + line.indentLeft - 14),
        baselineVyTop,
        unrot.width,
        unrot.height,
        ctx.page.rotation
      );
      ctx.pdfPage.drawText(line.listMarker, {
        x: mPos.x,
        y: mPos.y,
        size: mStyle.fontSize,
        font: mFont,
        color: rgb(mCol.r, mCol.g, mCol.b),
        rotate: degrees(mPos.angle),
      });
    }

    // Justify extra spacing on non-last lines with multiple space-separated runs
    let extraSpacePerGap = 0;
    if (line.align === 'justify' && !line.isLastLineInParagraph && totalLineW < availW) {
      const spaceCount = line.runs.reduce(
        (cnt, r) => cnt + (r.text.match(/ /g)?.length ?? 0),
        0
      );
      if (spaceCount > 0) {
        extraSpacePerGap = (availW - totalLineW) / spaceCount;
      }
    }

    let cursorX = startX;
    for (const run of line.runs) {
      const effSize =
        run.style.subscript || run.style.superscript
          ? Math.max(5, run.style.fontSize * 0.68)
          : run.style.fontSize;
      const yAdjust = run.style.superscript
        ? -run.style.fontSize * 0.3
        : run.style.subscript
          ? run.style.fontSize * 0.18
          : 0;

      const segments = segmentTextByScript(run.text, run.style.fontFamily);
      let segTotalW = 0;
      const prepared: Array<{ text: string; font: PDFFont; width: number }> = [];

      for (const seg of segments) {
        if (seg.isFallback) {
          ctx.warn(
            `Used fallback font "${seg.family}" for characters not supported by "${run.style.fontFamily}".`
          );
        }
        const font = await ctx.getFont(seg.family, run.style.bold, run.style.italic);
        let w = 0;
        try {
          w = font.widthOfTextAtSize(seg.text, effSize);
        } catch {
          w = seg.text.length * effSize * 0.52;
        }
        prepared.push({ text: seg.text, font, width: w });
        segTotalW += w;
      }

      const spacesInRun = run.text.match(/ /g)?.length ?? 0;
      const drawW = segTotalW + spacesInRun * extraSpacePerGap;

      // Highlight background
      if (run.style.highlightColor) {
        const hl = ctx.hexToRgb(run.style.highlightColor);
        const hlPos = ctx.visualToPdf(
          cursorX,
          cursorY + line.fontSizeMax * 1.15,
          unrot.width,
          unrot.height,
          ctx.page.rotation
        );
        ctx.pdfPage.drawRectangle({
          x: hlPos.x,
          y: hlPos.y,
          width: drawW,
          height: line.fontSizeMax * 1.15,
          color: rgb(hl.r, hl.g, hl.b),
          rotate: degrees(hlPos.angle),
        });
      }

      const col = ctx.hexToRgb(run.style.color);
      let segX = cursorX;
      for (const p of prepared) {
        const pos = ctx.visualToPdf(
          segX,
          baselineVyTop + yAdjust,
          unrot.width,
          unrot.height,
          ctx.page.rotation
        );
        try {
          ctx.pdfPage.drawText(p.text, {
            x: pos.x,
            y: pos.y,
            size: effSize,
            font: p.font,
            color: rgb(col.r, col.g, col.b),
            rotate: degrees(pos.angle),
          });
        } catch {
          // If an un-encodable glyph still slips through, warn rather than crashing export
          ctx.warn(`Some special glyphs in "${run.style.fontFamily}" could not be encoded.`);
        }
        segX += p.width;
      }

      if (run.style.underline) {
        const u1 = ctx.visualToPdf(cursorX, baselineVyTop + 2, unrot.width, unrot.height, ctx.page.rotation);
        const u2 = ctx.visualToPdf(cursorX + drawW, baselineVyTop + 2, unrot.width, unrot.height, ctx.page.rotation);
        ctx.pdfPage.drawLine({
          start: { x: u1.x, y: u1.y },
          end: { x: u2.x, y: u2.y },
          thickness: Math.max(0.6, effSize * 0.07),
          color: rgb(col.r, col.g, col.b),
        });
      }

      if (run.style.strike) {
        const stY = baselineVyTop - effSize * 0.32;
        const s1 = ctx.visualToPdf(cursorX, stY, unrot.width, unrot.height, ctx.page.rotation);
        const s2 = ctx.visualToPdf(cursorX + drawW, stY, unrot.width, unrot.height, ctx.page.rotation);
        ctx.pdfPage.drawLine({
          start: { x: s1.x, y: s1.y },
          end: { x: s2.x, y: s2.y },
          thickness: Math.max(0.6, effSize * 0.07),
          color: rgb(col.r, col.g, col.b),
        });
      }

      cursorX += drawW;
    }

    cursorY += line.lineHeight + line.spaceAfter;
  }
}

async function measureParagraphsWithFonts(
  paragraphs: RichParagraph[],
  maxWidth: number,
  ctx: ObjectExportContext
): Promise<{ lines: MeasuredLine[]; totalHeight: number }> {
  const fontCache = new Map<string, PDFFont>();
  // Pre-warm fonts referenced in paragraphs
  for (const p of paragraphs) {
    for (const r of p.runs) {
      const k = `${r.fontFamily}:${r.bold}:${r.italic}`;
      if (!fontCache.has(k)) {
        fontCache.set(k, await ctx.getFont(r.fontFamily, r.bold, r.italic));
      }
      for (const ch of Array.from(r.text)) {
        const fb = detectScriptFallbackFont(ch);
        if (fb) {
          const fk = `${fb}:${r.bold}:${r.italic}`;
          if (!fontCache.has(fk)) {
            fontCache.set(fk, await ctx.getFont(fb, r.bold, r.italic));
          }
        }
      }
    }
  }

  return layoutParagraphs(paragraphs, maxWidth, (text, style: TextRunStyle) => {
    const k = `${style.fontFamily}:${style.bold}:${style.italic}`;
    const f = fontCache.get(k);
    if (!f) return text.length * style.fontSize * 0.52;
    try {
      return f.widthOfTextAtSize(text, style.fontSize);
    } catch {
      return text.length * style.fontSize * 0.52;
    }
  });
}

async function exportTextBox(obj: TextBoxObject, ctx: ObjectExportContext): Promise<void> {
  const unrot = ctx.pdfPage.getSize();
  if (obj.style?.fillColor || (obj.style?.borderColor && obj.style?.borderWidth)) {
    const pos = ctx.visualToPdf(obj.x, obj.y + obj.height, unrot.width, unrot.height, ctx.page.rotation);
    const fillRgb = obj.style.fillColor ? ctx.hexToRgb(obj.style.fillColor) : null;
    const borderRgb = obj.style.borderColor ? ctx.hexToRgb(obj.style.borderColor) : null;
    ctx.pdfPage.drawRectangle({
      x: pos.x,
      y: pos.y,
      width: obj.width,
      height: obj.height,
      ...(fillRgb ? { color: rgb(fillRgb.r, fillRgb.g, fillRgb.b) } : {}),
      ...(borderRgb && obj.style.borderWidth
        ? { borderColor: rgb(borderRgb.r, borderRgb.g, borderRgb.b), borderWidth: obj.style.borderWidth }
        : {}),
      rotate: degrees(pos.angle),
    });
  }

  const lines =
    obj.committedLines && obj.committedLines.length > 0
      ? obj.committedLines
      : (await measureParagraphsWithFonts(obj.paragraphs, obj.width, ctx)).lines;

  await drawStyledLines(lines, obj.x, obj.y, obj.width, ctx);
}

async function exportImage(obj: ImageObject, ctx: ObjectExportContext): Promise<void> {
  const img = await ctx.getImage(obj.assetId);
  if (!img) return;
  const meta = ctx.assets[obj.assetId];
  if (meta?.downscaledFrom) {
    ctx.warn(
      `Image "${meta.name}" was downscaled from ${meta.downscaledFrom.width}×${meta.downscaledFrom.height} to ${meta.width}×${meta.height} px for export.`
    );
  }

  const unrot = ctx.pdfPage.getSize();
  const totalAngle = (ctx.visualToPdf(0, 0, unrot.width, unrot.height, ctx.page.rotation).angle - obj.rotation + 360) % 360;

  if (obj.crop) {
    const c = obj.crop;
    const clipPos = ctx.visualToPdf(obj.x, obj.y + obj.height, unrot.width, unrot.height, ctx.page.rotation);
    ctx.pdfPage.pushOperators(
      pushGraphicsState(),
      rectangle(clipPos.x, clipPos.y, obj.width, obj.height),
      clip(),
      endPath()
    );
    const fullW = obj.width / Math.max(0.05, c.width);
    const fullH = obj.height / Math.max(0.05, c.height);
    const fullX = obj.x - c.x * fullW;
    const fullYTop = obj.y - c.y * fullH;
    const imgPos = ctx.visualToPdf(fullX, fullYTop + fullH, unrot.width, unrot.height, ctx.page.rotation);
    ctx.pdfPage.drawImage(img, {
      x: imgPos.x,
      y: imgPos.y,
      width: fullW,
      height: fullH,
      opacity: obj.opacity ?? 1,
      rotate: degrees(totalAngle),
    });
    ctx.pdfPage.pushOperators(popGraphicsState());
  } else {
    const pos = ctx.visualToPdf(obj.x, obj.y + obj.height, unrot.width, unrot.height, ctx.page.rotation);
    ctx.pdfPage.drawImage(img, {
      x: pos.x,
      y: pos.y,
      width: obj.width,
      height: obj.height,
      opacity: obj.opacity ?? 1,
      rotate: degrees(totalAngle),
    });
  }
}

function drawPolygonPath(
  points: Array<{ vx: number; vy: number }>,
  obj: ShapeObject,
  ctx: ObjectExportContext
): void {
  const unrot = ctx.pdfPage.getSize();
  const pdfPts = points.map((p) => ctx.visualToPdf(p.vx, p.vy, unrot.width, unrot.height, ctx.page.rotation));
  const strokeRgb = ctx.hexToRgb(obj.strokeColor);
  const fillRgb = obj.fillColor ? ctx.hexToRgb(obj.fillColor) : null;
  const dash = getDashArray(obj.dashStyle, obj.strokeWidth);

  for (let i = 0; i < pdfPts.length; i++) {
    const a = pdfPts[i];
    const b = pdfPts[(i + 1) % pdfPts.length];
    ctx.pdfPage.drawLine({
      start: { x: a.x, y: a.y },
      end: { x: b.x, y: b.y },
      thickness: obj.strokeWidth,
      color: rgb(strokeRgb.r, strokeRgb.g, strokeRgb.b),
      opacity: obj.opacity ?? 1,
      ...(dash ? { dashArray: dash } : {}),
    });
  }

  // Approximate fill for simple polygons if fillColor is specified
  if (fillRgb && obj.shapeKind === 'rectangle') {
    const p = ctx.visualToPdf(obj.x, obj.y + obj.height, unrot.width, unrot.height, ctx.page.rotation);
    ctx.pdfPage.drawRectangle({
      x: p.x,
      y: p.y,
      width: obj.width,
      height: obj.height,
      color: rgb(fillRgb.r, fillRgb.g, fillRgb.b),
      opacity: obj.opacity ?? 1,
    });
  }
}

function exportShape(obj: ShapeObject, ctx: ObjectExportContext): void {
  const unrot = ctx.pdfPage.getSize();
  const strokeRgb = ctx.hexToRgb(obj.strokeColor);
  const fillRgb = obj.fillColor ? ctx.hexToRgb(obj.fillColor) : null;
  const dash = getDashArray(obj.dashStyle, obj.strokeWidth);

  if (obj.shapeKind === 'rectangle' || obj.shapeKind === 'roundedRect') {
    const pos = ctx.visualToPdf(obj.x, obj.y + obj.height, unrot.width, unrot.height, ctx.page.rotation);
    ctx.pdfPage.drawRectangle({
      x: pos.x,
      y: pos.y,
      width: obj.width,
      height: obj.height,
      ...(fillRgb ? { color: rgb(fillRgb.r, fillRgb.g, fillRgb.b) } : {}),
      borderColor: rgb(strokeRgb.r, strokeRgb.g, strokeRgb.b),
      borderWidth: obj.strokeWidth,
      ...(dash ? { borderDashArray: dash } : {}),
      opacity: obj.opacity ?? 1,
      borderOpacity: obj.opacity ?? 1,
      rotate: degrees(pos.angle),
    });
    return;
  }

  if (obj.shapeKind === 'ellipse') {
    const center = ctx.visualToPdf(
      obj.x + obj.width / 2,
      obj.y + obj.height / 2,
      unrot.width,
      unrot.height,
      ctx.page.rotation
    );
    ctx.pdfPage.drawEllipse({
      x: center.x,
      y: center.y,
      xScale: obj.width / 2,
      yScale: obj.height / 2,
      ...(fillRgb ? { color: rgb(fillRgb.r, fillRgb.g, fillRgb.b) } : {}),
      borderColor: rgb(strokeRgb.r, strokeRgb.g, strokeRgb.b),
      borderWidth: obj.strokeWidth,
      opacity: obj.opacity ?? 1,
      borderOpacity: obj.opacity ?? 1,
      rotate: degrees(center.angle),
    });
    return;
  }

  if (obj.shapeKind === 'triangle') {
    drawPolygonPath(
      [
        { vx: obj.x + obj.width / 2, vy: obj.y },
        { vx: obj.x + obj.width, vy: obj.y + obj.height },
        { vx: obj.x, vy: obj.y + obj.height },
      ],
      obj,
      ctx
    );
    return;
  }

  if (obj.shapeKind === 'diamond') {
    drawPolygonPath(
      [
        { vx: obj.x + obj.width / 2, vy: obj.y },
        { vx: obj.x + obj.width, vy: obj.y + obj.height / 2 },
        { vx: obj.x + obj.width / 2, vy: obj.y + obj.height },
        { vx: obj.x, vy: obj.y + obj.height / 2 },
      ],
      obj,
      ctx
    );
    return;
  }

  if (obj.shapeKind === 'rightArrow') {
    const st = obj.y + obj.height * 0.28;
    const sb = obj.y + obj.height * 0.72;
    const hx = obj.x + obj.width * 0.62;
    drawPolygonPath(
      [
        { vx: obj.x, vy: st },
        { vx: hx, vy: st },
        { vx: hx, vy: obj.y },
        { vx: obj.x + obj.width, vy: obj.y + obj.height / 2 },
        { vx: hx, vy: obj.y + obj.height },
        { vx: hx, vy: sb },
        { vx: obj.x, vy: sb },
      ],
      obj,
      ctx
    );
  }
}

function exportLine(obj: LineObject, ctx: ObjectExportContext): void {
  const unrot = ctx.pdfPage.getSize();
  const p1 = ctx.visualToPdf(obj.x1, obj.y1, unrot.width, unrot.height, ctx.page.rotation);
  const p2 = ctx.visualToPdf(obj.x2, obj.y2, unrot.width, unrot.height, ctx.page.rotation);
  const col = ctx.hexToRgb(obj.strokeColor);
  const dash = getDashArray(obj.dashStyle, obj.strokeWidth);

  ctx.pdfPage.drawLine({
    start: { x: p1.x, y: p1.y },
    end: { x: p2.x, y: p2.y },
    thickness: obj.strokeWidth,
    color: rgb(col.r, col.g, col.b),
    ...(dash ? { dashArray: dash } : {}),
  });

  const drawHead = (tipVx: number, tipVy: number, fromVx: number, fromVy: number) => {
    const ang = Math.atan2(tipVy - fromVy, tipVx - fromVx);
    const len = Math.max(7, obj.strokeWidth * 4);
    const a1 = ctx.visualToPdf(
      tipVx - len * Math.cos(ang - Math.PI / 6),
      tipVy - len * Math.sin(ang - Math.PI / 6),
      unrot.width,
      unrot.height,
      ctx.page.rotation
    );
    const a2 = ctx.visualToPdf(
      tipVx - len * Math.cos(ang + Math.PI / 6),
      tipVy - len * Math.sin(ang + Math.PI / 6),
      unrot.width,
      unrot.height,
      ctx.page.rotation
    );
    const tip = ctx.visualToPdf(tipVx, tipVy, unrot.width, unrot.height, ctx.page.rotation);
    ctx.pdfPage.drawLine({ start: tip, end: a1, thickness: obj.strokeWidth, color: rgb(col.r, col.g, col.b) });
    ctx.pdfPage.drawLine({ start: tip, end: a2, thickness: obj.strokeWidth, color: rgb(col.r, col.g, col.b) });
  };

  if (obj.startArrow) drawHead(obj.x1, obj.y1, obj.x2, obj.y2);
  if (obj.endArrow) drawHead(obj.x2, obj.y2, obj.x1, obj.y1);
}

async function exportTable(obj: TableObject, ctx: ObjectExportContext): Promise<void> {
  const unrot = ctx.pdfPage.getSize();
  let curY = obj.y;

  for (let rIdx = 0; rIdx < obj.rows.length; rIdx++) {
    const row = obj.rows[rIdx];
    const rowH = obj.rowHeights[rIdx] ?? 24;
    let curX = obj.x;

    for (let cIdx = 0; cIdx < row.cells.length; cIdx++) {
      const cell = row.cells[cIdx];
      const colW = obj.colWidths[cIdx] ?? 80;

      if (cell.shading) {
        const bg = ctx.hexToRgb(cell.shading);
        const pos = ctx.visualToPdf(curX, curY + rowH, unrot.width, unrot.height, ctx.page.rotation);
        ctx.pdfPage.drawRectangle({
          x: pos.x,
          y: pos.y,
          width: colW,
          height: rowH,
          color: rgb(bg.r, bg.g, bg.b),
          rotate: degrees(pos.angle),
        });
      }

      const b = cell.borders;
      const drawBorderSide = (
        x1: number,
        y1: number,
        x2: number,
        y2: number,
        side?: { enabled: boolean; color: string; width: number }
      ) => {
        if (side?.enabled === false) return;
        const p1 = ctx.visualToPdf(x1, y1, unrot.width, unrot.height, ctx.page.rotation);
        const p2 = ctx.visualToPdf(x2, y2, unrot.width, unrot.height, ctx.page.rotation);
        const c = ctx.hexToRgb(side?.color ?? '#111827');
        ctx.pdfPage.drawLine({
          start: p1,
          end: p2,
          thickness: side?.width ?? 0.75,
          color: rgb(c.r, c.g, c.b),
        });
      };

      drawBorderSide(curX, curY, curX + colW, curY, b?.top);
      drawBorderSide(curX + colW, curY, curX + colW, curY + rowH, b?.right);
      drawBorderSide(curX, curY + rowH, curX + colW, curY + rowH, b?.bottom);
      drawBorderSide(curX, curY, curX, curY + rowH, b?.left);

      if (cell.paragraphs.length > 0) {
        const cellParas =
          obj.boldHeaderRow && rIdx === 0
            ? cell.paragraphs.map((p) => ({
                ...p,
                runs: p.runs.map((r) => ({ ...r, bold: true })),
              }))
            : cell.paragraphs;
        const { lines, totalHeight } = await measureParagraphsWithFonts(
          cellParas,
          Math.max(12, colW - 8),
          ctx
        );
        let textY = curY + 3;
        if (cell.vAlign === 'middle') {
          textY = curY + Math.max(3, (rowH - totalHeight) / 2);
        } else if (cell.vAlign === 'bottom') {
          textY = curY + Math.max(3, rowH - totalHeight - 3);
        }
        await drawStyledLines(lines, curX + 4, textY, Math.max(12, colW - 8), ctx);
      }

      curX += colW;
    }

    curY += rowH;
  }
}

export async function exportPageObjects(
  objects: ObjectItem[],
  ctx: ObjectExportContext
): Promise<void> {
  const sorted = [...objects].sort((a, b) => a.zIndex - b.zIndex);
  for (const obj of sorted) {
    if (obj.type === 'textbox') {
      await exportTextBox(obj, ctx);
    } else if (obj.type === 'image') {
      await exportImage(obj, ctx);
    } else if (obj.type === 'shape') {
      exportShape(obj, ctx);
    } else if (obj.type === 'line') {
      exportLine(obj, ctx);
    } else if (obj.type === 'table') {
      await exportTable(obj, ctx);
    }
  }
}
