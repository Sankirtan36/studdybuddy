import type {
  EditorDocument,
  ObjectItem,
  Page,
  PageRotation,
  Section,
  SourceFileMeta,
  TextRunStyle,
} from './types';
import {
  DEFAULT_MARGINS,
  createDefaultHeaderFooterConfig,
  createDefaultNumberingConfig,
  createDefaultSection,
  reconcileSections,
} from './sections';

export const CURRENT_DOC_VERSION = 3;
export const DEFAULT_A4_WIDTH = 595.28;
export const DEFAULT_A4_HEIGHT = 841.89;

export const DEFAULT_DOCUMENT_TEXT_STYLE: TextRunStyle = {
  fontFamily: 'Times New Roman',
  fontSize: 12,
  bold: false,
  italic: false,
  underline: false,
  strike: false,
  color: '#111827',
  subscript: false,
  superscript: false,
  highlightColor: null,
};

export function createObjectId(prefix = 'obj'): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID().slice(0, 8)}`;
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

export function cloneObjectItem(obj: ObjectItem, newPageId?: string, newId?: string): ObjectItem {
  const cloned = JSON.parse(JSON.stringify(obj)) as ObjectItem;
  if (newPageId) cloned.pageId = newPageId;
  if (newId) cloned.id = newId;
  return cloned;
}

export function createPageId(seed?: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `pg-${crypto.randomUUID()}`;
  }
  return `pg-${Date.now()}-${Math.random().toString(36).slice(2, 9)}${seed ? `-${seed}` : ''}`;
}

export function createEmptyDocument(title = 'Untitled Document.pdf'): EditorDocument {
  const firstPage: Page = {
    id: createPageId('init'),
    source: { type: 'blank' },
    width: DEFAULT_A4_WIDTH,
    height: DEFAULT_A4_HEIGHT,
    rotation: 0,
  };
  return {
    version: CURRENT_DOC_VERSION,
    id: `doc-${Date.now()}`,
    title,
    sourceFiles: [],
    assets: {},
    uploadedFonts: {},
    defaultMargins: { ...DEFAULT_MARGINS },
    defaultTextStyle: { ...DEFAULT_DOCUMENT_TEXT_STYLE },
    pages: [firstPage],
    sections: [createDefaultSection(firstPage.id)],
    objects: [],
  };
}

export function createDocumentFromSource(
  sourceMeta: SourceFileMeta,
  pageDimensions: Array<{ width: number; height: number; rotation: PageRotation }>
): EditorDocument {
  const pages: Page[] = pageDimensions.map((dim, idx) => ({
    id: createPageId(String(idx)),
    source: { type: 'pdf', fileId: sourceMeta.id, pageIndex: idx },
    width: dim.width || DEFAULT_A4_WIDTH,
    height: dim.height || DEFAULT_A4_HEIGHT,
    rotation: dim.rotation,
  }));

  const firstPageId = pages[0]?.id || '';
  return {
    version: CURRENT_DOC_VERSION,
    id: `doc-${Date.now()}`,
    title: sourceMeta.name,
    sourceFiles: [sourceMeta],
    assets: {},
    uploadedFonts: {},
    defaultMargins: { ...DEFAULT_MARGINS },
    defaultTextStyle: { ...DEFAULT_DOCUMENT_TEXT_STYLE },
    pages,
    sections: firstPageId ? [createDefaultSection(firstPageId)] : [],
    objects: [],
  };
}

export function normalizeRotation(deg: number): PageRotation {
  const mod = ((deg % 360) + 360) % 360;
  if (mod === 90 || mod === 180 || mod === 270) return mod;
  return 0;
}

export function syncDefaultSectionStart(doc: EditorDocument): EditorDocument {
  return reconcileSections(doc);
}

/**
 * Migrates a Phase 1 (unversioned or v1) EditorDocument to Phase 2 (v2).
 * Ensures every section has complete header, footer, and numbering configs,
 * and initializes `assets` and `defaultMargins`.
 */
export function migrateDocument(raw: Partial<EditorDocument> & { id: string; title: string; pages: Page[] }): EditorDocument {
  const firstPageId = raw.pages[0]?.id ?? '';
  const rawSections = Array.isArray(raw.sections) ? raw.sections : [];

  const migratedSections: Section[] =
    rawSections.length > 0
      ? rawSections.map((sec, idx) => {
          const partial = sec as Partial<Section>;
          return {
            id: partial.id || `sec-${idx}`,
            startPageId: partial.startPageId || firstPageId,
            ...(partial.pageSize ? { pageSize: { ...partial.pageSize } } : {}),
            ...(partial.orientation ? { orientation: partial.orientation } : {}),
            ...(partial.margins ? { margins: { ...partial.margins } } : {}),
            header: partial.header
              ? {
                  ...createDefaultHeaderFooterConfig(idx > 0 ? Boolean(partial.header.linkToPrevious) : false),
                  ...partial.header,
                  content: {
                    default: partial.header.content?.default ?? { left: [], center: [], right: [] },
                    ...(partial.header.content?.first ? { first: partial.header.content.first } : {}),
                    ...(partial.header.content?.odd ? { odd: partial.header.content.odd } : {}),
                    ...(partial.header.content?.even ? { even: partial.header.content.even } : {}),
                  },
                }
              : createDefaultHeaderFooterConfig(false),
            footer: partial.footer
              ? {
                  ...createDefaultHeaderFooterConfig(idx > 0 ? Boolean(partial.footer.linkToPrevious) : false),
                  ...partial.footer,
                  content: {
                    default: partial.footer.content?.default ?? { left: [], center: [], right: [] },
                    ...(partial.footer.content?.first ? { first: partial.footer.content.first } : {}),
                    ...(partial.footer.content?.odd ? { odd: partial.footer.content.odd } : {}),
                    ...(partial.footer.content?.even ? { even: partial.footer.content.even } : {}),
                  },
                }
              : createDefaultHeaderFooterConfig(false),
            numbering: partial.numbering
              ? { ...createDefaultNumberingConfig(), ...partial.numbering }
              : createDefaultNumberingConfig(),
          };
        })
      : firstPageId
        ? [createDefaultSection(firstPageId)]
        : [];

  const validObjects = Array.isArray(raw.objects)
    ? (raw.objects as ObjectItem[]).filter(
        (o) => o && typeof o.id === 'string' && typeof o.pageId === 'string' && typeof o.type === 'string'
      )
    : [];

  return reconcileSections({
    version: CURRENT_DOC_VERSION,
    id: raw.id,
    title: raw.title,
    sourceFiles: Array.isArray(raw.sourceFiles) ? raw.sourceFiles : [],
    assets: raw.assets ?? {},
    uploadedFonts: raw.uploadedFonts ?? {},
    defaultMargins: raw.defaultMargins ? { ...DEFAULT_MARGINS, ...raw.defaultMargins } : { ...DEFAULT_MARGINS },
    defaultTextStyle: raw.defaultTextStyle
      ? { ...DEFAULT_DOCUMENT_TEXT_STYLE, ...raw.defaultTextStyle }
      : { ...DEFAULT_DOCUMENT_TEXT_STYLE },
    pages: raw.pages,
    sections: migratedSections,
    objects: validObjects,
  });
}

export function insertBlankPage(
  doc: EditorDocument,
  afterPageId?: string,
  newPage?: Page
): EditorDocument {
  const targetIdx = afterPageId ? doc.pages.findIndex((p) => p.id === afterPageId) : doc.pages.length - 1;
  const refPage = targetIdx >= 0 ? doc.pages[targetIdx] : doc.pages[doc.pages.length - 1];
  const pageToInsert: Page = newPage ?? {
    id: createPageId('blank'),
    source: { type: 'blank' },
    width: refPage?.width ?? DEFAULT_A4_WIDTH,
    height: refPage?.height ?? DEFAULT_A4_HEIGHT,
    rotation: 0,
  };

  const insertAt = targetIdx >= 0 ? targetIdx + 1 : doc.pages.length;
  const pages = [...doc.pages.slice(0, insertAt), pageToInsert, ...doc.pages.slice(insertAt)];
  return syncDefaultSectionStart({ ...doc, pages });
}

export function deletePagesByIds(doc: EditorDocument, pageIds: string[]): EditorDocument {
  const removeSet = new Set(pageIds);
  const remaining = doc.pages.filter((p) => !removeSet.has(p.id));
  if (remaining.length === 0) {
    throw new Error('Cannot delete every page. At least one page must remain.');
  }
  const remainingObjects = doc.objects.filter((o) => !removeSet.has(o.pageId));
  return syncDefaultSectionStart({ ...doc, pages: remaining, objects: remainingObjects });
}

export function duplicatePageById(
  doc: EditorDocument,
  pageId: string,
  duplicateId?: string
): EditorDocument {
  const idx = doc.pages.findIndex((p) => p.id === pageId);
  if (idx === -1) return doc;
  const orig = doc.pages[idx];
  const newPageId = duplicateId ?? createPageId('dup');
  const copy: Page = {
    ...orig,
    source: orig.source.type === 'pdf' ? { ...orig.source } : { type: 'blank' },
    id: newPageId,
  };
  const pages = [...doc.pages.slice(0, idx + 1), copy, ...doc.pages.slice(idx + 1)];
  const duplicatedObjects = doc.objects
    .filter((o) => o.pageId === pageId)
    .map((o) => cloneObjectItem(o, newPageId, createObjectId(o.type)));
  return syncDefaultSectionStart({
    ...doc,
    pages,
    objects: [...doc.objects, ...duplicatedObjects],
  });
}

export function rotatePagesByIds(
  doc: EditorDocument,
  pageIds: string[],
  deltaDegrees: 90 | -90 | 180
): EditorDocument {
  const targetSet = new Set(pageIds);
  const pages = doc.pages.map((p) =>
    targetSet.has(p.id) ? { ...p, rotation: normalizeRotation(p.rotation + deltaDegrees) } : p
  );
  return { ...doc, pages };
}

export function reorderPagesByMove(
  doc: EditorDocument,
  fromIndices: number[],
  toIndex: number
): EditorDocument {
  if (fromIndices.length === 0) return doc;
  const validIndices = Array.from(new Set(fromIndices))
    .filter((i) => i >= 0 && i < doc.pages.length)
    .sort((a, b) => a - b);
  if (validIndices.length === 0) return doc;

  const moveSet = new Set(validIndices);
  const moving = validIndices.map((i) => doc.pages[i]);
  const staying = doc.pages.filter((_, i) => !moveSet.has(i));

  const clampedTarget = Math.max(0, Math.min(toIndex, staying.length));
  const pages = [...staying.slice(0, clampedTarget), ...moving, ...staying.slice(clampedTarget)];
  return syncDefaultSectionStart({ ...doc, pages });
}

export function mergeSourceIntoDocument(
  doc: EditorDocument,
  sourceMeta: SourceFileMeta,
  insertedPages: Page[],
  insertAfterPageId?: string
): EditorDocument {
  const hasSource = doc.sourceFiles.some((sf) => sf.id === sourceMeta.id);
  const sourceFiles = hasSource ? doc.sourceFiles : [...doc.sourceFiles, sourceMeta];
  const targetIdx = insertAfterPageId
    ? doc.pages.findIndex((p) => p.id === insertAfterPageId)
    : doc.pages.length - 1;
  const insertAt = targetIdx >= 0 ? targetIdx + 1 : doc.pages.length;
  const pages = [...doc.pages.slice(0, insertAt), ...insertedPages, ...doc.pages.slice(insertAt)];
  return syncDefaultSectionStart({ ...doc, sourceFiles, pages });
}
