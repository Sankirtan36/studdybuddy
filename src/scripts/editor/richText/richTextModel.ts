import type {
  ListBulletStyle,
  ListNumberStyle,
  ParagraphAlign,
  ParagraphListConfig,
  RichParagraph,
  TextRun,
  TextRunStyle,
} from '../model/types';
import { formatPageNumber } from '../model/numbering';

export function createParagraphId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `para-${crypto.randomUUID().slice(0, 8)}`;
  }
  return `para-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

export function stylesEqual(a: TextRunStyle, b: TextRunStyle): boolean {
  return (
    a.fontFamily === b.fontFamily &&
    a.fontSize === b.fontSize &&
    a.bold === b.bold &&
    a.italic === b.italic &&
    a.underline === b.underline &&
    a.strike === b.strike &&
    a.color === b.color &&
    Boolean(a.subscript) === Boolean(b.subscript) &&
    Boolean(a.superscript) === Boolean(b.superscript) &&
    (a.highlightColor ?? null) === (b.highlightColor ?? null)
  );
}

export function normalizeRuns(runs: TextRun[]): TextRun[] {
  const out: TextRun[] = [];
  for (const run of runs) {
    if (run.text.length === 0) continue;
    const prev = out[out.length - 1];
    if (prev && stylesEqual(prev, run)) {
      prev.text += run.text;
    } else {
      out.push({ ...run });
    }
  }
  return out;
}

export function createParagraph(
  text: string,
  style: TextRunStyle,
  overrides: Partial<Omit<RichParagraph, 'id' | 'runs'>> = {}
): RichParagraph {
  return {
    id: createParagraphId(),
    runs: text.length > 0 ? [{ ...style, text }] : [],
    align: overrides.align ?? 'left',
    lineSpacing: overrides.lineSpacing ?? 1.15,
    spaceBefore: overrides.spaceBefore ?? 0,
    spaceAfter: overrides.spaceAfter ?? 4,
    leftIndent: overrides.leftIndent ?? 0,
    rightIndent: overrides.rightIndent ?? 0,
    firstLineIndent: overrides.firstLineIndent ?? 0,
    ...(overrides.list ? { list: { ...overrides.list } } : {}),
  };
}

export function cloneParagraphs(paragraphs: RichParagraph[]): RichParagraph[] {
  return paragraphs.map((p) => ({
    ...p,
    runs: p.runs.map((r) => ({ ...r })),
    ...(p.list ? { list: { ...p.list } } : {}),
  }));
}

export function getParagraphText(p: RichParagraph): string {
  return p.runs.map((r) => r.text).join('');
}

export function getPlainText(paragraphs: RichParagraph[]): string {
  return paragraphs.map(getParagraphText).join('\n');
}

export function isRichTextEmpty(paragraphs: RichParagraph[]): boolean {
  return paragraphs.every((p) => p.runs.every((r) => r.text.trim().length === 0));
}

function splitParagraphRunsAt(
  runs: TextRun[],
  localStart: number,
  localEnd: number,
  transform: (run: TextRun) => TextRun
): TextRun[] {
  const out: TextRun[] = [];
  let cursor = 0;

  for (const run of runs) {
    const len = run.text.length;
    const rStart = cursor;
    const rEnd = cursor + len;
    cursor = rEnd;

    if (rEnd <= localStart || rStart >= localEnd) {
      out.push({ ...run });
      continue;
    }

    const sliceStart = Math.max(0, localStart - rStart);
    const sliceEnd = Math.min(len, localEnd - rStart);

    if (sliceStart > 0) {
      out.push({ ...run, text: run.text.slice(0, sliceStart) });
    }
    if (sliceEnd > sliceStart) {
      out.push(transform({ ...run, text: run.text.slice(sliceStart, sliceEnd) }));
    }
    if (sliceEnd < len) {
      out.push({ ...run, text: run.text.slice(sliceEnd) });
    }
  }

  return normalizeRuns(out);
}

/**
 * Applies a partial TextRunStyle patch to the character range [startOffset, endOffset]
 * across paragraphs (where `\n` between paragraphs counts as 1 char).
 */
export function applyStyleToRange(
  paragraphs: RichParagraph[],
  startOffset: number,
  endOffset: number,
  patch: Partial<TextRunStyle>
): RichParagraph[] {
  const s = Math.max(0, Math.min(startOffset, endOffset));
  const e = Math.max(0, Math.max(startOffset, endOffset));
  if (s === e) return cloneParagraphs(paragraphs);

  let globalCursor = 0;
  return paragraphs.map((p, idx) => {
    const pTextLen = getParagraphText(p).length;
    const pStart = globalCursor;
    const pEnd = pStart + pTextLen;
    globalCursor = pEnd + (idx < paragraphs.length - 1 ? 1 : 0);

    if (pEnd <= s || pStart >= e) {
      return { ...p, runs: p.runs.map((r) => ({ ...r })) };
    }

    const localStart = Math.max(0, s - pStart);
    const localEnd = Math.min(pTextLen, e - pStart);
    const nextRuns = splitParagraphRunsAt(p.runs, localStart, localEnd, (run) => {
      const merged: TextRun = { ...run, ...patch };
      // Subscript and superscript are mutually exclusive
      if (patch.subscript) merged.superscript = false;
      if (patch.superscript) merged.subscript = false;
      return merged;
    });

    return { ...p, runs: nextRuns };
  });
}

export function clearFormattingInRange(
  paragraphs: RichParagraph[],
  startOffset: number,
  endOffset: number,
  defaultStyle: TextRunStyle
): RichParagraph[] {
  return applyStyleToRange(paragraphs, startOffset, endOffset, { ...defaultStyle });
}

export function changeCaseInRange(
  paragraphs: RichParagraph[],
  startOffset: number,
  endOffset: number,
  mode: 'upper' | 'lower' | 'title'
): RichParagraph[] {
  const s = Math.max(0, Math.min(startOffset, endOffset));
  const e = Math.max(0, Math.max(startOffset, endOffset));
  if (s === e) return cloneParagraphs(paragraphs);

  const transformText = (txt: string): string => {
    if (mode === 'upper') return txt.toUpperCase();
    if (mode === 'lower') return txt.toLowerCase();
    return txt.replace(/\b\w+/g, (w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase());
  };

  let globalCursor = 0;
  return paragraphs.map((p, idx) => {
    const pTextLen = getParagraphText(p).length;
    const pStart = globalCursor;
    const pEnd = pStart + pTextLen;
    globalCursor = pEnd + (idx < paragraphs.length - 1 ? 1 : 0);

    if (pEnd <= s || pStart >= e) {
      return { ...p, runs: p.runs.map((r) => ({ ...r })) };
    }

    const localStart = Math.max(0, s - pStart);
    const localEnd = Math.min(pTextLen, e - pStart);
    const nextRuns = splitParagraphRunsAt(p.runs, localStart, localEnd, (run) => ({
      ...run,
      text: transformText(run.text),
    }));
    return { ...p, runs: nextRuns };
  });
}

export interface SelectionFormatState {
  style: TextRunStyle;
  mixed: Partial<Record<keyof TextRunStyle, boolean>>;
  align: ParagraphAlign;
  mixedAlign: boolean;
  listType: 'bullet' | 'number' | null;
}

export function detectSelectionFormatState(
  paragraphs: RichParagraph[],
  startOffset: number,
  endOffset: number,
  fallbackStyle: TextRunStyle
): SelectionFormatState {
  const s = Math.max(0, Math.min(startOffset, endOffset));
  const e = Math.max(0, Math.max(startOffset, endOffset));

  const matchedRuns: TextRun[] = [];
  const matchedAligns = new Set<ParagraphAlign>();
  let listType: 'bullet' | 'number' | null = null;
  let globalCursor = 0;

  for (let idx = 0; idx < paragraphs.length; idx++) {
    const p = paragraphs[idx];
    const pLen = getParagraphText(p).length;
    const pStart = globalCursor;
    const pEnd = pStart + pLen;
    globalCursor = pEnd + (idx < paragraphs.length - 1 ? 1 : 0);

    const overlaps = s === e ? s >= pStart && s <= pEnd : pEnd > s && pStart < e;
    if (!overlaps) continue;

    matchedAligns.add(p.align);
    if (p.list) listType = p.list.type;

    let runCursor = pStart;
    for (const run of p.runs) {
      const rStart = runCursor;
      const rEnd = runCursor + run.text.length;
      runCursor = rEnd;

      if (s === e) {
        if (s >= rStart && s <= rEnd) {
          matchedRuns.push(run);
        }
      } else if (rEnd > s && rStart < e) {
        matchedRuns.push(run);
      }
    }
  }

  const first = matchedRuns[0] ?? fallbackStyle;
  const mixed: Partial<Record<keyof TextRunStyle, boolean>> = {};
  const keys: Array<keyof TextRunStyle> = [
    'fontFamily',
    'fontSize',
    'bold',
    'italic',
    'underline',
    'strike',
    'color',
    'subscript',
    'superscript',
    'highlightColor',
  ];

  for (const k of keys) {
    const baseVal = first[k] ?? null;
    for (let i = 1; i < matchedRuns.length; i++) {
      if ((matchedRuns[i][k] ?? null) !== baseVal) {
        mixed[k] = true;
        break;
      }
    }
  }

  return {
    style: { ...first },
    mixed,
    align: matchedAligns.values().next().value ?? 'left',
    mixedAlign: matchedAligns.size > 1,
    listType,
  };
}

const BULLET_CHARS: Record<ListBulletStyle, string> = {
  disc: '•',
  circle: '◦',
  square: '▪',
};

/**
 * Computes rendered list markers for each paragraph, supporting nested levels (0..4)
 * and restarting numbering after a non-list paragraph break.
 */
export function computeListMarkers(paragraphs: RichParagraph[]): Map<string, string> {
  const markers = new Map<string, string>();
  const levelCounters = new Map<number, number>();

  for (const p of paragraphs) {
    if (!p.list) {
      // Non-list paragraph resets all active list counters
      levelCounters.clear();
      continue;
    }

    const level = Math.max(0, Math.min(4, p.list.level));
    if (p.list.type === 'bullet') {
      const bulletStyle = (p.list.style as ListBulletStyle) || 'disc';
      markers.set(p.id, BULLET_CHARS[bulletStyle] ?? '•');
    } else {
      // Clear deeper level counters when returning to a shallower level
      for (const k of Array.from(levelCounters.keys())) {
        if (k > level) levelCounters.delete(k);
      }
      const prev = levelCounters.get(level);
      const next = prev === undefined ? (p.list.startAt ?? 1) : prev + 1;
      levelCounters.set(level, next);

      const numStyle = (p.list.style as ListNumberStyle) || 'decimal';
      const fmt =
        numStyle === 'lowerAlpha'
          ? 'lowerAlpha'
          : numStyle === 'lowerRoman'
            ? 'lowerRoman'
            : 'decimal';
      markers.set(p.id, `${formatPageNumber(next, fmt)}.`);
    }
  }

  return markers;
}

export function changeParagraphIndent(
  paragraphs: RichParagraph[],
  deltaPt: number,
  targetIds?: Set<string>
): RichParagraph[] {
  return paragraphs.map((p) => {
    if (targetIds && !targetIds.has(p.id)) return p;
    if (p.list) {
      const nextLevel = Math.max(0, Math.min(4, p.list.level + (deltaPt > 0 ? 1 : -1)));
      return { ...p, list: { ...p.list, level: nextLevel } };
    }
    const nextIndent = Math.max(0, Math.min(216, p.leftIndent + deltaPt));
    return { ...p, leftIndent: nextIndent };
  });
}

export interface StylePreset {
  name: 'Normal' | 'Title' | 'Heading 1' | 'Heading 2' | 'Heading 3' | 'Caption' | 'Code';
  stylePatch: Partial<TextRunStyle>;
  paragraphPatch: Partial<Pick<RichParagraph, 'spaceBefore' | 'spaceAfter' | 'lineSpacing' | 'align'>>;
}

export const STYLE_PRESETS: StylePreset[] = [
  {
    name: 'Normal',
    stylePatch: { fontFamily: 'Times New Roman', fontSize: 12, bold: false, italic: false, color: '#111827' },
    paragraphPatch: { spaceBefore: 0, spaceAfter: 4, lineSpacing: 1.15 },
  },
  {
    name: 'Title',
    stylePatch: { fontFamily: 'Times New Roman', fontSize: 22, bold: true, italic: false, color: '#111827' },
    paragraphPatch: { spaceBefore: 0, spaceAfter: 8, lineSpacing: 1.15, align: 'center' },
  },
  {
    name: 'Heading 1',
    stylePatch: { fontFamily: 'Times New Roman', fontSize: 16, bold: true, italic: false, color: '#1E293B' },
    paragraphPatch: { spaceBefore: 10, spaceAfter: 4, lineSpacing: 1.15 },
  },
  {
    name: 'Heading 2',
    stylePatch: { fontFamily: 'Times New Roman', fontSize: 14, bold: true, italic: false, color: '#334155' },
    paragraphPatch: { spaceBefore: 8, spaceAfter: 3, lineSpacing: 1.15 },
  },
  {
    name: 'Heading 3',
    stylePatch: { fontFamily: 'Times New Roman', fontSize: 12, bold: true, italic: true, color: '#334155' },
    paragraphPatch: { spaceBefore: 6, spaceAfter: 2, lineSpacing: 1.15 },
  },
  {
    name: 'Caption',
    stylePatch: { fontFamily: 'Times New Roman', fontSize: 10, bold: false, italic: true, color: '#475569' },
    paragraphPatch: { spaceBefore: 2, spaceAfter: 6, lineSpacing: 1.15, align: 'center' },
  },
  {
    name: 'Code',
    stylePatch: { fontFamily: 'Courier New', fontSize: 10, bold: false, italic: false, color: '#111827' },
    paragraphPatch: { spaceBefore: 4, spaceAfter: 4, lineSpacing: 1.15, align: 'left' },
  },
];

export function applyParagraphPreset(
  paragraphs: RichParagraph[],
  preset: StylePreset,
  targetIds?: Set<string>
): RichParagraph[] {
  return paragraphs.map((p) => {
    if (targetIds && !targetIds.has(p.id)) return p;
    return {
      ...p,
      ...preset.paragraphPatch,
      runs: p.runs.map((r) => ({ ...r, ...preset.stylePatch })),
    };
  });
}
