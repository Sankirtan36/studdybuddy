import type {
  EditorDocument,
  HFBlock,
  HFContent,
  HFFieldType,
  HFVariant,
  HFZoneName,
  HeaderFooterConfig,
  Page,
  PageMargins,
  Section,
  TextRun,
} from './types';
import {
  DEFAULT_MARGINS,
  DEFAULT_TEXT_STYLE,
  createEmptyHFContent,
  getPageSectionMap,
  reconcileSections,
} from './sections';
import { resolveNumbering, type ResolvedPageNumber } from './numbering';

export type HFKind = 'header' | 'footer';

export interface ResolvedHFDetails {
  content: HFContent;
  variant: HFVariant;
  sourceSectionIndex: number;
  sourceSectionId: string;
  isLinked: boolean;
  distanceFromEdge: number;
  config: HeaderFooterConfig;
}

export function isHFContentEmpty(content: HFContent | null | undefined): boolean {
  if (!content) return true;
  return (
    content.left.length === 0 &&
    content.center.length === 0 &&
    content.right.length === 0
  );
}

/**
 * Determines which variant (first, odd, even, default) applies to a page.
 * Odd/even is based on the 1-based page index WITHIN the section (matching Word).
 */
export function getHFVariantForPage(
  cfg: HeaderFooterConfig,
  sectionPageIndex: number
): HFVariant {
  if (cfg.differentFirstPage && sectionPageIndex === 0) {
    return 'first';
  }
  if (cfg.differentOddEven) {
    const oneBasedInSection = sectionPageIndex + 1;
    return oneBasedInSection % 2 === 1 ? 'odd' : 'even';
  }
  return 'default';
}

/**
 * Walks the `linkToPrevious` chain backward to find the effective HeaderFooterConfig
 * and the section that owns it.
 */
export function getEffectiveHFConfig(
  sections: Section[],
  sectionIndex: number,
  kind: HFKind
): { config: HeaderFooterConfig; sourceSectionIndex: number; sourceSectionId: string; isLinked: boolean } {
  let idx = Math.max(0, Math.min(sectionIndex, sections.length - 1));
  const startIdx = idx;

  while (idx > 0 && sections[idx][kind].linkToPrevious) {
    idx -= 1;
  }

  const owner = sections[idx];
  return {
    config: owner[kind],
    sourceSectionIndex: idx,
    sourceSectionId: owner.id,
    isLinked: startIdx > 0 && sections[startIdx][kind].linkToPrevious,
  };
}

/**
 * Resolves full header/footer metadata + content for a page, including linkToPrevious,
 * differentFirstPage (empty first-page does NOT fall back to default), and section-based odd/even.
 */
export function resolveHeaderFooterDetails(
  doc: EditorDocument,
  pageId: string,
  kind: HFKind
): ResolvedHFDetails | null {
  const reconciled = reconcileSections(doc);
  const pageSectionMap = getPageSectionMap(reconciled);
  const info = pageSectionMap.get(pageId);
  if (!info) return null;

  const effective = getEffectiveHFConfig(reconciled.sections, info.sectionIndex, kind);
  const cfg = effective.config;
  const variant = getHFVariantForPage(cfg, info.sectionPageIndex);

  let rawContent: HFContent;
  if (variant === 'first') {
    // Word behavior: if first-page variant is empty/undefined, show nothing; do NOT fall back to default
    rawContent = cfg.content.first ?? createEmptyHFContent();
  } else if (variant === 'odd') {
    rawContent = cfg.content.odd ?? createEmptyHFContent();
  } else if (variant === 'even') {
    rawContent = cfg.content.even ?? createEmptyHFContent();
  } else {
    rawContent = cfg.content.default;
  }

  return {
    content: rawContent,
    variant,
    sourceSectionIndex: effective.sourceSectionIndex,
    sourceSectionId: effective.sourceSectionId,
    isLinked: effective.isLinked,
    distanceFromEdge: cfg.distanceFromEdge,
    config: cfg,
  };
}

/**
 * Pure header/footer resolver: returns HFContent to render for the page, or null if nothing should show.
 */
export function resolveHeaderFooter(
  doc: EditorDocument,
  pageId: string,
  kind: HFKind
): HFContent | null {
  const details = resolveHeaderFooterDetails(doc, pageId, kind);
  if (!details || isHFContentEmpty(details.content)) {
    return null;
  }
  return details.content;
}

export function formatDateValue(date: Date, format = 'DD/MM/YYYY'): string {
  const dd = String(date.getDate()).padStart(2, '0');
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const yyyy = String(date.getFullYear());

  if (format === 'YYYY-MM-DD') return `${yyyy}-${mm}-${dd}`;
  if (format === 'MM/DD/YYYY') return `${mm}/${dd}/${yyyy}`;
  return `${dd}/${mm}/${yyyy}`;
}

export interface FieldExpansionContext {
  displayNumber: string | null;
  totalPages: number;
  sectionPages: number;
  now?: Date;
}

export function expandFieldValue(
  field: HFFieldType,
  ctx: FieldExpansionContext,
  format?: string
): string {
  switch (field) {
    case 'page':
      return ctx.displayNumber ?? '';
    case 'pages':
      return String(ctx.totalPages);
    case 'sectionPages':
      return String(ctx.sectionPages);
    case 'date':
      return formatDateValue(ctx.now ?? new Date(), format);
    default:
      return '';
  }
}

export function expandTemplateText(template: string, ctx: FieldExpansionContext): string {
  return template
    .replace(/\{page\}/g, ctx.displayNumber ?? '')
    .replace(/\{pages\}/g, String(ctx.totalPages))
    .replace(/\{sectionPages\}/g, String(ctx.sectionPages))
    .replace(/\{date\}/g, formatDateValue(ctx.now ?? new Date()));
}

export interface RenderedZoneContent {
  lines: HFBlock[][];
  zoneCollision: boolean;
}

export interface EffectivePageHF {
  zones: Record<HFZoneName, RenderedZoneContent>;
  hasZoneCollision: boolean;
  estimatedHeight: number;
}

/**
 * Estimates the vertical height (in pt) of a list of HFBlock lines.
 */
export function estimateZoneHeight(lines: HFBlock[][]): number {
  if (lines.length === 0) return 0;
  let total = 0;
  for (const line of lines) {
    let lineH = 14;
    for (const block of line) {
      if (block.type === 'image') {
        lineH = Math.max(lineH, block.height + 2);
      } else if (block.type === 'text') {
        for (const run of block.runs) {
          lineH = Math.max(lineH, run.fontSize * 1.35);
        }
      } else if (block.type === 'field') {
        const fs = block.style?.fontSize ?? DEFAULT_TEXT_STYLE.fontSize;
        lineH = Math.max(lineH, fs * 1.35);
      }
    }
    total += lineH;
  }
  return total;
}

/**
 * Combines resolved header/footer content with the section's Page Numbering config.
 * If both user content and a page number target the same zone, they are stacked on
 * separate lines and `hasZoneCollision` is set true so they never overlap.
 */
export function buildEffectiveZoneContent(
  doc: EditorDocument,
  pageId: string,
  kind: HFKind,
  resolvedNum?: ResolvedPageNumber,
  totalPages?: number
): EffectivePageHF {
  const reconciled = reconcileSections(doc);
  const pageSectionMap = getPageSectionMap(reconciled);
  const info = pageSectionMap.get(pageId);
  const numMap = resolvedNum ? null : resolveNumbering(reconciled);
  const numInfo = resolvedNum ?? numMap?.get(pageId);
  const baseContent = resolveHeaderFooter(reconciled, pageId, kind) ?? createEmptyHFContent();

  const zones: Record<HFZoneName, RenderedZoneContent> = {
    left: { lines: baseContent.left.length > 0 ? [baseContent.left] : [], zoneCollision: false },
    center: { lines: baseContent.center.length > 0 ? [baseContent.center] : [], zoneCollision: false },
    right: { lines: baseContent.right.length > 0 ? [baseContent.right] : [], zoneCollision: false },
  };

  let hasZoneCollision = false;

  if (info && numInfo && info.section.numbering.enabled && info.section.numbering.position === kind) {
    if (numInfo.displayNumber !== null) {
      const ctx: FieldExpansionContext = {
        displayNumber: numInfo.displayNumber,
        totalPages: totalPages ?? reconciled.pages.length,
        sectionPages: numInfo.sectionPageCount,
      };
      const text = expandTemplateText(info.section.numbering.textTemplate || '{page}', ctx);
      const numRun: TextRun = {
        ...DEFAULT_TEXT_STYLE,
        text,
      };
      const numBlock: HFBlock = { type: 'text', runs: [numRun] };
      const targetZone = info.section.numbering.align;

      if (zones[targetZone].lines.length > 0) {
        zones[targetZone].zoneCollision = true;
        hasZoneCollision = true;
      }
      zones[targetZone].lines.push([numBlock]);
    }
  }

  const estimatedHeight = Math.max(
    estimateZoneHeight(zones.left.lines),
    estimateZoneHeight(zones.center.lines),
    estimateZoneHeight(zones.right.lines)
  );

  return { zones, hasZoneCollision, estimatedHeight };
}

export interface HeaderFooterLayoutBox {
  visualWidth: number;
  visualHeight: number;
  margins: PageMargins;
  headerTopY: number;      // from visual top edge
  headerMaxBottomY: number;
  footerBottomY: number;   // from visual bottom edge
  footerMinTopY: number;   // from visual top edge
  contentLeftX: number;
  contentWidth: number;
  zoneWidth: number;
  headerOverlapsBody: boolean;
  footerOverlapsBody: boolean;
}

export function getVisualPageDimensions(page: Page): { width: number; height: number } {
  if (page.rotation === 90 || page.rotation === 270) {
    return { width: page.height, height: page.width };
  }
  return { width: page.width, height: page.height };
}

/**
 * Shared layout calculation used by BOTH preview rendering and pdf-lib export.
 * Never reflows body content; flags overlap if header/footer height + distanceFromEdge > margin.
 */
export function computeHeaderFooterLayout(
  doc: EditorDocument,
  page: Page,
  section: Section,
  headerEstimatedHeight = 0,
  footerEstimatedHeight = 0
): HeaderFooterLayoutBox {
  const { width: visualWidth, height: visualHeight } = getVisualPageDimensions(page);
  const margins: PageMargins = section.margins ?? doc.defaultMargins ?? DEFAULT_MARGINS;
  const headerDist = section.header.distanceFromEdge;
  const footerDist = section.footer.distanceFromEdge;
  const contentLeftX = margins.left;
  const contentWidth = Math.max(72, visualWidth - margins.left - margins.right);

  const headerOverlapsBody =
    headerEstimatedHeight > 0 && headerDist + headerEstimatedHeight > margins.top;
  const footerOverlapsBody =
    footerEstimatedHeight > 0 && footerDist + footerEstimatedHeight > margins.bottom;

  return {
    visualWidth,
    visualHeight,
    margins,
    headerTopY: headerDist,
    headerMaxBottomY: margins.top,
    footerBottomY: footerDist,
    footerMinTopY: visualHeight - margins.bottom,
    contentLeftX,
    contentWidth,
    zoneWidth: contentWidth / 3,
    headerOverlapsBody,
    footerOverlapsBody,
  };
}
