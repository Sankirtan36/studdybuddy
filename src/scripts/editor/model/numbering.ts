import type { EditorDocument, NumberingFormat } from './types';
import { getPageSectionMap, reconcileSections } from './sections';

export interface ResolvedPageNumber {
  /** Final formatted number string for display, or null if numbering is disabled or hidden on first page. */
  displayNumber: string | null;
  /** Formatted number even if hidden on first page (null only when numbering is disabled). */
  formattedNumber: string | null;
  /** Numeric value for this page (0 when numbering is disabled). */
  rawNumber: number;
  /** 0-based index of the page inside its section. */
  sectionPageIndex: number;
  /** Total pages in this page's section. */
  sectionPageCount: number;
}

const ROMAN_NUMERALS: Array<[number, string]> = [
  [1000, 'M'],
  [900, 'CM'],
  [500, 'D'],
  [400, 'CD'],
  [100, 'C'],
  [90, 'XC'],
  [50, 'L'],
  [40, 'XL'],
  [10, 'X'],
  [9, 'IX'],
  [5, 'V'],
  [4, 'IV'],
  [1, 'I'],
];

/**
 * Formats a positive integer using Word-compatible numbering formats.
 * Values <= 0 (or > 3999 for Roman) safely fall back to decimal.
 */
export function formatPageNumber(value: number, format: NumberingFormat): string {
  const n = Math.trunc(value);
  if (format === 'decimal' || n <= 0) {
    return String(n);
  }

  if (format === 'upperRoman' || format === 'lowerRoman') {
    if (n > 3999) {
      return String(n);
    }
    let rem = n;
    let out = '';
    for (const [val, sym] of ROMAN_NUMERALS) {
      while (rem >= val) {
        out += sym;
        rem -= val;
      }
    }
    return format === 'lowerRoman' ? out.toLowerCase() : out;
  }

  // Bijective base-26: 1 -> A, 26 -> Z, 27 -> AA, 28 -> AB ...
  let rem = n;
  let alpha = '';
  while (rem > 0) {
    rem -= 1;
    const ch = String.fromCharCode(65 + (rem % 26));
    alpha = ch + alpha;
    rem = Math.floor(rem / 26);
  }
  return format === 'lowerAlpha' ? alpha.toLowerCase() : alpha;
}

/**
 * Computes resolved page numbers for every page in the document.
 *
 * Rules:
 * - Page numbers are never stored per page; they are always computed from sections.
 * - A section with `numbering.enabled === false` shows nothing and does NOT consume numbers,
 *   so a subsequent section with `continueFromPrevious === true` continues from the last numbered page.
 * - `hideOnFirstPage` hides only the first page of that section, while still consuming that number.
 */
export function resolveNumbering(doc: EditorDocument): Map<string, ResolvedPageNumber> {
  const result = new Map<string, ResolvedPageNumber>();
  const reconciled = reconcileSections(doc);
  if (reconciled.pages.length === 0) return result;

  const pageSectionMap = getPageSectionMap(reconciled);

  let lastNumberedValue = 0;
  let hasNumberedPage = false;

  // Group pages in order by section
  let currentSectionId: string | null = null;
  let currentRaw = 0;

  for (const page of reconciled.pages) {
    const info = pageSectionMap.get(page.id);
    if (!info) continue;

    const { section, sectionPageIndex, sectionPageCount } = info;
    const cfg = section.numbering;

    if (section.id !== currentSectionId) {
      currentSectionId = section.id;
      if (cfg.enabled) {
        if (cfg.continueFromPrevious && hasNumberedPage) {
          currentRaw = lastNumberedValue;
        } else {
          currentRaw = cfg.startAt - 1;
        }
      }
    }

    if (!cfg.enabled) {
      result.set(page.id, {
        displayNumber: null,
        formattedNumber: null,
        rawNumber: 0,
        sectionPageIndex,
        sectionPageCount,
      });
      continue;
    }

    currentRaw += 1;
    lastNumberedValue = currentRaw;
    hasNumberedPage = true;

    const formatted = formatPageNumber(currentRaw, cfg.format);
    const hidden = cfg.hideOnFirstPage && sectionPageIndex === 0;

    result.set(page.id, {
      displayNumber: hidden ? null : formatted,
      formattedNumber: formatted,
      rawNumber: currentRaw,
      sectionPageIndex,
      sectionPageCount,
    });
  }

  return result;
}
