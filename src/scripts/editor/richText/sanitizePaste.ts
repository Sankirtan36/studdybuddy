import type { ParagraphAlign, RichParagraph, TextRun, TextRunStyle } from '../model/types';
import { createParagraph, normalizeRuns } from './richTextModel';

function parseCssColor(raw: string): string | null {
  const s = raw.trim();
  if (!s || s === 'transparent' || s === 'inherit' || s === 'initial') return null;
  if (/^#[0-9a-f]{3,6}$/i.test(s)) return s;
  const rgbMatch = s.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
  if (rgbMatch) {
    const toHex = (n: string) => Math.max(0, Math.min(255, parseInt(n, 10))).toString(16).padStart(2, '0');
    return `#${toHex(rgbMatch[1])}${toHex(rgbMatch[2])}${toHex(rgbMatch[3])}`;
  }
  return null;
}

function parseCssFontSizePt(raw: string): number | null {
  const s = raw.trim().toLowerCase();
  const ptMatch = s.match(/^([\d.]+)pt$/);
  if (ptMatch) return Math.max(6, Math.min(144, Math.round(parseFloat(ptMatch[1]))));
  const pxMatch = s.match(/^([\d.]+)px$/);
  if (pxMatch) return Math.max(6, Math.min(144, Math.round(parseFloat(pxMatch[1]) * 0.75)));
  return null;
}

/**
 * Sanitizes pasted HTML from Word/web pages into safe RichParagraph[] keeping only
 * bold, italic, underline, strike, sub/sup, size, color, highlight, alignment, and lists.
 */
export function sanitizePastedHtml(
  html: string,
  baseStyle: TextRunStyle
): RichParagraph[] {
  if (typeof DOMParser === 'undefined') {
    const plain = html.replace(/<[^>]+>/g, '');
    return plain.split(/\r?\n/).map((line) => createParagraph(line, baseStyle));
  }

  const doc = new DOMParser().parseFromString(html, 'text/html');
  // Remove dangerous elements
  doc.querySelectorAll('script, style, iframe, object, embed, link, meta').forEach((el) => el.remove());

  const paragraphs: RichParagraph[] = [];

  function walkRuns(node: Node, style: TextRunStyle, out: TextRun[]): void {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = (node.textContent ?? '').replace(/\u00a0/g, ' ');
      if (text.length > 0) {
        out.push({ ...style, text });
      }
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;

    const el = node as HTMLElement;
    const tag = el.tagName.toLowerCase();
    if (tag === 'br') {
      out.push({ ...style, text: '\n' });
      return;
    }

    const nextStyle: TextRunStyle = { ...style };
    if (tag === 'b' || tag === 'strong') nextStyle.bold = true;
    if (tag === 'i' || tag === 'em') nextStyle.italic = true;
    if (tag === 'u') nextStyle.underline = true;
    if (tag === 's' || tag === 'strike' || tag === 'del') nextStyle.strike = true;
    if (tag === 'sub') {
      nextStyle.subscript = true;
      nextStyle.superscript = false;
    }
    if (tag === 'sup') {
      nextStyle.superscript = true;
      nextStyle.subscript = false;
    }

    if (el.style) {
      const fw = el.style.fontWeight;
      if (fw === 'bold' || parseInt(fw, 10) >= 600) nextStyle.bold = true;
      if (el.style.fontStyle === 'italic') nextStyle.italic = true;
      if (el.style.textDecoration?.includes('underline')) nextStyle.underline = true;
      if (el.style.textDecoration?.includes('line-through')) nextStyle.strike = true;
      if (el.style.color) {
        const col = parseCssColor(el.style.color);
        if (col) nextStyle.color = col;
      }
      if (el.style.backgroundColor) {
        const bg = parseCssColor(el.style.backgroundColor);
        if (bg) nextStyle.highlightColor = bg;
      }
      if (el.style.fontSize) {
        const pt = parseCssFontSizePt(el.style.fontSize);
        if (pt) nextStyle.fontSize = pt;
      }
    }

    el.childNodes.forEach((child) => walkRuns(child, nextStyle, out));
  }

  function pushRunsAsParagraphs(
    runs: TextRun[],
    align: ParagraphAlign = 'left',
    list?: RichParagraph['list']
  ): void {
    const normalized = normalizeRuns(runs);
    const p = createParagraph('', baseStyle, { align, ...(list ? { list } : {}) });
    p.runs = normalized;
    paragraphs.push(p);
  }

  function walkBlocks(node: Node, listCtx?: { type: 'bullet' | 'number'; level: number }): void {
    if (node.nodeType === Node.TEXT_NODE) {
      const txt = (node.textContent ?? '').trim();
      if (txt) {
        paragraphs.push(createParagraph(txt, baseStyle));
      }
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;

    const el = node as HTMLElement;
    const tag = el.tagName.toLowerCase();

    if (tag === 'ul' || tag === 'ol') {
      const nextLevel = listCtx ? Math.min(4, listCtx.level + 1) : 0;
      const nextType = tag === 'ol' ? 'number' : 'bullet';
      el.childNodes.forEach((child) => walkBlocks(child, { type: nextType, level: nextLevel }));
      return;
    }

    if (tag === 'li') {
      const runs: TextRun[] = [];
      el.childNodes.forEach((child) => {
        const cTag = (child as HTMLElement).tagName?.toLowerCase();
        if (cTag === 'ul' || cTag === 'ol') return;
        walkRuns(child, baseStyle, runs);
      });
      const listCfg: RichParagraph['list'] = listCtx
        ? {
            type: listCtx.type,
            style: listCtx.type === 'number' ? 'decimal' : 'disc',
            level: listCtx.level,
          }
        : { type: 'bullet', style: 'disc', level: 0 };
      pushRunsAsParagraphs(runs, 'left', listCfg);
      el.childNodes.forEach((child) => {
        const cTag = (child as HTMLElement).tagName?.toLowerCase();
        if (cTag === 'ul' || cTag === 'ol') {
          walkBlocks(child, listCtx);
        }
      });
      return;
    }

    if (tag === 'p' || tag === 'div' || tag === 'h1' || tag === 'h2' || tag === 'h3' || tag === 'blockquote') {
      const hasChildBlocks = Array.from(el.children).some((c) =>
        ['p', 'div', 'ul', 'ol', 'h1', 'h2', 'h3'].includes(c.tagName.toLowerCase())
      );
      if (hasChildBlocks) {
        el.childNodes.forEach((child) => walkBlocks(child, listCtx));
        return;
      }
      const runs: TextRun[] = [];
      const blockStyle = { ...baseStyle };
      if (tag === 'h1') {
        blockStyle.bold = true;
        blockStyle.fontSize = Math.max(baseStyle.fontSize, 16);
      } else if (tag === 'h2') {
        blockStyle.bold = true;
        blockStyle.fontSize = Math.max(baseStyle.fontSize, 14);
      } else if (tag === 'h3') {
        blockStyle.bold = true;
      }
      walkRuns(el, blockStyle, runs);
      const rawAlign = el.style?.textAlign as ParagraphAlign | undefined;
      const align: ParagraphAlign =
        rawAlign === 'center' || rawAlign === 'right' || rawAlign === 'justify' ? rawAlign : 'left';
      pushRunsAsParagraphs(runs, align);
      return;
    }

    el.childNodes.forEach((child) => walkBlocks(child, listCtx));
  }

  doc.body.childNodes.forEach((child) => walkBlocks(child));
  if (paragraphs.length === 0) {
    const plain = (doc.body.textContent ?? '').trim();
    return plain.split(/\r?\n/).map((line) => createParagraph(line, baseStyle));
  }
  return paragraphs;
}
