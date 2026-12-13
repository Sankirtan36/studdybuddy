import type { EditorDocument, Page, SourceFileMeta } from '../model/types';
import {
  createPageId,
  DEFAULT_A4_HEIGHT,
  DEFAULT_A4_WIDTH,
  deletePagesByIds,
  duplicatePageById,
  insertBlankPage,
  mergeSourceIntoDocument,
  reorderPagesByMove,
  rotatePagesByIds,
  syncDefaultSectionStart,
} from '../model/documentModel';

export interface Command {
  label: string;
  coalesceKey?: string;
  do(doc: EditorDocument): EditorDocument;
  undo(doc: EditorDocument): EditorDocument;
  mergeWith?(next: Command): Command | null;
}

export type StackListener = (state: {
  doc: EditorDocument;
  canUndo: boolean;
  canRedo: boolean;
  undoLabel: string | null;
  redoLabel: string | null;
}) => void;

export class CommandStack {
  private doc: EditorDocument;
  private undoStack: Array<{ cmd: Command; snapshot: EditorDocument }> = [];
  private redoStack: Array<{ cmd: Command; snapshot: EditorDocument }> = [];
  private listeners = new Set<StackListener>();
  private readonly maxHistory: number;
  private coalesceSealed = false;

  constructor(initialDoc: EditorDocument, maxHistory = 100) {
    this.doc = initialDoc;
    this.maxHistory = maxHistory;
  }

  sealCoalesce(): void {
    this.coalesceSealed = true;
  }

  getDocument(): EditorDocument {
    return this.doc;
  }

  canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  getUndoCount(): number {
    return this.undoStack.length;
  }

  getRedoCount(): number {
    return this.redoStack.length;
  }

  reset(newDoc: EditorDocument): void {
    this.doc = newDoc;
    this.undoStack = [];
    this.redoStack = [];
    this.emit();
  }

  execute(cmd: Command): EditorDocument {
    const prevSnapshot = this.doc;
    const nextDoc = cmd.do(prevSnapshot);
    this.doc = nextDoc;

    const top = this.undoStack[this.undoStack.length - 1];
    if (
      !this.coalesceSealed &&
      top &&
      cmd.coalesceKey &&
      top.cmd.coalesceKey === cmd.coalesceKey &&
      top.cmd.mergeWith
    ) {
      const merged = top.cmd.mergeWith(cmd);
      if (merged) {
        this.undoStack[this.undoStack.length - 1] = { cmd: merged, snapshot: top.snapshot };
        this.redoStack = [];
        this.emit();
        return nextDoc;
      }
    }

    this.coalesceSealed = false;
    this.undoStack.push({ cmd, snapshot: prevSnapshot });
    if (this.undoStack.length > this.maxHistory) {
      this.undoStack.shift();
    }
    this.redoStack = [];
    this.emit();
    return nextDoc;
  }

  undo(): EditorDocument | null {
    const entry = this.undoStack.pop();
    if (!entry) return null;
    const currentSnapshot = this.doc;
    this.doc = entry.cmd.undo(currentSnapshot);
    this.redoStack.push({ cmd: entry.cmd, snapshot: currentSnapshot });
    this.emit();
    return this.doc;
  }

  redo(): EditorDocument | null {
    const entry = this.redoStack.pop();
    if (!entry) return null;
    const prevSnapshot = this.doc;
    this.doc = entry.cmd.do(prevSnapshot);
    this.undoStack.push({ cmd: entry.cmd, snapshot: prevSnapshot });
    this.emit();
    return this.doc;
  }

  subscribe(listener: StackListener): () => void {
    this.listeners.add(listener);
    listener({
      doc: this.doc,
      canUndo: this.canUndo(),
      canRedo: this.canRedo(),
      undoLabel: this.undoStack[this.undoStack.length - 1]?.cmd.label ?? null,
      redoLabel: this.redoStack[this.redoStack.length - 1]?.cmd.label ?? null,
    });
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    const state = {
      doc: this.doc,
      canUndo: this.canUndo(),
      canRedo: this.canRedo(),
      undoLabel: this.undoStack[this.undoStack.length - 1]?.cmd.label ?? null,
      redoLabel: this.redoStack[this.redoStack.length - 1]?.cmd.label ?? null,
    };
    this.listeners.forEach((fn) => fn(state));
  }
}

export class AddBlankPageCommand implements Command {
  readonly label = 'Insert blank page';
  private readonly afterPageId?: string;
  private readonly newPage: Page;
  private prevSections: EditorDocument['sections'] | null = null;

  constructor(afterPageId?: string, width = DEFAULT_A4_WIDTH, height = DEFAULT_A4_HEIGHT) {
    this.afterPageId = afterPageId;
    this.newPage = {
      id: createPageId('blank'),
      source: { type: 'blank' },
      width,
      height,
      rotation: 0,
    };
  }

  do(doc: EditorDocument): EditorDocument {
    this.prevSections = doc.sections;
    const ref = this.afterPageId
      ? doc.pages.find((p) => p.id === this.afterPageId)
      : doc.pages[doc.pages.length - 1];
    const pageToInsert: Page = {
      ...this.newPage,
      width: ref?.width ?? this.newPage.width,
      height: ref?.height ?? this.newPage.height,
    };
    return insertBlankPage(doc, this.afterPageId, pageToInsert);
  }

  undo(doc: EditorDocument): EditorDocument {
    const pages = doc.pages.filter((p) => p.id !== this.newPage.id);
    return {
      ...doc,
      pages,
      sections: this.prevSections ?? doc.sections,
    };
  }
}

export class DeletePagesCommand implements Command {
  readonly label: string;
  private readonly pageIds: string[];
  private prevPages: Page[] | null = null;
  private prevSections: EditorDocument['sections'] | null = null;
  private prevObjects: EditorDocument['objects'] | null = null;

  constructor(pageIds: string[]) {
    this.pageIds = [...pageIds];
    this.label = pageIds.length > 1 ? `Delete ${pageIds.length} pages` : 'Delete page';
  }

  do(doc: EditorDocument): EditorDocument {
    this.prevPages = doc.pages;
    this.prevSections = doc.sections;
    this.prevObjects = doc.objects;
    return deletePagesByIds(doc, this.pageIds);
  }

  undo(doc: EditorDocument): EditorDocument {
    if (!this.prevPages) return doc;
    return {
      ...doc,
      pages: this.prevPages,
      sections: this.prevSections ?? doc.sections,
      objects: this.prevObjects ?? doc.objects,
    };
  }
}

export class DuplicatePageCommand implements Command {
  readonly label = 'Duplicate page';
  private readonly pageId: string;
  private readonly duplicateId: string;
  private prevSections: EditorDocument['sections'] | null = null;

  constructor(pageId: string) {
    this.pageId = pageId;
    this.duplicateId = createPageId('dup');
  }

  do(doc: EditorDocument): EditorDocument {
    this.prevSections = doc.sections;
    return duplicatePageById(doc, this.pageId, this.duplicateId);
  }

  undo(doc: EditorDocument): EditorDocument {
    const pages = doc.pages.filter((p) => p.id !== this.duplicateId);
    const objects = doc.objects.filter((o) => o.pageId !== this.duplicateId);
    return {
      ...doc,
      pages,
      sections: this.prevSections ?? doc.sections,
      objects,
    };
  }
}

export class ReorderPagesCommand implements Command {
  readonly label = 'Reorder pages';
  private readonly fromIndices: number[];
  private readonly toIndex: number;
  private prevPages: Page[] | null = null;
  private prevSections: EditorDocument['sections'] | null = null;

  constructor(fromIndices: number[], toIndex: number) {
    this.fromIndices = [...fromIndices];
    this.toIndex = toIndex;
  }

  do(doc: EditorDocument): EditorDocument {
    this.prevPages = doc.pages;
    this.prevSections = doc.sections;
    return reorderPagesByMove(doc, this.fromIndices, this.toIndex);
  }

  undo(doc: EditorDocument): EditorDocument {
    if (!this.prevPages) return doc;
    return {
      ...doc,
      pages: this.prevPages,
      sections: this.prevSections ?? doc.sections,
    };
  }
}

export class RotatePagesCommand implements Command {
  readonly label: string;
  private readonly pageIds: string[];
  private readonly delta: 90 | -90 | 180;

  constructor(pageIds: string[], delta: 90 | -90 | 180) {
    this.pageIds = [...pageIds];
    this.delta = delta;
    this.label = delta === 90 ? 'Rotate right 90°' : delta === -90 ? 'Rotate left 90°' : 'Rotate 180°';
  }

  do(doc: EditorDocument): EditorDocument {
    return rotatePagesByIds(doc, this.pageIds, this.delta);
  }

  undo(doc: EditorDocument): EditorDocument {
    const inverse: 90 | -90 | 180 = this.delta === 90 ? -90 : this.delta === -90 ? 90 : 180;
    return rotatePagesByIds(doc, this.pageIds, inverse);
  }
}

export class MergePdfCommand implements Command {
  readonly label: string;
  private readonly sourceMeta: SourceFileMeta;
  private readonly insertedPages: Page[];
  private readonly insertAfterPageId?: string;
  private prevSourceFiles: SourceFileMeta[] | null = null;
  private prevPages: Page[] | null = null;
  private prevSections: EditorDocument['sections'] | null = null;

  constructor(
    sourceMeta: SourceFileMeta,
    pageDimensions: Array<{ width: number; height: number; rotation: 0 | 90 | 180 | 270 }>,
    insertAfterPageId?: string
  ) {
    this.sourceMeta = sourceMeta;
    this.insertAfterPageId = insertAfterPageId;
    this.label = `Insert pages from ${sourceMeta.name}`;
    this.insertedPages = pageDimensions.map((dim, idx) => ({
      id: createPageId(`merge-${idx}`),
      source: { type: 'pdf', fileId: sourceMeta.id, pageIndex: idx },
      width: dim.width || DEFAULT_A4_WIDTH,
      height: dim.height || DEFAULT_A4_HEIGHT,
      rotation: dim.rotation,
    }));
  }

  do(doc: EditorDocument): EditorDocument {
    this.prevSourceFiles = doc.sourceFiles;
    this.prevPages = doc.pages;
    this.prevSections = doc.sections;
    return mergeSourceIntoDocument(doc, this.sourceMeta, this.insertedPages, this.insertAfterPageId);
  }

  undo(doc: EditorDocument): EditorDocument {
    if (!this.prevPages || !this.prevSourceFiles) return doc;
    return syncDefaultSectionStart({
      ...doc,
      sourceFiles: this.prevSourceFiles,
      pages: this.prevPages,
      sections: this.prevSections ?? doc.sections,
    });
  }
}
