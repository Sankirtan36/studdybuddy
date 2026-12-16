import type {
  EditorDocument,
  HFBlock,
  HFContent,
  HeaderFooterConfig,
  NumberingConfig,
  PageMargins,
  Section,
  TextRunStyle,
} from './types';

export const DEFAULT_MARGINS: PageMargins = {
  top: 72,
  bottom: 72,
  left: 72,
  right: 72,
};

export const DEFAULT_HF_DISTANCE = 36; // 0.5 in from edge

export const DEFAULT_TEXT_STYLE: TextRunStyle = {
  fontFamily: 'Times New Roman',
  fontSize: 10,
  bold: false,
  italic: false,
  underline: false,
  strike: false,
  color: '#373B46',
};

export function createSectionId(seed?: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `sec-${crypto.randomUUID().slice(0, 8)}`;
  }
  return `sec-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}${seed ? `-${seed}` : ''}`;
}

export function createEmptyHFContent(): HFContent {
  return { left: [], center: [], right: [] };
}

export function cloneHFBlock(block: HFBlock): HFBlock {
  if (block.type === 'text') {
    return {
      type: 'text',
      runs: block.runs.map((r) => ({ ...r })),
    };
  }
  if (block.type === 'field') {
    return {
      type: 'field',
      field: block.field,
      ...(block.format !== undefined ? { format: block.format } : {}),
      ...(block.style ? { style: { ...block.style } } : {}),
    };
  }
  return { ...block };
}

export function cloneHFContent(content: HFContent): HFContent {
  return {
    left: content.left.map(cloneHFBlock),
    center: content.center.map(cloneHFBlock),
    right: content.right.map(cloneHFBlock),
  };
}

export function cloneHeaderFooterConfig(cfg: HeaderFooterConfig): HeaderFooterConfig {
  return {
    linkToPrevious: cfg.linkToPrevious,
    differentFirstPage: cfg.differentFirstPage,
    differentOddEven: cfg.differentOddEven,
    distanceFromEdge: cfg.distanceFromEdge,
    content: {
      default: cloneHFContent(cfg.content.default),
      ...(cfg.content.first ? { first: cloneHFContent(cfg.content.first) } : {}),
      ...(cfg.content.odd ? { odd: cloneHFContent(cfg.content.odd) } : {}),
      ...(cfg.content.even ? { even: cloneHFContent(cfg.content.even) } : {}),
    },
  };
}

export function createDefaultHeaderFooterConfig(linkToPrevious = false): HeaderFooterConfig {
  return {
    linkToPrevious,
    differentFirstPage: false,
    differentOddEven: false,
    distanceFromEdge: DEFAULT_HF_DISTANCE,
    content: {
      default: createEmptyHFContent(),
    },
  };
}

export function createDefaultNumberingConfig(): NumberingConfig {
  return {
    enabled: false,
    position: 'footer',
    align: 'center',
    format: 'decimal',
    startAt: 1,
    continueFromPrevious: false,
    hideOnFirstPage: false,
    textTemplate: '{page}',
  };
}

export function createDefaultSection(startPageId: string, id = 'sec-default'): Section {
  return {
    id,
    startPageId,
    header: createDefaultHeaderFooterConfig(false),
    footer: createDefaultHeaderFooterConfig(false),
    numbering: createDefaultNumberingConfig(),
  };
}

export function cloneSection(sec: Section): Section {
  return {
    id: sec.id,
    startPageId: sec.startPageId,
    ...(sec.pageSize ? { pageSize: { ...sec.pageSize } } : {}),
    ...(sec.orientation ? { orientation: sec.orientation } : {}),
    ...(sec.margins ? { margins: { ...sec.margins } } : {}),
    header: cloneHeaderFooterConfig(sec.header),
    footer: cloneHeaderFooterConfig(sec.footer),
    numbering: { ...sec.numbering },
  };
}

/**
 * Section rules:
 * 1. There is always at least one section; the first section starts at pages[0].id.
 * 2. A section start is a marker on a page (`startPageId`). When pages are reordered,
 *    the marker travels with its page, and sections are ordered by page index.
 * 3. If a section's startPageId was deleted, that section merges into the previous one
 *    (i.e. dropped), or if it was the first section, the new first page becomes section 0's start.
 * 4. Duplicate startPageIds are deduplicated (keeping the earliest section in the array).
 */
export function reconcileSections(doc: EditorDocument): EditorDocument {
  if (doc.pages.length === 0) return doc;

  const pageIndexMap = new Map<string, number>();
  doc.pages.forEach((p, idx) => pageIndexMap.set(p.id, idx));
  const firstPageId = doc.pages[0].id;

  if (!doc.sections || doc.sections.length === 0) {
    return {
      ...doc,
      sections: [createDefaultSection(firstPageId)],
    };
  }

  // Keep sections whose startPageId still exists, plus ensure section[0] survives if its page was deleted
  const surviving: Array<{ sec: Section; pageIdx: number }> = [];
  const seenPageIds = new Set<string>();

  for (let i = 0; i < doc.sections.length; i++) {
    const rawSec = doc.sections[i];
    const idx = pageIndexMap.get(rawSec.startPageId);

    if (idx !== undefined) {
      if (!seenPageIds.has(rawSec.startPageId)) {
        seenPageIds.add(rawSec.startPageId);
        surviving.push({ sec: rawSec, pageIdx: idx });
      }
    } else if (i === 0) {
      // First section's start page was deleted: attach first section to the new first page
      // unless another section already starts on the new first page.
      surviving.push({
        sec: { ...rawSec, startPageId: firstPageId },
        pageIdx: 0,
      });
      seenPageIds.add(firstPageId);
    }
    // Otherwise: non-first section's startPageId was deleted -> merges into previous section (dropped).
  }

  if (surviving.length === 0) {
    return {
      ...doc,
      sections: [createDefaultSection(firstPageId)],
    };
  }

  // Sort sections by their page index in doc.pages
  surviving.sort((a, b) => a.pageIdx - b.pageIdx);

  // Ensure the very first section always starts on page 0
  if (surviving[0].pageIdx !== 0) {
    surviving[0] = {
      sec: { ...surviving[0].sec, startPageId: firstPageId },
      pageIdx: 0,
    };
  }

  // Ensure section 0 never has linkToPrevious = true
  const normalized = surviving.map(({ sec }, idx) => {
    if (idx === 0) {
      return {
        ...sec,
        header: { ...sec.header, linkToPrevious: false },
        footer: { ...sec.footer, linkToPrevious: false },
      };
    }
    return sec;
  });

  return {
    ...doc,
    sections: normalized,
  };
}

export interface PageSectionInfo {
  section: Section;
  sectionIndex: number;
  sectionPageIndex: number; // 0-based index of this page inside its section
  sectionPageCount: number; // total pages in this section
  isFirstInSection: boolean;
  isSectionStart: boolean;
}

/**
 * Computes which section every page belongs to, plus 0-based index & count within that section.
 */
export function getPageSectionMap(doc: EditorDocument): Map<string, PageSectionInfo> {
  const result = new Map<string, PageSectionInfo>();
  if (doc.pages.length === 0) return result;

  const reconciled = reconcileSections(doc);
  const startIdToSecIdx = new Map<string, number>();
  reconciled.sections.forEach((sec, idx) => startIdToSecIdx.set(sec.startPageId, idx));

  // Group pages by section
  const groups: Array<{ section: Section; sectionIndex: number; pageIds: string[] }> = [];
  let currentSecIdx = 0;

  for (const page of reconciled.pages) {
    const markerIdx = startIdToSecIdx.get(page.id);
    if (markerIdx !== undefined) {
      currentSecIdx = markerIdx;
    }
    let group = groups.find((g) => g.sectionIndex === currentSecIdx);
    if (!group) {
      group = {
        section: reconciled.sections[currentSecIdx],
        sectionIndex: currentSecIdx,
        pageIds: [],
      };
      groups.push(group);
    }
    group.pageIds.push(page.id);
  }

  for (const group of groups) {
    const count = group.pageIds.length;
    group.pageIds.forEach((pageId, idx) => {
      result.set(pageId, {
        section: group.section,
        sectionIndex: group.sectionIndex,
        sectionPageIndex: idx,
        sectionPageCount: count,
        isFirstInSection: idx === 0,
        isSectionStart: idx === 0 && group.sectionIndex > 0,
      });
    });
  }

  return result;
}

/**
 * Inserts a new section break starting at `pageId`.
 * The new section inherits the containing section's settings with `linkToPrevious = true`.
 */
export function insertSectionBreakAtPage(
  doc: EditorDocument,
  pageId: string,
  newSectionId?: string
): EditorDocument {
  const reconciled = reconcileSections(doc);
  const pageIdx = reconciled.pages.findIndex((p) => p.id === pageId);
  if (pageIdx <= 0) {
    throw new Error('Cannot insert a section break before the first page.');
  }
  if (reconciled.sections.some((s) => s.startPageId === pageId)) {
    throw new Error('A section already starts at this page.');
  }

  const map = getPageSectionMap(reconciled);
  const info = map.get(pageId);
  if (!info) {
    throw new Error('Selected page not found.');
  }

  const prevSec = info.section;
  const newSection: Section = {
    id: newSectionId ?? createSectionId(),
    startPageId: pageId,
    ...(prevSec.pageSize ? { pageSize: { ...prevSec.pageSize } } : {}),
    ...(prevSec.orientation ? { orientation: prevSec.orientation } : {}),
    ...(prevSec.margins ? { margins: { ...prevSec.margins } } : {}),
    header: {
      ...cloneHeaderFooterConfig(prevSec.header),
      linkToPrevious: true,
    },
    footer: {
      ...cloneHeaderFooterConfig(prevSec.footer),
      linkToPrevious: true,
    },
    numbering: { ...prevSec.numbering },
  };

  return reconcileSections({
    ...reconciled,
    sections: [...reconciled.sections, newSection],
  });
}

/**
 * Removes a section break by merging the section into the previous section.
 */
export function removeSectionBreakById(doc: EditorDocument, sectionId: string): EditorDocument {
  const reconciled = reconcileSections(doc);
  const idx = reconciled.sections.findIndex((s) => s.id === sectionId);
  if (idx <= 0) {
    throw new Error('Cannot remove the first section.');
  }
  const nextSections = reconciled.sections.filter((s) => s.id !== sectionId);
  return reconcileSections({
    ...reconciled,
    sections: nextSections,
  });
}
