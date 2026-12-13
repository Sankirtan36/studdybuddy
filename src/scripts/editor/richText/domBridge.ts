import type {
  MeasuredLine,
  MeasuredLineRun,
  ParagraphAlign,
  RichParagraph,
  TextRun,
  TextRunStyle,
} from '../model/types';
import { getCssFontFamily } from '../fonts/wordFontMap';
import {
  computeListMarkers,
  createParagraph,
  createParagraphId,
  getParagraphText,
  normalizeRuns,
} from './richTextModel';
import { layoutParagraphs } from './layoutEngine';

function applyRunCss(span: HTMLElement, run: TextRunStyle, scale: number): void {
  span.style.fontFamily = getCssFontFamily(run.fontFamily);
  const effSize = run.subscript || run.superscript ? run.fontSize * 0.68 : run.fontSize;
  span.style.fontSize = `${Math.max(5, effSize * scale)}px`;
  span.style.fontWeight = run.bold ? '700' : '400';
  span.style.fontStyle = run.italic ? 'italic' : 'normal';
  const dec: string[] = [];
  if (run.underline) dec.push('underline');
  if (run.strike) dec.push('line-through');
  span.style.textDecoration = dec.length > 0 ? dec.join(' ') : 'none';
  span.style.color = run.color;
  span.style.backgroundColor = run.highlightColor ? run.highlightColor : 'transparent';
  if (run.subscript) {
    span.style.verticalAlign = 'sub';
  } else if (run.superscript) {
    span.style.verticalAlign = 'super';
  } else {
    span.style.verticalAlign = 'baseline';
  }
  span.dataset.rtFont = run.fontFamily;
  span.dataset.rtSize = String(run.fontSize);
  span.dataset.rtBold = run.bold ? '1' : '0';
  span.dataset.rtItalic = run.italic ? '1' : '0';
  span.dataset.rtUnderline = run.underline ? '1' : '0';
  span.dataset.rtStrike = run.strike ? '1' : '0';
  span.dataset.rtColor = run.color;
  span.dataset.rtSub = run.subscript ? '1' : '0';
  span.dataset.rtSup = run.superscript ? '1' : '0';
  if (run.highlightColor) span.dataset.rtHighlight = run.highlightColor;
}

export function renderParagraphsToDom(
  container: HTMLElement,
  paragraphs: RichParagraph[],
  scale: number,
  defaultStyle: TextRunStyle
): void {
  container.innerHTML = '';
  const markers = computeListMarkers(paragraphs);
  const listToRender = paragraphs.length > 0 ? paragraphs : [createParagraph('', defaultStyle)];

  for (const p of listToRender) {
    const pEl = document.createElement('div');
    pEl.dataset.paraId = p.id;
    pEl.style.textAlign = p.align;
    pEl.style.lineHeight = String(p.lineSpacing || 1.15);
    pEl.style.marginTop = `${p.spaceBefore * scale}px`;
    pEl.style.marginBottom = `${p.spaceAfter * scale}px`;
    const listIndent = p.list ? (p.list.level + 1) * 18 : 0;
    pEl.style.paddingLeft = `${(p.leftIndent + listIndent) * scale}px`;
    pEl.style.paddingRight = `${p.rightIndent * scale}px`;
    pEl.style.textIndent = `${p.firstLineIndent * scale}px`;
    pEl.style.minHeight = `${defaultStyle.fontSize * (p.lineSpacing || 1.15) * scale}px`;
    pEl.style.wordBreak = 'break-word';
    pEl.style.whiteSpace = 'pre-wrap';

    if (p.list) {
      pEl.dataset.listType = p.list.type;
      pEl.dataset.listStyle = p.list.style;
      pEl.dataset.listLevel = String(p.list.level);
      const marker = markers.get(p.id);
      if (marker) {
        const markerEl = document.createElement('span');
        markerEl.contentEditable = 'false';
        markerEl.dataset.listMarker = '1';
        markerEl.className = 'inline-block select-none mr-1.5';
        markerEl.style.fontFamily = getCssFontFamily(defaultStyle.fontFamily);
        markerEl.style.fontSize = `${defaultStyle.fontSize * scale}px`;
        markerEl.style.color = defaultStyle.color;
        markerEl.textContent = marker;
        pEl.appendChild(markerEl);
      }
    }

    if (p.runs.length === 0) {
      const br = document.createElement('br');
      pEl.appendChild(br);
    } else {
      for (const run of p.runs) {
        const span = document.createElement('span');
        applyRunCss(span, run, scale);
        span.textContent = run.text;
        pEl.appendChild(span);
      }
    }

    container.appendChild(pEl);
  }
}

function readStyleFromNode(el: HTMLElement | null, fallback: TextRunStyle): TextRunStyle {
  if (!el) return { ...fallback };
  const ds = el.dataset;
  if (ds.rtFont) {
    return {
      fontFamily: ds.rtFont,
      fontSize: parseFloat(ds.rtSize || '') || fallback.fontSize,
      bold: ds.rtBold === '1',
      italic: ds.rtItalic === '1',
      underline: ds.rtUnderline === '1',
      strike: ds.rtStrike === '1',
      color: ds.rtColor || fallback.color,
      subscript: ds.rtSub === '1',
      superscript: ds.rtSup === '1',
      highlightColor: ds.rtHighlight || null,
    };
  }
  const tag = el.tagName.toLowerCase();
  return {
    ...fallback,
    bold: fallback.bold || tag === 'b' || tag === 'strong',
    italic: fallback.italic || tag === 'i' || tag === 'em',
    underline: fallback.underline || tag === 'u',
    strike: fallback.strike || tag === 's' || tag === 'strike',
    subscript: fallback.subscript || tag === 'sub',
    superscript: fallback.superscript || tag === 'sup',
  };
}

export function extractParagraphsFromDom(
  container: HTMLElement,
  existing: RichParagraph[],
  defaultStyle: TextRunStyle
): RichParagraph[] {
  const existingMap = new Map(existing.map((p) => [p.id, p]));
  const result: RichParagraph[] = [];

  const children = Array.from(container.childNodes);
  if (children.length === 0) {
    return [createParagraph('', defaultStyle)];
  }

  const collectRuns = (node: Node, inherited: TextRunStyle, out: TextRun[]): void => {
    if (node.nodeType === Node.TEXT_NODE) {
      const txt = node.textContent ?? '';
      if (txt.length > 0) {
        out.push({ ...inherited, text: txt });
      }
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as HTMLElement;
    if (el.dataset.listMarker === '1') return;
    if (el.tagName.toLowerCase() === 'br') return;
    const nextStyle = readStyleFromNode(el, inherited);
    el.childNodes.forEach((c) => collectRuns(c, nextStyle, out));
  };

  for (const child of children) {
    if (child.nodeType === Node.TEXT_NODE) {
      const txt = child.textContent ?? '';
      if (txt.length > 0) {
        result.push(createParagraph(txt, defaultStyle));
      }
      continue;
    }
    if (child.nodeType !== Node.ELEMENT_NODE) continue;
    const pEl = child as HTMLElement;
    const prev = pEl.dataset.paraId ? existingMap.get(pEl.dataset.paraId) : undefined;
    const runs: TextRun[] = [];
    collectRuns(pEl, defaultStyle, runs);

    const align = (pEl.style.textAlign as ParagraphAlign) || prev?.align || 'left';
    const list = prev?.list
      ? { ...prev.list }
      : pEl.dataset.listType
        ? {
            type: pEl.dataset.listType as 'bullet' | 'number',
            style: (pEl.dataset.listStyle as 'disc' | 'decimal') || 'disc',
            level: parseInt(pEl.dataset.listLevel || '0', 10) || 0,
          }
        : undefined;

    result.push({
      id: prev?.id ?? createParagraphId(),
      runs: normalizeRuns(runs),
      align,
      lineSpacing: prev?.lineSpacing ?? 1.15,
      spaceBefore: prev?.spaceBefore ?? 0,
      spaceAfter: prev?.spaceAfter ?? 4,
      leftIndent: prev?.leftIndent ?? 0,
      rightIndent: prev?.rightIndent ?? 0,
      firstLineIndent: prev?.firstLineIndent ?? 0,
      ...(list ? { list } : {}),
    });
  }

  return result.length > 0 ? result : [createParagraph('', defaultStyle)];
}

export function getDomSelectionOffsets(container: HTMLElement): { start: number; end: number } | null {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return null;
  const range = sel.getRangeAt(0);
  if (!container.contains(range.startContainer) || !container.contains(range.endContainer)) {
    return null;
  }

  const measureOffset = (targetNode: Node, targetOffset: number): number => {
    let total = 0;
    const paraEls = Array.from(container.children) as HTMLElement[];
    for (let i = 0; i < paraEls.length; i++) {
      const pEl = paraEls[i];
      if (i > 0) total += 1; // newline between paragraphs
      const walker = document.createTreeWalker(pEl, NodeFilter.SHOW_TEXT);
      let current = walker.nextNode();
      while (current) {
        const parentEl = current.parentElement;
        if (parentEl?.dataset.listMarker === '1') {
          current = walker.nextNode();
          continue;
        }
        if (current === targetNode) {
          return total + targetOffset;
        }
        total += (current.textContent ?? '').length;
        current = walker.nextNode();
      }
      if (pEl === targetNode) {
        return total;
      }
    }
    return total;
  };

  const a = measureOffset(range.startContainer, range.startOffset);
  const b = measureOffset(range.endContainer, range.endOffset);
  return { start: Math.min(a, b), end: Math.max(a, b) };
}

export function restoreDomSelectionOffsets(
  container: HTMLElement,
  startOffset: number,
  endOffset: number
): void {
  const findPoint = (offset: number): { node: Node; offset: number } | null => {
    let remaining = offset;
    const paraEls = Array.from(container.children) as HTMLElement[];
    for (let i = 0; i < paraEls.length; i++) {
      const pEl = paraEls[i];
      if (i > 0) {
        if (remaining === 0) return { node: pEl, offset: 0 };
        remaining -= 1;
      }
      const walker = document.createTreeWalker(pEl, NodeFilter.SHOW_TEXT);
      let current = walker.nextNode();
      while (current) {
        if (current.parentElement?.dataset.listMarker === '1') {
          current = walker.nextNode();
          continue;
        }
        const len = (current.textContent ?? '').length;
        if (remaining <= len) {
          return { node: current, offset: remaining };
        }
        remaining -= len;
        current = walker.nextNode();
      }
      if (remaining === 0) {
        return { node: pEl, offset: pEl.childNodes.length };
      }
    }
    return null;
  };

  const startPt = findPoint(startOffset);
  const endPt = findPoint(endOffset);
  if (!startPt || !endPt) return;

  const sel = window.getSelection();
  if (!sel) return;
  const range = document.createRange();
  range.setStart(startPt.node, startPt.offset);
  range.setEnd(endPt.node, endPt.offset);
  sel.removeAllRanges();
  sel.addRange(range);
}

/**
 * Measures visual line breaks from the live contenteditable DOM using Range.getClientRects()
 * so exported lines match what the student sees in preview.
 */
export function measureDomLineBreaks(
  container: HTMLElement,
  paragraphs: RichParagraph[],
  scale: number
): MeasuredLine[] {
  const lines: MeasuredLine[] = [];
  const markers = computeListMarkers(paragraphs);
  const paraEls = Array.from(container.children) as HTMLElement[];

  for (let pIdx = 0; pIdx < paragraphs.length; pIdx++) {
    const p = paragraphs[pIdx];
    const pEl = paraEls[pIdx];
    const listIndent = p.list ? (p.list.level + 1) * 18 : 0;
    const indentLeft = p.leftIndent + listIndent;
    const marker = p.list ? markers.get(p.id) : undefined;

    if (!pEl || p.runs.length === 0) {
      const fs = p.runs[0]?.fontSize ?? 12;
      lines.push({
        paragraphId: p.id,
        align: p.align,
        runs: [],
        ...(marker ? { listMarker: marker } : {}),
        indentLeft: indentLeft + p.firstLineIndent,
        indentRight: p.rightIndent,
        lineHeight: fs * (p.lineSpacing || 1.15),
        fontSizeMax: fs,
        spaceBefore: p.spaceBefore,
        spaceAfter: p.spaceAfter,
        isLastLineInParagraph: true,
      });
      continue;
    }

    // Walk characters in each span and group by DOM visual line top (within 2px tolerance)
    const visualLines: Array<{ runs: MeasuredLineRun[]; fontSizeMax: number }> = [];
    let currentLineTop: number | null = null;
    let currentRuns: MeasuredLineRun[] = [];
    let currentMaxFs = 0;

    const spans = Array.from(pEl.querySelectorAll<HTMLElement>('span:not([data-list-marker])'));
    const hasPlainText = getParagraphText(p).length > 0;
    if (hasPlainText && spans.length !== p.runs.length) {
      const containerWidthPt = Math.max(60, (container.clientWidth || 300) / Math.max(0.1, scale));
      const fallback = layoutParagraphs([p], containerWidthPt);
      lines.push(...fallback.lines);
      continue;
    }

    const range = document.createRange();

    for (let rIdx = 0; rIdx < p.runs.length; rIdx++) {
      const run = p.runs[rIdx];
      const span = spans[rIdx];
      const textNode = span?.firstChild;
      if (!textNode || textNode.nodeType !== Node.TEXT_NODE) {
        continue;
      }
      const txt = textNode.textContent ?? '';
      let segStart = 0;

      for (let i = 0; i < txt.length; i++) {
        range.setStart(textNode, i);
        range.setEnd(textNode, i + 1);
        const rects = range.getClientRects();
        const rect = rects[0];
        if (!rect) continue;

        if (currentLineTop === null) {
          currentLineTop = rect.top;
        } else if (Math.abs(rect.top - currentLineTop) > Math.max(3, (run.fontSize * scale) * 0.4)) {
          // Flush segStart..i on previous line
          if (i > segStart) {
            range.setStart(textNode, segStart);
            range.setEnd(textNode, i);
            const segRect = range.getBoundingClientRect();
            currentRuns.push({
              text: txt.slice(segStart, i),
              style: run,
              width: segRect.width / Math.max(0.1, scale),
            });
            currentMaxFs = Math.max(currentMaxFs, run.fontSize);
          }
          visualLines.push({ runs: currentRuns, fontSizeMax: currentMaxFs || run.fontSize });
          currentRuns = [];
          currentMaxFs = 0;
          currentLineTop = rect.top;
          segStart = i;
        }
      }

      if (txt.length > segStart) {
        range.setStart(textNode, segStart);
        range.setEnd(textNode, txt.length);
        const segRect = range.getBoundingClientRect();
        currentRuns.push({
          text: txt.slice(segStart),
          style: run,
          width: segRect.width / Math.max(0.1, scale),
        });
        currentMaxFs = Math.max(currentMaxFs, run.fontSize);
      }
    }

    if (currentRuns.length > 0) {
      visualLines.push({ runs: currentRuns, fontSizeMax: currentMaxFs || 12 });
    }

    if (visualLines.length === 0) {
      visualLines.push({ runs: [], fontSizeMax: 12 });
    }

    visualLines.forEach((vl, idx) => {
      const isFirst = idx === 0;
      const isLast = idx === visualLines.length - 1;
      lines.push({
        paragraphId: p.id,
        align: p.align,
        runs: vl.runs,
        ...(isFirst && marker ? { listMarker: marker } : {}),
        indentLeft: indentLeft + (isFirst ? p.firstLineIndent : 0),
        indentRight: p.rightIndent,
        lineHeight: vl.fontSizeMax * (p.lineSpacing || 1.15),
        fontSizeMax: vl.fontSizeMax,
        spaceBefore: isFirst ? p.spaceBefore : 0,
        spaceAfter: isLast ? p.spaceAfter : 0,
        isLastLineInParagraph: isLast,
      });
    });
  }

  return lines;
}
