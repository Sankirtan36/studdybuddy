import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { EditorDocument } from './model/types';
import { createDocumentFromSource, createEmptyDocument } from './model/documentModel';
import {
  AddBlankPageCommand,
  CommandStack,
  DeletePagesCommand,
  DuplicatePageCommand,
  MergePdfCommand,
  ReorderPagesCommand,
  RotatePagesCommand,
} from './commands/commandStack';
import {
  loadPdfSourceFromBuffer,
  PdfLoadError,
  validatePdfFile,
} from './render/pdfSourceLoader';
import { PdfViewer } from './render/pdfViewer';
import { ThumbnailSidebar } from './render/thumbnailSidebar';
import { downloadPdfBytes, runPdfExport } from './export/exporter';
import {
  createDebouncedAutosave,
  discardSavedEditorSession,
  getSavedEditorSession,
  loadImageAssetBlobs,
  loadSourceBlobs,
  loadUploadedFontBlobs,
} from './storage/autosave';
import { initHeaderFooterController, type HFControllerHandle } from './hfController';
import { initObjectController } from './objectController';
import { registerUploadedFontInBrowser } from './fonts/fontManager';

function getById<T extends HTMLElement>(id: string): T | null {
  return document.getElementById(id) as T | null;
}

let editorInitialized = false;

export async function initPdfEditor(): Promise<void> {
  if (editorInitialized) return;
  editorInitialized = true;
  const titleEl = getById<HTMLElement>('editor-doc-title');
  const undoBtn = getById<HTMLButtonElement>('editor-undo-btn');
  const redoBtn = getById<HTMLButtonElement>('editor-redo-btn');
  const openBtn = getById<HTMLButtonElement>('editor-open-btn');
  const mergeBtn = getById<HTMLButtonElement>('editor-merge-btn');
  const exportOpenBtn = getById<HTMLButtonElement>('editor-export-open-btn');
  const fullscreenBtn = getById<HTMLButtonElement>('editor-fullscreen-btn');
  const fullscreenLabel = getById<HTMLElement>('editor-fullscreen-label');
  const ribbonCollapseBtn = getById<HTMLButtonElement>('editor-ribbon-collapse-btn');
  const ribbonCollapseIcon = getById<HTMLElement>('editor-ribbon-collapse-icon');
  const ribbonBodyWrap = getById<HTMLElement>('ribbon-body-wrap');
  const firstRunHintEl = getById<HTMLElement>('editor-first-run-hint');
  const splitOpenBtn = getById<HTMLButtonElement>('editor-split-open-btn');
  const discardBtn = getById<HTMLButtonElement>('editor-discard-btn');

  const openFileInput = getById<HTMLInputElement>('editor-open-input');
  const mergeFileInput = getById<HTMLInputElement>('editor-merge-input');

  const addBlankBtn = getById<HTMLButtonElement>('editor-add-blank-btn');
  const rotateLeftBtn = getById<HTMLButtonElement>('editor-rotate-left-btn');
  const rotateRightBtn = getById<HTMLButtonElement>('editor-rotate-right-btn');
  const duplicateBtn = getById<HTMLButtonElement>('editor-duplicate-btn');
  const deleteBtn = getById<HTMLButtonElement>('editor-delete-btn');

  const zoomOutBtn = getById<HTMLButtonElement>('editor-zoom-out-btn');
  const zoomInBtn = getById<HTMLButtonElement>('editor-zoom-in-btn');
  const fitWidthBtn = getById<HTMLButtonElement>('editor-fit-width-btn');
  const zoomLabelEl = getById<HTMLElement>('editor-zoom-label');
  const pageStatusEl = getById<HTMLElement>('editor-page-status');
  const selectionStatusEl = getById<HTMLElement>('editor-selection-status');
  const autosaveStatusEl = getById<HTMLElement>('editor-autosave-status');

  const toastEl = getById<HTMLElement>('editor-toast');
  const restoreBannerEl = getById<HTMLElement>('editor-restore-banner');
  const restoreConfirmBtn = getById<HTMLButtonElement>('editor-restore-btn');
  const restoreDiscardBtn = getById<HTMLButtonElement>('editor-restore-discard-btn');

  const emptyStateEl = getById<HTMLElement>('editor-empty-state');
  const emptyOpenBtn = getById<HTMLButtonElement>('editor-empty-open-btn');
  const emptyBlankBtn = getById<HTMLButtonElement>('editor-empty-blank-btn');
  const dropOverlayEl = getById<HTMLElement>('editor-drop-overlay');
  const loadingBarWrap = getById<HTMLElement>('editor-loading-wrap');
  const loadingBarText = getById<HTMLElement>('editor-loading-text');

  const sidebarDrawer = getById<HTMLElement>('editor-sidebar-drawer');
  const mobileDrawerBtn = getById<HTMLButtonElement>('editor-mobile-thumbs-btn');
  const mobileDrawerCloseBtn = getById<HTMLButtonElement>('editor-mobile-thumbs-close');
  const thumbListEl = getById<HTMLElement>('editor-thumb-list');
  const viewportEl = getById<HTMLElement>('editor-canvas-viewport');
  const pagesContainerEl = getById<HTMLElement>('editor-pages-container');

  // Password Unlock Modal
  const pwModalEl = getById<HTMLElement>('editor-password-modal');
  const pwFormEl = getById<HTMLFormElement>('editor-password-form');
  const pwInputEl = getById<HTMLInputElement>('editor-password-input');
  const pwErrorEl = getById<HTMLElement>('editor-password-error');
  const pwCancelBtn = getById<HTMLButtonElement>('editor-password-cancel');

  // Export / Split Modal
  const exportModalEl = getById<HTMLElement>('editor-export-modal');
  const exportFormEl = getById<HTMLFormElement>('editor-export-form');
  const exportScopeAll = getById<HTMLInputElement>('export-scope-all');
  const exportScopeSelected = getById<HTMLInputElement>('export-scope-selected');
  const exportScopeRange = getById<HTMLInputElement>('export-scope-range');
  const exportRangeInput = getById<HTMLInputElement>('export-range-input');
  const exportCompressInput = getById<HTMLInputElement>('export-compress-input');
  const exportFilenameInput = getById<HTMLInputElement>('export-filename-input');
  const exportConfirmBtn = getById<HTMLButtonElement>('export-confirm-btn');
  const exportCancelBtn = getById<HTMLButtonElement>('export-cancel-btn');

  if (!thumbListEl || !viewportEl || !pagesContainerEl) return;

  const sourceBuffers = new Map<string, ArrayBuffer>();
  const sourceProxies = new Map<string, PDFDocumentProxy>();
  const imageBuffers = new Map<string, ArrayBuffer>();
  const imageObjectUrls = new Map<string, string>();
  const uploadedFontBuffers = new Map<string, ArrayBuffer>();
  const selectedPageIds = new Set<string>();
  let activePageId: string | null = null;
  let lastAnchorPageId: string | null = null;
  let hasLoadedDocument = false;
  let hfController: HFControllerHandle | null = null;

  const overlapBannerEl = getById<HTMLElement>('editor-overlap-warning');
  const overlapBannerTextEl = getById<HTMLElement>('editor-overlap-warning-text');

  const stack = new CommandStack(createEmptyDocument(), 100);

  const autosave = createDebouncedAutosave(
    () => stack.getDocument(),
    () => sourceBuffers,
    (status) => {
      if (!autosaveStatusEl) return;
      if (status === 'saving') autosaveStatusEl.textContent = 'Saving...';
      else if (status === 'saved') autosaveStatusEl.textContent = 'Saved locally';
      else autosaveStatusEl.textContent = 'Autosave unavailable';
    },
    1500,
    () => imageBuffers
  );

  let toastTimer: ReturnType<typeof setTimeout> | null = null;
  function showToast(message: string, kind: 'info' | 'success' | 'error' = 'info'): void {
    if (!toastEl) return;
    if (toastTimer !== null) clearTimeout(toastTimer);
    toastEl.textContent = message;
    toastEl.classList.remove(
      'hidden',
      'bg-rose-50',
      'text-rose-700',
      'border-rose-200',
      'dark:bg-rose-950/80',
      'dark:text-rose-200',
      'dark:border-rose-800',
      'bg-emerald-50',
      'text-emerald-800',
      'border-emerald-200',
      'dark:bg-emerald-950/80',
      'dark:text-emerald-200',
      'dark:border-emerald-800',
      'bg-[#FCFBF8]',
      'text-[#373B46]',
      'border-[#E9E5DC]',
      'dark:bg-[#242936]',
      'dark:text-[#E5E7EB]',
      'dark:border-[#343A48]'
    );

    if (kind === 'error') {
      toastEl.classList.add(
        'bg-rose-50',
        'text-rose-700',
        'border-rose-200',
        'dark:bg-rose-950/80',
        'dark:text-rose-200',
        'dark:border-rose-800'
      );
    } else if (kind === 'success') {
      toastEl.classList.add(
        'bg-emerald-50',
        'text-emerald-800',
        'border-emerald-200',
        'dark:bg-emerald-950/80',
        'dark:text-emerald-200',
        'dark:border-emerald-800'
      );
    } else {
      toastEl.classList.add(
        'bg-[#FCFBF8]',
        'text-[#373B46]',
        'border-[#E9E5DC]',
        'dark:bg-[#242936]',
        'dark:text-[#E5E7EB]',
        'dark:border-[#343A48]'
      );
    }

    toastTimer = setTimeout(() => {
      toastEl.classList.add('hidden');
    }, 4500);
  }

  function updateStatusBar(doc: EditorDocument): void {
    const activeIdx = activePageId ? doc.pages.findIndex((p) => p.id === activePageId) : 0;
    const displayNum = activeIdx >= 0 ? activeIdx + 1 : 1;
    if (pageStatusEl) {
      pageStatusEl.textContent = doc.pages.length > 0 ? `Page ${displayNum} of ${doc.pages.length}` : 'No pages';
    }
    if (selectionStatusEl) {
      selectionStatusEl.textContent =
        selectedPageIds.size > 1 ? `${selectedPageIds.size} selected` : '';
    }
    if (zoomLabelEl) {
      zoomLabelEl.textContent = `${Math.round(viewer.getScale() * 100)}%`;
    }
    if (titleEl) {
      titleEl.textContent = doc.title;
    }
    hfController?.updateStatusBarSection(doc);
  }

  function handlePageSelection(pageId: string, event: MouseEvent | KeyboardEvent, scrollCanvas: boolean): void {
    const doc = stack.getDocument();
    const isCtrl = event.ctrlKey || event.metaKey;
    const isShift = event.shiftKey;

    if (isShift && lastAnchorPageId) {
      const a = doc.pages.findIndex((p) => p.id === lastAnchorPageId);
      const b = doc.pages.findIndex((p) => p.id === pageId);
      if (a !== -1 && b !== -1) {
        const [start, end] = a <= b ? [a, b] : [b, a];
        if (!isCtrl) selectedPageIds.clear();
        for (let i = start; i <= end; i++) {
          selectedPageIds.add(doc.pages[i].id);
        }
      }
    } else if (isCtrl) {
      if (selectedPageIds.has(pageId)) {
        if (selectedPageIds.size > 1) selectedPageIds.delete(pageId);
      } else {
        selectedPageIds.add(pageId);
      }
      lastAnchorPageId = pageId;
    } else {
      selectedPageIds.clear();
      selectedPageIds.add(pageId);
      lastAnchorPageId = pageId;
    }

    activePageId = pageId;
    viewer.setSelectedPages(selectedPageIds, activePageId);
    thumbnails.setSelection(selectedPageIds, activePageId);
    updateStatusBar(doc);

    if (scrollCanvas) {
      viewer.scrollToPage(pageId);
    }
  }

  const viewer = new PdfViewer(viewportEl, pagesContainerEl, {
    onPageSelect: (pageId, event) => handlePageSelection(pageId, event, false),
    onActivePageChange: (pageId, _pageNumber) => {
      activePageId = pageId;
      if (selectedPageIds.size <= 1) {
        selectedPageIds.clear();
        selectedPageIds.add(pageId);
        lastAnchorPageId = pageId;
      }
      viewer.setSelectedPages(selectedPageIds, activePageId);
      thumbnails.setSelection(selectedPageIds, activePageId);
      thumbnails.scrollActiveIntoView();
      updateStatusBar(stack.getDocument());
    },
    onEnterHFEdit: (pageId, kind, zone) => {
      hfController?.enterEditMode(pageId, kind, zone);
    },
    onSelectHFZone: (pageId, kind, zone) => {
      hfController?.enterEditMode(pageId, kind, zone);
    },
    getImageObjectUrl: (assetId) => imageObjectUrls.get(assetId) ?? null,
    onOverlapWarningChange: (warning) => {
      if (!overlapBannerEl || !overlapBannerTextEl) return;
      if (warning) {
        overlapBannerTextEl.textContent = warning;
        overlapBannerEl.classList.remove('hidden');
      } else {
        overlapBannerEl.classList.add('hidden');
      }
    },
  });

  hfController = initHeaderFooterController({
    stack,
    viewer,
    getActivePageId: () => activePageId,
    imageBuffers,
    imageObjectUrls,
    showToast,
  });

  function syncStartupBanners(): void {
    const isLoading = Boolean(loadingBarWrap && !loadingBarWrap.classList.contains('hidden'));
    const hasRestore = Boolean(restoreBannerEl && !restoreBannerEl.classList.contains('hidden'));
    const hintDismissed = localStorage.getItem('sb_editor_hint_dismissed') === '1';

    if (isLoading) {
      restoreBannerEl?.classList.add('hidden');
      firstRunHintEl?.classList.add('hidden');
      return;
    }
    if (hasRestore) {
      firstRunHintEl?.classList.add('hidden');
      return;
    }
    if (!hintDismissed && firstRunHintEl) {
      firstRunHintEl.classList.remove('hidden');
    } else {
      firstRunHintEl?.classList.add('hidden');
    }
  }

  const objectController = initObjectController({
    stack,
    viewer,
    getActivePageId: () => activePageId,
    imageBuffers,
    imageObjectUrls,
    uploadedFontBuffers,
    showToast,
    switchRibbonTab: (tabName) => hfController?.switchRibbonTab(tabName),
    onSyncStartupBanners: syncStartupBanners,
    onMobileOpenPageNumbers: () => hfController?.openPageNumberModal(),
  });

  const thumbnails = new ThumbnailSidebar(thumbListEl, {
    onSelect: (pageId, event) => handlePageSelection(pageId, event, true),
    onReorder: (fromIndices, toIndex) => {
      stack.execute(new ReorderPagesCommand(fromIndices, toIndex));
    },
  });

  stack.subscribe(({ doc, canUndo, canRedo, undoLabel, redoLabel }) => {
    if (undoBtn) {
      undoBtn.disabled = !canUndo;
      undoBtn.title = undoLabel ? `Undo: ${undoLabel} (Ctrl+Z)` : 'Undo (Ctrl+Z)';
    }
    if (redoBtn) {
      redoBtn.disabled = !canRedo;
      redoBtn.title = redoLabel ? `Redo: ${redoLabel} (Ctrl+Y)` : 'Redo (Ctrl+Y)';
    }

    // Reconcile selection against current page IDs
    const validIds = new Set(doc.pages.map((p) => p.id));
    for (const id of Array.from(selectedPageIds)) {
      if (!validIds.has(id)) selectedPageIds.delete(id);
    }
    if (selectedPageIds.size === 0 && doc.pages.length > 0) {
      selectedPageIds.add(doc.pages[0].id);
      activePageId = doc.pages[0].id;
      lastAnchorPageId = activePageId;
    } else if (!activePageId || !validIds.has(activePageId)) {
      activePageId = Array.from(selectedPageIds)[0] ?? doc.pages[0]?.id ?? null;
    }

    viewer.setSourceProxies(sourceProxies);
    thumbnails.setSourceProxies(sourceProxies);
    viewer.setDocument(doc);
    viewer.setSelectedPages(selectedPageIds, activePageId);
    thumbnails.setDocument(doc, selectedPageIds, activePageId);
    hfController?.syncFromDocument(doc);
    objectController.syncFromDocument(doc);
    updateStatusBar(doc);

    if (hasLoadedDocument) {
      autosave.schedule();
    }
  });

  function showWorkspace(): void {
    hasLoadedDocument = true;
    emptyStateEl?.classList.add('hidden');
    pagesContainerEl?.classList.remove('hidden');
  }

  function promptForPassword(fileName: string): Promise<string | null> {
    return new Promise((resolve) => {
      if (!pwModalEl || !pwFormEl || !pwInputEl || !pwCancelBtn) {
        resolve(null);
        return;
      }
      pwInputEl.value = '';
      if (pwErrorEl) {
        pwErrorEl.textContent = `Enter password to unlock "${fileName}".`;
        pwErrorEl.classList.remove('hidden');
      }
      pwModalEl.classList.remove('hidden');
      pwInputEl.focus();

      const cleanup = () => {
        pwModalEl.classList.add('hidden');
        pwFormEl.removeEventListener('submit', onSubmit);
        pwCancelBtn.removeEventListener('click', onCancel);
      };

      const onSubmit = (e: Event) => {
        e.preventDefault();
        const val = pwInputEl.value;
        cleanup();
        resolve(val);
      };

      const onCancel = () => {
        cleanup();
        resolve(null);
      };

      pwFormEl.addEventListener('submit', onSubmit);
      pwCancelBtn.addEventListener('click', onCancel);
    });
  }

  async function loadPdfWithPasswordRetry(
    fileId: string,
    fileName: string,
    bytes: ArrayBuffer
  ) {
    let password: string | undefined;
    while (true) {
      try {
        loadingBarWrap?.classList.remove('hidden');
        if (loadingBarText) loadingBarText.textContent = `Loading ${fileName}...`;
        const loaded = await loadPdfSourceFromBuffer(fileId, fileName, bytes, {
          password,
          onProgress: (loadedBytes, totalBytes) => {
            const pct = Math.min(100, Math.round((loadedBytes / totalBytes) * 100));
            if (loadingBarText) loadingBarText.textContent = `Loading ${fileName} (${pct}%)...`;
          },
        });
        loadingBarWrap?.classList.add('hidden');
        return loaded;
      } catch (err: unknown) {
        loadingBarWrap?.classList.add('hidden');
        if (
          err instanceof PdfLoadError &&
          (err.kind === 'password-required' || err.kind === 'incorrect-password')
        ) {
          const entered = await promptForPassword(fileName);
          if (entered === null) {
            throw new PdfLoadError('password-required', 'Encrypted PDF was not unlocked.');
          }
          password = entered;
          continue;
        }
        throw err;
      }
    }
  }

  async function openPdfFile(file: File): Promise<void> {
    try {
      const bytes = await validatePdfFile(file);
      const fileId = `src-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const loaded = await loadPdfWithPasswordRetry(fileId, file.name, bytes);

      sourceBuffers.clear();
      for (const p of sourceProxies.values()) {
        p.cleanup();
      }
      sourceProxies.clear();

      sourceBuffers.set(loaded.meta.id, loaded.bytes);
      sourceProxies.set(loaded.meta.id, loaded.proxy);

      const newDoc = createDocumentFromSource(loaded.meta, loaded.pageDimensions);
      hasLoadedDocument = true;
      selectedPageIds.clear();
      if (newDoc.pages[0]) {
        selectedPageIds.add(newDoc.pages[0].id);
        activePageId = newDoc.pages[0].id;
        lastAnchorPageId = activePageId;
      }
      showWorkspace();
      stack.reset(newDoc);
      viewer.fitToWidth();
      updateStatusBar(newDoc);
      autosave.schedule();
      showToast(`Opened "${file.name}" (${loaded.meta.pageCount} pages).`, 'success');
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Unable to open PDF file.';
      showToast(msg, 'error');
    }
  }

  async function mergePdfFile(file: File): Promise<void> {
    try {
      const bytes = await validatePdfFile(file);
      const fileId = `src-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const loaded = await loadPdfWithPasswordRetry(fileId, file.name, bytes);

      sourceBuffers.set(loaded.meta.id, loaded.bytes);
      sourceProxies.set(loaded.meta.id, loaded.proxy);

      showWorkspace();
      stack.execute(
        new MergePdfCommand(loaded.meta, loaded.pageDimensions, activePageId ?? undefined)
      );
      showToast(`Inserted ${loaded.meta.pageCount} pages from "${file.name}".`, 'success');
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Unable to insert pages from PDF.';
      showToast(msg, 'error');
    }
  }

  // Open & Merge File Inputs
  openBtn?.addEventListener('click', () => openFileInput?.click());
  emptyOpenBtn?.addEventListener('click', () => openFileInput?.click());
  mergeBtn?.addEventListener('click', () => mergeFileInput?.click());

  openFileInput?.addEventListener('change', async () => {
    const file = openFileInput.files?.[0];
    openFileInput.value = '';
    if (file) await openPdfFile(file);
  });

  mergeFileInput?.addEventListener('change', async () => {
    const file = mergeFileInput.files?.[0];
    mergeFileInput.value = '';
    if (file) await mergePdfFile(file);
  });

  emptyBlankBtn?.addEventListener('click', () => {
    const blankDoc = createEmptyDocument('Untitled Document.pdf');
    hasLoadedDocument = true;
    selectedPageIds.clear();
    if (blankDoc.pages[0]) {
      selectedPageIds.add(blankDoc.pages[0].id);
      activePageId = blankDoc.pages[0].id;
      lastAnchorPageId = activePageId;
    }
    showWorkspace();
    stack.reset(blankDoc);
    viewer.fitToWidth();
    updateStatusBar(blankDoc);
    autosave.schedule();
  });

  // Drag & Drop PDF onto Editor
  let dragDepth = 0;
  document.addEventListener('dragenter', (e) => {
    if (e.dataTransfer?.types.includes('Files')) {
      dragDepth += 1;
      dropOverlayEl?.classList.remove('hidden');
    }
  });
  document.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) dropOverlayEl?.classList.add('hidden');
  });
  document.addEventListener('dragover', (e) => {
    if (e.dataTransfer?.types.includes('Files')) {
      e.preventDefault();
    }
  });
  document.addEventListener('drop', async (e) => {
    if (!e.dataTransfer?.files.length) return;
    e.preventDefault();
    dragDepth = 0;
    dropOverlayEl?.classList.add('hidden');
    const file = e.dataTransfer.files[0];
    if (file) await openPdfFile(file);
  });

  // Undo / Redo & Page Actions
  undoBtn?.addEventListener('click', () => stack.undo());
  redoBtn?.addEventListener('click', () => stack.redo());

  addBlankBtn?.addEventListener('click', () => {
    showWorkspace();
    stack.execute(new AddBlankPageCommand(activePageId ?? undefined));
  });

  rotateLeftBtn?.addEventListener('click', () => {
    const targets = selectedPageIds.size > 0 ? Array.from(selectedPageIds) : activePageId ? [activePageId] : [];
    if (targets.length === 0) return;
    stack.execute(new RotatePagesCommand(targets, -90));
  });

  rotateRightBtn?.addEventListener('click', () => {
    const targets = selectedPageIds.size > 0 ? Array.from(selectedPageIds) : activePageId ? [activePageId] : [];
    if (targets.length === 0) return;
    stack.execute(new RotatePagesCommand(targets, 90));
  });

  duplicateBtn?.addEventListener('click', () => {
    const target = activePageId ?? Array.from(selectedPageIds)[0];
    if (!target) return;
    stack.execute(new DuplicatePageCommand(target));
  });

  deleteBtn?.addEventListener('click', () => {
    const targets = selectedPageIds.size > 0 ? Array.from(selectedPageIds) : activePageId ? [activePageId] : [];
    if (targets.length === 0) return;
    try {
      stack.execute(new DeletePagesCommand(targets));
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Cannot delete all pages.';
      showToast(msg, 'error');
    }
  });

  // Zoom Controls
  zoomOutBtn?.addEventListener('click', () => {
    viewer.setScale(viewer.getScale() - 0.15);
    updateStatusBar(stack.getDocument());
  });
  zoomInBtn?.addEventListener('click', () => {
    viewer.setScale(viewer.getScale() + 0.15);
    updateStatusBar(stack.getDocument());
  });
  fitWidthBtn?.addEventListener('click', () => {
    viewer.fitToWidth();
    updateStatusBar(stack.getDocument());
  });

  // Mobile Thumbnail Drawer
  mobileDrawerBtn?.addEventListener('click', () => {
    sidebarDrawer?.classList.remove('-translate-x-full');
  });
  mobileDrawerCloseBtn?.addEventListener('click', () => {
    sidebarDrawer?.classList.add('-translate-x-full');
  });

  // Export & Split Modal
  function openExportDialog(defaultScope: 'all' | 'selected' | 'range'): void {
    const doc = stack.getDocument();
    if (!hasLoadedDocument || doc.pages.length === 0) {
      showToast('Open or create a document before exporting.', 'error');
      return;
    }

    const baseName = doc.title.replace(/\.pdf$/i, '') || 'document';
    if (exportFilenameInput) {
      exportFilenameInput.value =
        defaultScope === 'all' ? `${baseName}_edited.pdf` : `${baseName}_split.pdf`;
    }
    if (exportScopeAll) exportScopeAll.checked = defaultScope === 'all';
    if (exportScopeSelected) exportScopeSelected.checked = defaultScope === 'selected';
    if (exportScopeRange) exportScopeRange.checked = defaultScope === 'range';
    if (exportRangeInput) {
      exportRangeInput.disabled = defaultScope !== 'range';
    }
    exportModalEl?.classList.remove('hidden');
  }

  exportOpenBtn?.addEventListener('click', () => openExportDialog('all'));
  splitOpenBtn?.addEventListener('click', () =>
    openExportDialog(selectedPageIds.size > 0 ? 'selected' : 'range')
  );
  exportCancelBtn?.addEventListener('click', () => exportModalEl?.classList.add('hidden'));

  [exportScopeAll, exportScopeSelected, exportScopeRange].forEach((radio) => {
    radio?.addEventListener('change', () => {
      if (exportRangeInput) {
        exportRangeInput.disabled = !exportScopeRange?.checked;
        if (exportScopeRange?.checked) exportRangeInput.focus();
      }
    });
  });

  exportFormEl?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const doc = stack.getDocument();
    const compress = Boolean(exportCompressInput?.checked);
    const filename = exportFilenameInput?.value.trim() || 'studdybuddy-export.pdf';

    let selectedIds: string[] | undefined;
    let pageRange: string | undefined;

    if (exportScopeSelected?.checked) {
      selectedIds = Array.from(selectedPageIds);
      if (selectedIds.length === 0) {
        showToast('Select at least one page to export.', 'error');
        return;
      }
    } else if (exportScopeRange?.checked) {
      pageRange = exportRangeInput?.value.trim() || '';
      if (!pageRange) {
        showToast('Enter a page range such as "1-3, 5".', 'error');
        return;
      }
    }

    if (exportConfirmBtn) {
      exportConfirmBtn.disabled = true;
      exportConfirmBtn.textContent = 'Exporting...';
    }

    try {
      const { bytes, warnings } = await runPdfExport(
        doc,
        sourceBuffers,
        {
          selectedPageIds: selectedIds,
          pageRange,
          compress,
        },
        imageBuffers,
        uploadedFontBuffers
      );
      downloadPdfBytes(bytes, filename);
      exportModalEl?.classList.add('hidden');
      if (warnings.length > 0) {
        showToast(`Exported with notice: ${warnings[0]}`, 'info');
      } else {
        showToast(`Exported "${filename}" (${(bytes.byteLength / 1024).toFixed(1)} KB).`, 'success');
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'PDF export failed.';
      showToast(msg, 'error');
    } finally {
      if (exportConfirmBtn) {
        exportConfirmBtn.disabled = false;
        exportConfirmBtn.textContent = 'Download PDF';
      }
    }
  });

  // Discard Active Autosave Session
  discardBtn?.addEventListener('click', async () => {
    autosave.cancel();
    await discardSavedEditorSession();
    sourceBuffers.clear();
    for (const p of sourceProxies.values()) {
      p.cleanup();
    }
    sourceProxies.clear();
    hasLoadedDocument = false;
    selectedPageIds.clear();
    activePageId = null;
    stack.reset(createEmptyDocument());
    pagesContainerEl.classList.add('hidden');
    emptyStateEl?.classList.remove('hidden');
    restoreBannerEl?.classList.add('hidden');
    if (autosaveStatusEl) autosaveStatusEl.textContent = '';
    showToast('Session discarded.', 'info');
  });

  // Check for Unsaved Session in IndexedDB
  const existingSession = await getSavedEditorSession();
  if (existingSession && restoreBannerEl) {
    restoreBannerEl.classList.remove('hidden');

    restoreConfirmBtn?.addEventListener('click', async () => {
      try {
        const fileIds = existingSession.doc.sourceFiles.map((sf) => sf.id);
        const restoredBuffers = await loadSourceBlobs(fileIds);
        sourceBuffers.clear();
        sourceProxies.clear();

        for (const sf of existingSession.doc.sourceFiles) {
          const buf = restoredBuffers.get(sf.id);
          if (!buf) {
            throw new Error(`Missing cached source file "${sf.name}".`);
          }
          const loaded = await loadPdfSourceFromBuffer(sf.id, sf.name, buf);
          sourceBuffers.set(sf.id, buf);
          sourceProxies.set(sf.id, loaded.proxy);
        }

        imageBuffers.clear();
        for (const url of imageObjectUrls.values()) {
          URL.revokeObjectURL(url);
        }
        imageObjectUrls.clear();
        const assetIds = Object.keys(existingSession.doc.assets ?? {});
        if (assetIds.length > 0) {
          const restoredImgs = await loadImageAssetBlobs(assetIds);
          for (const [id, buf] of restoredImgs.entries()) {
            const meta = existingSession.doc.assets[id];
            imageBuffers.set(id, buf);
            if (meta) {
              imageObjectUrls.set(id, URL.createObjectURL(new Blob([buf], { type: meta.mimeType })));
            }
          }
        }

        uploadedFontBuffers.clear();
        const fontIds = Object.keys(existingSession.doc.uploadedFonts ?? {});
        if (fontIds.length > 0) {
          const restoredFonts = await loadUploadedFontBlobs(fontIds);
          for (const [id, buf] of restoredFonts.entries()) {
            uploadedFontBuffers.set(id, buf);
            const meta = existingSession.doc.uploadedFonts[id];
            if (meta) {
              await registerUploadedFontInBrowser(meta, buf);
            }
          }
        }

        hasLoadedDocument = true;
        selectedPageIds.clear();
        if (existingSession.doc.pages[0]) {
          selectedPageIds.add(existingSession.doc.pages[0].id);
          activePageId = existingSession.doc.pages[0].id;
          lastAnchorPageId = activePageId;
        }
        showWorkspace();
        stack.reset(existingSession.doc);
        viewer.fitToWidth();
        restoreBannerEl.classList.add('hidden');
        syncStartupBanners();
        showToast(`Restored "${existingSession.doc.title}".`, 'success');
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : 'Could not restore previous session.';
        showToast(msg, 'error');
        await discardSavedEditorSession();
        restoreBannerEl.classList.add('hidden');
        syncStartupBanners();
      }
    });

    restoreDiscardBtn?.addEventListener('click', async () => {
      await discardSavedEditorSession();
      restoreBannerEl.classList.add('hidden');
      syncStartupBanners();
      showToast('Previous autosave discarded.', 'info');
    });
  }
  syncStartupBanners();

  function toggleRibbonCollapse(): void {
    if (!ribbonBodyWrap) return;
    const collapsed = ribbonBodyWrap.classList.toggle('hidden');
    ribbonCollapseBtn?.setAttribute('aria-expanded', String(!collapsed));
    ribbonCollapseIcon?.classList.toggle('rotate-180', collapsed);
    if (ribbonCollapseBtn) {
      ribbonCollapseBtn.title = collapsed ? 'Expand Ribbon (Ctrl+F1)' : 'Collapse Ribbon (Ctrl+F1)';
    }
  }

  ribbonCollapseBtn?.addEventListener('click', toggleRibbonCollapse);
  document.querySelectorAll('.editor-ribbon-tab').forEach((tab) => {
    tab.addEventListener('dblclick', toggleRibbonCollapse);
  });

  // Global Keyboard Shortcuts (Ctrl+Z, Ctrl+Y, Ctrl+Shift+Z, Ctrl+F1)
  document.addEventListener('keydown', (e) => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key === 'F1') {
      e.preventDefault();
      toggleRibbonCollapse();
      return;
    }

    const target = e.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable)
    ) {
      return;
    }

    if (!mod) return;

    const key = e.key.toLowerCase();
    if (key === 'z' && !e.shiftKey) {
      e.preventDefault();
      stack.undo();
    } else if (key === 'y' || (key === 'z' && e.shiftKey)) {
      e.preventDefault();
      stack.redo();
    }
  });

  let isFullscreen = false;
  function updateFullscreenButton(next: boolean): void {
    isFullscreen = next;
    if (fullscreenBtn) {
      fullscreenBtn.setAttribute('aria-pressed', String(next));
      fullscreenBtn.title = next ? 'Exit Fullscreen (Esc)' : 'Browser Fullscreen';
    }
    if (fullscreenLabel) fullscreenLabel.textContent = next ? 'Exit' : 'Fullscreen';
    if (stack.getDocument().pages.length > 0 && hasLoadedDocument) {
      viewer.fitToWidth();
      updateStatusBar(stack.getDocument());
    }
  }

  fullscreenBtn?.addEventListener('click', async () => {
    if (!document.fullscreenElement) {
      try {
        await document.documentElement.requestFullscreen();
        updateFullscreenButton(true);
      } catch {
        updateFullscreenButton(!isFullscreen);
      }
    } else {
      await document.exitFullscreen().catch(() => {});
      updateFullscreenButton(false);
    }
  });

  document.addEventListener('fullscreenchange', () => {
    updateFullscreenButton(Boolean(document.fullscreenElement));
  });

  document.getElementById('panel-editor')?.setAttribute('data-editor-ready', 'true');
}
