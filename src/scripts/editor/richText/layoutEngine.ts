import type {
  MeasuredLine,
  MeasuredLineRun,
  RichParagraph,
  TextRunStyle,
} from '../model/types';
import { computeListMarkers } from './richTextModel';

export type TextMeasureFn = (text: string, style: TextRunStyle) => number;

interface StyledToken {
  text: string;
  isSpace: boolean;
  style: TextRunStyle;
  width: number;
}

/**
 * Default approximate width measurer for pure headless unit tests when no
 * real font buffer or canvas is supplied.
 */
export const approxMeasureText: TextMeasureFn = (text, style) => {
  const factor = style.bold ? 0.56 : 0.52;
  const effSize = style.subscript || style.superscript ? style.fontSize * 0.68 : style.fontSize;
  return text.length * effSize * factor;
};

function tokenizeRuns(
  runs: RichParagraph['runs'],
  measure: TextMeasureFn
): StyledToken[] {
  const tokens: StyledToken[] = [];
  for (const run of runs) {
    if (!run.text) continue;
    // Split keeping consecutive spaces and non-space words separate
    const parts = run.text.match(/\s+|\S+/g) ?? [];
    for (const part of parts) {
      const isSpace = /^\s+$/.test(part);
      const effectiveStyle: TextRunStyle =
        run.subscript || run.superscript
          ? { ...run, fontSize: Math.max(5, run.fontSize * 0.68) }
          : run;
      tokens.push({
        text: part,
        isSpace,
        style: run,
        width: measure(part, effectiveStyle),
      });
    }
  }
  return tokens;
}

function mergeMeasuredRuns(runs: MeasuredLineRun[]): MeasuredLineRun[] {
  const out: MeasuredLineRun[] = [];
  for (const r of runs) {
    if (!r.text) continue;
    const prev = out[out.length - 1];
    if (
      prev &&
      prev.style.fontFamily === r.style.fontFamily &&
      prev.style.fontSize === r.style.fontSize &&
      prev.style.bold === r.style.bold &&
      prev.style.italic === r.style.italic &&
      prev.style.underline === r.style.underline &&
      prev.style.strike === r.style.strike &&
      prev.style.color === r.style.color &&
      Boolean(prev.style.subscript) === Boolean(r.style.subscript) &&
      Boolean(prev.style.superscript) === Boolean(r.style.superscript) &&
      (prev.style.highlightColor ?? null) === (r.style.highlightColor ?? null)
    ) {
      prev.text += r.text;
      prev.width += r.width;
    } else {
      out.push({ ...r });
    }
  }
  return out;
}

function splitLongToken(
  token: StyledToken,
  availWidth: number,
  measure: TextMeasureFn
): StyledToken[] {
  const effStyle: TextRunStyle =
    token.style.subscript || token.style.superscript
      ? { ...token.style, fontSize: Math.max(5, token.style.fontSize * 0.68) }
      : token.style;
  const chars = Array.from(token.text);
  const chunks: StyledToken[] = [];
  let buf = '';
  let bufW = 0;

  for (const ch of chars) {
    const chW = measure(ch, effStyle);
    if (buf.length > 0 && bufW + chW > availWidth) {
      chunks.push({ text: buf, isSpace: token.isSpace, style: token.style, width: bufW });
      buf = ch;
      bufW = chW;
    } else {
      buf += ch;
      bufW += chW;
    }
  }
  if (buf.length > 0) {
    chunks.push({ text: buf, isSpace: token.isSpace, style: token.style, width: bufW });
  }
  return chunks;
}

export function layoutParagraphs(
  paragraphs: RichParagraph[],
  maxWidthPt: number,
  measure: TextMeasureFn = approxMeasureText,
  defaultFontSize = 12
): { lines: MeasuredLine[]; totalHeight: number } {
  const lines: MeasuredLine[] = [];
  const markers = computeListMarkers(paragraphs);
  let totalHeight = 0;

  for (const p of paragraphs) {
    const listIndent = p.list ? (p.list.level + 1) * 18 : 0;
    const baseIndentLeft = p.leftIndent + listIndent;
    const firstLineExtra = p.firstLineIndent;
    const indentRight = p.rightIndent;
    const marker = p.list ? markers.get(p.id) : undefined;

    const rawTokens = tokenizeRuns(p.runs, measure);

    // Empty paragraph still occupies one line
    if (rawTokens.length === 0) {
      const lineH = defaultFontSize * (p.lineSpacing || 1.15);
      lines.push({
        paragraphId: p.id,
        align: p.align,
        runs: [],
        ...(marker ? { listMarker: marker } : {}),
        indentLeft: baseIndentLeft + firstLineExtra,
        indentRight,
        lineHeight: lineH,
        fontSizeMax: defaultFontSize,
        spaceBefore: p.spaceBefore,
        spaceAfter: p.spaceAfter,
        isLastLineInParagraph: true,
      });
      totalHeight += p.spaceBefore + lineH + p.spaceAfter;
      continue;
    }

    const paraLines: Array<{ runs: MeasuredLineRun[]; fontSizeMax: number; isFirst: boolean }> = [];
    let currentRuns: MeasuredLineRun[] = [];
    let currentWidth = 0;
    let currentMaxFs = 0;

    const getAvailForLine = (isFirst: boolean) =>
      Math.max(16, maxWidthPt - (baseIndentLeft + (isFirst ? firstLineExtra : 0)) - indentRight);

    const flushLine = () => {
      paraLines.push({
        runs: mergeMeasuredRuns(currentRuns),
        fontSizeMax: currentMaxFs || defaultFontSize,
        isFirst: paraLines.length === 0,
      });
      currentRuns = [];
      currentWidth = 0;
      currentMaxFs = 0;
    };

    const queue = [...rawTokens];
    while (queue.length > 0) {
      const tok = queue.shift()!;
      const avail = getAvailForLine(paraLines.length === 0);

      if (tok.width > avail && !tok.isSpace) {
        if (currentRuns.length > 0) {
          flushLine();
        }
        const split = splitLongToken(tok, getAvailForLine(paraLines.length === 0), measure);
        queue.unshift(...split);
        continue;
      }

      if (currentRuns.length > 0 && currentWidth + tok.width > avail) {
        if (tok.isSpace) {
          // Wrap cleanly on whitespace without pushing trailing space onto overflowed line
          flushLine();
          continue;
        }
        flushLine();
      }

      currentRuns.push({ text: tok.text, style: tok.style, width: tok.width });
      currentWidth += tok.width;
      currentMaxFs = Math.max(currentMaxFs, tok.style.fontSize);
    }

    if (currentRuns.length > 0) {
      flushLine();
    }

    paraLines.forEach((pl, idx) => {
      const isFirst = idx === 0;
      const isLast = idx === paraLines.length - 1;
      const lineH = pl.fontSizeMax * (p.lineSpacing || 1.15);
      const sb = isFirst ? p.spaceBefore : 0;
      const sa = isLast ? p.spaceAfter : 0;

      lines.push({
        paragraphId: p.id,
        align: p.align,
        runs: pl.runs,
        ...(isFirst && marker ? { listMarker: marker } : {}),
        indentLeft: baseIndentLeft + (isFirst ? firstLineExtra : 0),
        indentRight,
        lineHeight: lineH,
        fontSizeMax: pl.fontSizeMax,
        spaceBefore: sb,
        spaceAfter: sa,
        isLastLineInParagraph: isLast,
      });

      totalHeight += sb + lineH + sa;
    });
  }

  return { lines, totalHeight };
}
