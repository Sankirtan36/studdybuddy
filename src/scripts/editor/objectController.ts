import type {
  CropRect,
  EditorDocument,
  ImageObject,
  LineObject,
  ObjectItem,
  ParagraphAlign,
  RichParagraph,
  ShapeKind,
  ShapeObject,
  TableCell,
  TableObject,
  TextBoxObject,
  TextRunStyle,
  UploadedFontMeta,
} from './model/types';
import { createObjectId, cloneObjectItem } from './model/documentModel';
import { DEFAULT_MARGINS, getPageSectionMap } from './model/sections';
import { getVisualPageDimensions } from './model/headerFooter';
import type { CommandStack } from './commands/commandStack';
import {
  ApplyFormatCommand,
  ArrangeObjectsCommand,
  CreateTextBoxCommand,
  CropImageCommand,
  DeleteObjectsCommand,
  EditShapeStyleCommand,
  EditTableCommand,
  EditTextCommand,
  InsertImageCommand,
  InsertShapeCommand,
  InsertTableCommand,
  MoveObjectsCommand,
  PasteObjectsCommand,
  ReplaceImageCommand,
  ResizeObjectsCommand,
  RotateObjectsCommand,
  SetDefaultTextStyleCommand,
  type ArrangeOp,
} from './commands/objectCommands';
import {
  STYLE_PRESETS,
  applyParagraphPreset,
  applyStyleToRange,
  changeCaseInRange,
  changeParagraphIndent,
  clearFormattingInRange,
  createParagraph,
  detectSelectionFormatState,
  getPlainText,
} from './richText/richTextModel';
import {
  extractParagraphsFromDom,
  measureDomLineBreaks,
} from './richText/domBridge';
import { createFontPicker } from './fonts/fontPicker';
import { registerUploadedFontInBrowser } from './fonts/fontManager';
import { normalizeImageFile } from './render/imageLoader';
import { saveUploadedFontBlob } from './storage/autosave';
import type { PdfViewer } from './render/pdfViewer';
import type { ObjectLayerCallbacks } from './render/objectLayer';

function getById<T extends HTMLElement>(id: string): T | null {
  return document.getElementById(id) as T | null;
}

const SYMBOLS_LIST: Array<{ ch: string; name: string }> = [
  { ch: 'Ω', name: 'ohm omega' },
  { ch: 'µ', name: 'micro mu' },
  { ch: '°', name: 'degree' },
  { ch: '±', name: 'plus minus' },
  { ch: '×', name: 'multiply times' },
  { ch: '÷', name: 'divide' },
  { ch: '≤', name: 'less equal' },
  { ch: '≥', name: 'greater equal' },
  { ch: '≠', name: 'not equal' },
  { ch: '≈', name: 'approx' },
  { ch: '∞', name: 'infinity' },
  { ch: '√', name: 'square root sqrt' },
  { ch: 'π', name: 'pi' },
  { ch: 'α', name: 'alpha' },
  { ch: 'β', name: 'beta' },
  { ch: 'γ', name: 'gamma' },
  { ch: 'δ', name: 'delta lower' },
  { ch: 'Δ', name: 'delta upper' },
  { ch: 'θ', name: 'theta' },
  { ch: 'λ', name: 'lambda' },
  { ch: 'σ', name: 'sigma' },
  { ch: 'φ', name: 'phi' },
  { ch: 'ω', name: 'omega lower' },
  { ch: '→', name: 'right arrow' },
  { ch: '←', name: 'left arrow' },
  { ch: '↑', name: 'up arrow' },
  { ch: '↓', name: 'down arrow' },
  { ch: '²', name: 'squared superscript 2' },
  { ch: '³', name: 'cubed superscript 3' },
  { ch: '½', name: 'one half' },
  { ch: '¼', name: 'one quarter' },
  { ch: '∑', name: 'sum sigma' },
  { ch: '∫', name: 'integral' },
  { ch: '∂', name: 'partial derivative' },
  { ch: '∈', name: 'element in' },
  { ch: '∉', name: 'not in' },
  { ch: '∪', name: 'union' },
  { ch: '∩', name: 'intersection' },
  { ch: '∀', name: 'for all' },
  { ch: '∃', name: 'exists' },
];

export interface ObjectControllerOptions {
  stack: CommandStack;
  viewer: PdfViewer;
  getActivePageId: () => string | null;
  imageBuffers: Map<string, ArrayBuffer>;
  imageObjectUrls: Map<string, string>;
  uploadedFontBuffers: Map<string, ArrayBuffer>;
  showToast: (msg: string, kind?: 'info' | 'success' | 'error') => void;
  switchRibbonTab: (tabName: string) => void;
  onSyncStartupBanners?: () => void;
  onMobileOpenPageNumbers?: () => void;
}

export function initObjectController(opts: ObjectControllerOptions): {
  syncFromDocument: (doc: EditorDocument) => void;
} {
  const {
    stack,
    viewer,
    getActivePageId,
    imageBuffers,
    imageObjectUrls,
    uploadedFontBuffers,
    showToast,
    switchRibbonTab,
    onSyncStartupBanners,
    onMobileOpenPageNumbers,
  } = opts;

  const selectedIds = new Set<string>();
  let editingTextBoxId: string | null = null;
  let editingSessionCounter = 1;
  let textSelectionRange: { objectId: string; start: number; end: number } | null = null;
  let editingTableCell: { tableId: string; rowIdx: number; colIdx: number } | null = null;
  let cropObjectId: string | null = null;
  let drawTextBoxMode = false;
  let marqueeSelectMode = false;
  let recentFonts: string[] = ['Times New Roman', 'Calibri', 'Arial', 'Courier New'];
  let formatPainterStyle: TextRunStyle | null = null;
  let objectClipboard: ObjectItem[] = [];

  // Contextual tabs
  const picTab = getById<HTMLButtonElement>('editor-pic-ribbon-tab');
  const shapeTab = getById<HTMLButtonElement>('editor-shape-ribbon-tab');
  const tableTab = getById<HTMLButtonElement>('editor-table-ribbon-tab');

  // Home tab controls
  const homePasteBtn = getById<HTMLButtonElement>('home-paste-btn');
  const homeCutBtn = getById<HTMLButtonElement>('home-cut-btn');
  const homeCopyBtn = getById<HTMLButtonElement>('home-copy-btn');
  const homePainterBtn = getById<HTMLButtonElement>('home-painter-btn');
  const homeFontInput = getById<HTMLInputElement>('home-font-input');
  const homeFontToggle = getById<HTMLButtonElement>('home-font-toggle');
  const homeFontDropdown = getById<HTMLElement>('home-font-dropdown');
  const homeFontSize = getById<HTMLInputElement>('home-font-size');
  const homeSizeUpBtn = getById<HTMLButtonElement>('home-size-up-btn');
  const homeSizeDownBtn = getById<HTMLButtonElement>('home-size-down-btn');
  const homeBoldBtn = getById<HTMLButtonElement>('home-bold-btn');
  const homeItalicBtn = getById<HTMLButtonElement>('home-italic-btn');
  const homeUnderlineBtn = getById<HTMLButtonElement>('home-underline-btn');
  const homeStrikeBtn = getById<HTMLButtonElement>('home-strike-btn');
  const homeSubBtn = getById<HTMLButtonElement>('home-sub-btn');
  const homeSupBtn = getById<HTMLButtonElement>('home-sup-btn');
  const homeCaseSelect = getById<HTMLSelectElement>('home-case-select');
  const homeHighlightInput = getById<HTMLInputElement>('home-highlight-input');
  const homeHighlightClearBtn = getById<HTMLButtonElement>('home-highlight-clear-btn');
  const homeColorInput = getById<HTMLInputElement>('home-color-input');
  const homeClearFormatBtn = getById<HTMLButtonElement>('home-clear-format-btn');
  const homeSetDefaultBtn = getById<HTMLButtonElement>('home-set-default-btn');
  const homeBulletBtn = getById<HTMLButtonElement>('home-bullet-btn');
  const homeNumberBtn = getById<HTMLButtonElement>('home-number-btn');
  const homeOutdentBtn = getById<HTMLButtonElement>('home-outdent-btn');
  const homeIndentBtn = getById<HTMLButtonElement>('home-indent-btn');
  const homeAlignBtns = document.querySelectorAll<HTMLButtonElement>('.home-align-btn');
  const homeSpacingSelect = getById<HTMLSelectElement>('home-spacing-select');
  const homeParaDialogBtn = getById<HTMLButtonElement>('home-para-dialog-btn');
  const homeStylePreset = getById<HTMLSelectElement>('home-style-preset');

  // Insert tab controls
  const insertTableBtn = getById<HTMLButtonElement>('insert-table-btn');
  const insertTableMenu = getById<HTMLElement>('insert-table-menu');
  const insertTableGrid = getById<HTMLElement>('insert-table-grid');
  const insertTableGridLabel = getById<HTMLElement>('insert-table-grid-label');
  const insertTableCustomBtn = getById<HTMLButtonElement>('insert-table-custom-btn');
  const insertPictureBtn = getById<HTMLButtonElement>('insert-picture-btn');
  const insertPictureInput = getById<HTMLInputElement>('insert-picture-input');
  const insertShapeBtn = getById<HTMLButtonElement>('insert-shape-btn');
  const insertShapeMenu = getById<HTMLElement>('insert-shape-menu');
  const insertShapeOpts = document.querySelectorAll<HTMLButtonElement>('.insert-shape-opt');
  const insertTextBoxModeBtn = getById<HTMLButtonElement>('insert-textbox-mode-btn');
  const insertPlainDateBtn = getById<HTMLButtonElement>('insert-plain-date-btn');
  const insertSymbolBtn = getById<HTMLButtonElement>('insert-symbol-btn');
  const layoutMarqueeBtn = getById<HTMLButtonElement>('layout-marquee-btn');
  const uploadFontInput = getById<HTMLInputElement>('editor-upload-font-input');

  // Contextual Picture controls
  const picCropBtn = getById<HTMLButtonElement>('pic-crop-btn');
  const picRotLeftBtn = getById<HTMLButtonElement>('pic-rot-left-btn');
  const picRotRightBtn = getById<HTMLButtonElement>('pic-rot-right-btn');
  const picWidthInput = getById<HTMLInputElement>('pic-width-input');
  const picHeightInput = getById<HTMLInputElement>('pic-height-input');
  const picAspectLock = getById<HTMLInputElement>('pic-aspect-lock');
  const picReplaceBtn = getById<HTMLButtonElement>('pic-replace-btn');
  const picReplaceInput = getById<HTMLInputElement>('pic-replace-input');
  const arrangeOpBtns = document.querySelectorAll<HTMLButtonElement>('.arrange-op-btn');

  // Contextual Shape controls
  const shapeFillInput = getById<HTMLInputElement>('shape-fill-input');
  const shapeNoFillBtn = getById<HTMLButtonElement>('shape-no-fill-btn');
  const shapeStrokeInput = getById<HTMLInputElement>('shape-stroke-input');
  const shapeWidthInput = getById<HTMLInputElement>('shape-width-input');
  const shapeDashSelect = getById<HTMLSelectElement>('shape-dash-select');
  const shapeStartArrowWrap = getById<HTMLElement>('shape-start-arrow-wrap');
  const shapeStartArrow = getById<HTMLInputElement>('shape-start-arrow');
  const shapeEndArrowWrap = getById<HTMLElement>('shape-end-arrow-wrap');
  const shapeEndArrow = getById<HTMLInputElement>('shape-end-arrow');

  // Contextual Table controls
  const tblRowAboveBtn = getById<HTMLButtonElement>('tbl-row-above-btn');
  const tblRowBelowBtn = getById<HTMLButtonElement>('tbl-row-below-btn');
  const tblColLeftBtn = getById<HTMLButtonElement>('tbl-col-left-btn');
  const tblColRightBtn = getById<HTMLButtonElement>('tbl-col-right-btn');
  const tblDelRowBtn = getById<HTMLButtonElement>('tbl-del-row-btn');
  const tblDelColBtn = getById<HTMLButtonElement>('tbl-del-col-btn');
  const tblDelTableBtn = getById<HTMLButtonElement>('tbl-del-table-btn');
  const tblValignSelect = getById<HTMLSelectElement>('tbl-valign-select');
  const tblBordersSelect = getById<HTMLSelectElement>('tbl-borders-select');
  const tblShadingInput = getById<HTMLInputElement>('tbl-shading-input');
  const tblBoldHeader = getById<HTMLInputElement>('tbl-bold-header');

  // Modals, Mini-Toolbar, Context Menu, Hint, Mobile Bar
  const firstRunHint = getById<HTMLElement>('editor-first-run-hint');
  const hintDismissBtn = getById<HTMLButtonElement>('editor-hint-dismiss-btn');
  const miniToolbar = getById<HTMLElement>('editor-mini-toolbar');
  const miniBoldBtn = getById<HTMLButtonElement>('mini-bold-btn');
  const miniItalicBtn = getById<HTMLButtonElement>('mini-italic-btn');
  const miniUnderlineBtn = getById<HTMLButtonElement>('mini-underline-btn');
  const miniColorInput = getById<HTMLInputElement>('mini-color-input');
  const miniHighlightInput = getById<HTMLInputElement>('mini-highlight-input');
  const contextMenu = getById<HTMLElement>('editor-context-menu');

  const paraModal = getById<HTMLElement>('editor-para-modal');
  const paraForm = getById<HTMLFormElement>('editor-para-form');
  const paraCancelBtn = getById<HTMLButtonElement>('para-cancel-btn');
  const symbolsModal = getById<HTMLElement>('editor-symbols-modal');
  const symbolsCloseBtn = getById<HTMLButtonElement>('symbols-close-btn');
  const symbolsSearch = getById<HTMLInputElement>('symbols-search-input');
  const symbolsGrid = getById<HTMLElement>('symbols-grid');
  const tableModal = getById<HTMLElement>('editor-table-modal');
  const tableForm = getById<HTMLFormElement>('editor-table-form');
  const tableModalCancel = getById<HTMLButtonElement>('table-modal-cancel');

  const mobBoldBtn = getById<HTMLButtonElement>('mob-bold-btn');
  const mobItalicBtn = getById<HTMLButtonElement>('mob-italic-btn');
  const mobUnderlineBtn = getById<HTMLButtonElement>('mob-underline-btn');
  const mobSizeInput = getById<HTMLInputElement>('mob-size-input');
  const mobColorInput = getById<HTMLInputElement>('mob-color-input');
  const mobPicBtn = getById<HTMLButtonElement>('mob-pic-btn');
  const mobTbBtn = getById<HTMLButtonElement>('mob-tb-btn');
  const mobMenuBtn = getById<HTMLButtonElement>('mob-menu-btn');
  const mobActionsMenu = getById<HTMLElement>('mob-actions-menu');
  const mobOpenPdfBtn = getById<HTMLButtonElement>('mob-open-pdf-btn');
  const mobBlankPageBtn = getById<HTMLButtonElement>('mob-blank-page-btn');
  const mobPnBtn = getById<HTMLButtonElement>('mob-pn-btn');

  const homeFontMoreBtn = getById<HTMLButtonElement>('home-font-more-btn');
  const homeFontMoreMenu = getById<HTMLElement>('home-font-more-menu');

  // First-run hint dismiss (visibility managed by syncStartupBanners in editorApp)
  hintDismissBtn?.addEventListener('click', () => {
    firstRunHint?.classList.add('hidden');
    localStorage.setItem('sb_editor_hint_dismissed', '1');
    onSyncStartupBanners?.();
  });

  // Font "More" dropdown (Set as Default)
  homeFontMoreBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (!homeFontMoreMenu) return;
    const isHidden = homeFontMoreMenu.classList.contains('hidden');
    if (isHidden) {
      const r = homeFontMoreBtn.getBoundingClientRect();
      homeFontMoreMenu.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - 200))}px`;
      homeFontMoreMenu.style.top = `${r.bottom + 4}px`;
    }
    homeFontMoreMenu.classList.toggle('hidden', !isHidden);
  });
  document.addEventListener('click', () => homeFontMoreMenu?.classList.add('hidden'));

  // Mobile Insert / Pages menu
  mobMenuBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    mobActionsMenu?.classList.toggle('hidden');
  });
  document.addEventListener('click', () => mobActionsMenu?.classList.add('hidden'));
  mobOpenPdfBtn?.addEventListener('click', () => {
    mobActionsMenu?.classList.add('hidden');
    getById<HTMLInputElement>('editor-open-input')?.click();
  });
  mobBlankPageBtn?.addEventListener('click', () => {
    mobActionsMenu?.classList.add('hidden');
    getById<HTMLButtonElement>('editor-add-blank-btn')?.click();
  });
  mobPnBtn?.addEventListener('click', () => {
    mobActionsMenu?.classList.add('hidden');
    onMobileOpenPageNumbers?.();
  });

  // Priority-based ResizeObserver group collapsing for Home ribbon (zero horizontal scrollbar)
  const homePanel = document.querySelector<HTMLElement>('[data-ribbon-panel="home"]');
  const collapsedContainer = getById<HTMLElement>('home-collapsed-groups');
  const groupPopover = getById<HTMLElement>('ribbon-group-popover');
  let activePopoverGroup: HTMLElement | null = null;

  function restorePopoverGroup(): void {
    if (!activePopoverGroup || !homePanel || !collapsedContainer) return;
    activePopoverGroup.classList.remove('hidden');
    homePanel.insertBefore(activePopoverGroup, collapsedContainer);
    activePopoverGroup = null;
    groupPopover?.classList.add('hidden');
  }

  function layoutHomeRibbonGroups(): void {
    if (!homePanel || !collapsedContainer || homePanel.classList.contains('hidden')) return;
    restorePopoverGroup();
    const groups = Array.from(homePanel.querySelectorAll<HTMLElement>('[data-ribbon-group]'));
    groups.forEach((g) => g.classList.remove('hidden'));
    collapsedContainer.innerHTML = '';

    const avail = homePanel.clientWidth;
    if (avail <= 0) return;

    // Sort by ascending priority (1 = Styles collapses first, 4 = Font collapses last)
    const byPriority = [...groups].sort(
      (a, b) => Number(a.dataset.priority || 9) - Number(b.dataset.priority || 9)
    );

    const collapsedGroups: HTMLElement[] = [];
    while (homePanel.scrollWidth > avail + 2 && byPriority.length > 0) {
      const nextToHide = byPriority.shift()!;
      nextToHide.classList.add('hidden');
      collapsedGroups.push(nextToHide);

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className =
        'h-7 px-2 rounded border border-[#E9E5DC] dark:border-[#343A48] bg-[#F0EEE7] dark:bg-[#2B3140] text-xs font-medium cursor-pointer shrink-0';
      btn.textContent = `${nextToHide.dataset.groupLabel || 'More'} ▾`;
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (!groupPopover) return;
        if (activePopoverGroup === nextToHide && !groupPopover.classList.contains('hidden')) {
          restorePopoverGroup();
          return;
        }
        restorePopoverGroup();
        activePopoverGroup = nextToHide;
        nextToHide.classList.remove('hidden');
        groupPopover.innerHTML = '';
        groupPopover.appendChild(nextToHide);
        const r = btn.getBoundingClientRect();
        groupPopover.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - 320))}px`;
        groupPopover.style.top = `${r.bottom + 4}px`;
        groupPopover.classList.remove('hidden');
      });
      collapsedContainer.appendChild(btn);
    }
  }

  if (homePanel && typeof ResizeObserver !== 'undefined') {
    const ro = new ResizeObserver(() => layoutHomeRibbonGroups());
    ro.observe(homePanel);
  }
  document.addEventListener('click', (e) => {
    if (groupPopover && !groupPopover.contains(e.target as Node)) {
      restorePopoverGroup();
    }
  });

  function recordRecentFont(family: string): void {
    recentFonts = [family, ...recentFonts.filter((f) => f !== family)].slice(0, 8);
  }

  function getDocumentFonts(doc: EditorDocument): string[] {
    const set = new Set<string>([doc.defaultTextStyle.fontFamily]);
    for (const o of doc.objects) {
      if (o.type === 'textbox') {
        o.paragraphs.forEach((p) => p.runs.forEach((r) => set.add(r.fontFamily)));
      }
    }
    return Array.from(set);
  }

  let fontPickerHandle: ReturnType<typeof createFontPicker> | null = null;
  if (homeFontInput && homeFontToggle && homeFontDropdown) {
    fontPickerHandle = createFontPicker({
      inputEl: homeFontInput,
      toggleBtn: homeFontToggle,
      dropdownEl: homeFontDropdown,
      getDocumentFonts: () => getDocumentFonts(stack.getDocument()),
      getRecentFonts: () => recentFonts,
      getUploadedFonts: () =>
        Object.values(stack.getDocument().uploadedFonts ?? {}).map((u) => u.family),
      onSelectFont: (fam) => {
        recordRecentFont(fam);
        applyFontPatch({ fontFamily: fam });
      },
      onUploadFontClick: () => uploadFontInput?.click(),
      onNotify: showToast,
    });
  }

  uploadFontInput?.addEventListener('change', async () => {
    const file = uploadFontInput.files?.[0];
    uploadFontInput.value = '';
    if (!file) return;
    const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
    if (!['ttf', 'otf', 'woff', 'woff2'].includes(ext)) {
      showToast('Supported font files: TTF, OTF, WOFF, WOFF2.', 'error');
      return;
    }
    try {
      const buf = await file.arrayBuffer();
      const family = file.name.replace(/\.(ttf|otf|woff2?)$/i, '');
      const id = `font-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const meta: UploadedFontMeta = {
        id,
        family,
        fileName: file.name,
        format: ext as UploadedFontMeta['format'],
        sizeBytes: buf.byteLength,
      };
      await saveUploadedFontBlob(id, buf);
      uploadedFontBuffers.set(id, buf);
      await registerUploadedFontInBrowser(meta, buf);
      const doc = stack.getDocument();
      stack.reset({
        ...doc,
        uploadedFonts: { ...(doc.uploadedFonts ?? {}), [id]: meta },
      });
      recordRecentFont(family);
      applyFontPatch({ fontFamily: family });
      showToast(`Uploaded font "${family}" (stored locally in IndexedDB).`, 'success');
    } catch {
      showToast('Could not load font file.', 'error');
    }
  });

  function syncToolbarState(doc: EditorDocument): void {
    const primaryObj = doc.objects.find((o) => selectedIds.has(o.id));
    picTab?.classList.toggle('hidden', primaryObj?.type !== 'image');
    shapeTab?.classList.toggle(
      'hidden',
      primaryObj?.type !== 'shape' && primaryObj?.type !== 'line'
    );
    tableTab?.classList.toggle('hidden', primaryObj?.type !== 'table');

    if (primaryObj?.type === 'image') {
      if (picWidthInput) picWidthInput.value = String(Math.round(primaryObj.width));
      if (picHeightInput) picHeightInput.value = String(Math.round(primaryObj.height));
      if (picAspectLock) picAspectLock.checked = primaryObj.aspectLocked;
      if (picCropBtn) {
        const activeCrop = cropObjectId === primaryObj.id;
        picCropBtn.setAttribute('aria-pressed', String(activeCrop));
        picCropBtn.classList.toggle('bg-[#4F46E5]', activeCrop);
        picCropBtn.classList.toggle('text-white', activeCrop);
      }
    } else if (primaryObj?.type === 'shape' || primaryObj?.type === 'line') {
      if (shapeStrokeInput) shapeStrokeInput.value = primaryObj.strokeColor;
      if (shapeWidthInput) shapeWidthInput.value = String(primaryObj.strokeWidth);
      if (shapeDashSelect) shapeDashSelect.value = primaryObj.dashStyle;
      const isLine = primaryObj.type === 'line';
      shapeStartArrowWrap?.classList.toggle('hidden', !isLine);
      shapeEndArrowWrap?.classList.toggle('hidden', !isLine);
      if (isLine) {
        if (shapeStartArrow) shapeStartArrow.checked = primaryObj.startArrow;
        if (shapeEndArrow) shapeEndArrow.checked = primaryObj.endArrow;
      } else if (shapeFillInput && primaryObj.fillColor) {
        shapeFillInput.value = primaryObj.fillColor;
      }
    } else if (primaryObj?.type === 'table') {
      if (tblBoldHeader) tblBoldHeader.checked = Boolean(primaryObj.boldHeaderRow);
    }

    // Update Home font/paragraph buttons from active textbox or default
    const activeTb =
      (editingTextBoxId
        ? (doc.objects.find((o) => o.id === editingTextBoxId && o.type === 'textbox') as
            | TextBoxObject
            | undefined)
        : undefined) ??
      (primaryObj?.type === 'textbox' ? primaryObj : undefined);

    if (activeTb) {
      const totalLen = getPlainText(activeTb.paragraphs).length;
      const s =
        textSelectionRange && textSelectionRange.objectId === activeTb.id
          ? textSelectionRange.start
          : 0;
      const e =
        textSelectionRange && textSelectionRange.objectId === activeTb.id
          ? textSelectionRange.end
          : totalLen;
      const state = detectSelectionFormatState(activeTb.paragraphs, s, e, doc.defaultTextStyle);

      fontPickerHandle?.setCurrentFont(state.mixed.fontFamily ? '' : state.style.fontFamily);
      if (homeFontSize) homeFontSize.value = state.mixed.fontSize ? '' : String(state.style.fontSize);
      if (homeColorInput && !state.mixed.color) homeColorInput.value = state.style.color;
      if (mobSizeInput && !state.mixed.fontSize) mobSizeInput.value = String(state.style.fontSize);

      const toggleActive = (btn: HTMLButtonElement | null, on: boolean, mixed?: boolean) => {
        if (!btn) return;
        btn.setAttribute('aria-pressed', String(on && !mixed));
        btn.classList.toggle('bg-[#4F46E5]', on && !mixed);
        btn.classList.toggle('text-white', on && !mixed);
        btn.classList.toggle('opacity-60', Boolean(mixed));
      };
      toggleActive(homeBoldBtn, state.style.bold, state.mixed.bold);
      toggleActive(homeItalicBtn, state.style.italic, state.mixed.italic);
      toggleActive(homeUnderlineBtn, state.style.underline, state.mixed.underline);
      toggleActive(homeStrikeBtn, state.style.strike, state.mixed.strike);
      toggleActive(homeSubBtn, Boolean(state.style.subscript), state.mixed.subscript);
      toggleActive(homeSupBtn, Boolean(state.style.superscript), state.mixed.superscript);
      toggleActive(mobBoldBtn, state.style.bold, state.mixed.bold);
      toggleActive(mobItalicBtn, state.style.italic, state.mixed.italic);
      toggleActive(mobUnderlineBtn, state.style.underline, state.mixed.underline);

      homeAlignBtns.forEach((b) => {
        const isA = !state.mixedAlign && b.dataset.homeAlign === state.align;
        b.classList.toggle('bg-[#4F46E5]', isA);
        b.classList.toggle('text-white', isA);
      });
    } else {
      fontPickerHandle?.setCurrentFont(doc.defaultTextStyle.fontFamily);
      if (homeFontSize) homeFontSize.value = String(doc.defaultTextStyle.fontSize);
    }
  }

  function flushActiveTextBoxDom(): void {
    if (!editingTextBoxId) return;
    const editor = document.querySelector<HTMLElement>(`[data-textbox-editor="${editingTextBoxId}"]`);
    if (!editor) return;
    const doc = stack.getDocument();
    const tb = doc.objects.find(
      (o): o is TextBoxObject => o.id === editingTextBoxId && o.type === 'textbox'
    );
    if (!tb) return;
    const scale = viewer.getScale();
    const paras = extractParagraphsFromDom(editor, tb.paragraphs, doc.defaultTextStyle);
    const lines = measureDomLineBreaks(editor, paras, scale);
    const heightPt = Math.max(18, editor.scrollHeight / scale);
    stack.execute(
      new EditTextCommand(
        tb.id,
        paras,
        lines,
        heightPt,
        `tb:${tb.id}:${editingSessionCounter}`
      )
    );
  }

  function applyFontPatch(patch: Partial<TextRunStyle>): void {
    flushActiveTextBoxDom();
    const doc = stack.getDocument();
    const targets = doc.objects.filter(
      (o): o is TextBoxObject =>
        o.type === 'textbox' && (o.id === editingTextBoxId || selectedIds.has(o.id))
    );
    if (targets.length === 0) {
      // Update default style if no textbox is active
      stack.execute(new SetDefaultTextStyleCommand({ ...doc.defaultTextStyle, ...patch }));
      return;
    }

    const updates = targets.map((tb) => {
      const fullLen = getPlainText(tb.paragraphs).length;
      const useRange =
        textSelectionRange &&
        textSelectionRange.objectId === tb.id &&
        textSelectionRange.start !== textSelectionRange.end;
      const s = useRange ? textSelectionRange!.start : 0;
      const e = useRange ? textSelectionRange!.end : fullLen;
      return {
        objectId: tb.id,
        paragraphs: applyStyleToRange(tb.paragraphs, s, e, patch),
      };
    });

    stack.execute(new ApplyFormatCommand(updates));
  }

  function toggleBold(): void {
    flushActiveTextBoxDom();
    const doc = stack.getDocument();
    const tb = doc.objects.find(
      (o): o is TextBoxObject =>
        o.type === 'textbox' && (o.id === editingTextBoxId || selectedIds.has(o.id))
    );
    const cur = tb
      ? detectSelectionFormatState(
          tb.paragraphs,
          textSelectionRange?.start ?? 0,
          textSelectionRange?.end ?? getPlainText(tb.paragraphs).length,
          doc.defaultTextStyle
        ).style.bold
      : doc.defaultTextStyle.bold;
    applyFontPatch({ bold: !cur });
  }

  function toggleItalic(): void {
    flushActiveTextBoxDom();
    const doc = stack.getDocument();
    const tb = doc.objects.find(
      (o): o is TextBoxObject =>
        o.type === 'textbox' && (o.id === editingTextBoxId || selectedIds.has(o.id))
    );
    const cur = tb
      ? detectSelectionFormatState(
          tb.paragraphs,
          textSelectionRange?.start ?? 0,
          textSelectionRange?.end ?? getPlainText(tb.paragraphs).length,
          doc.defaultTextStyle
        ).style.italic
      : doc.defaultTextStyle.italic;
    applyFontPatch({ italic: !cur });
  }

  function toggleUnderline(): void {
    flushActiveTextBoxDom();
    const doc = stack.getDocument();
    const tb = doc.objects.find(
      (o): o is TextBoxObject =>
        o.type === 'textbox' && (o.id === editingTextBoxId || selectedIds.has(o.id))
    );
    const cur = tb
      ? detectSelectionFormatState(
          tb.paragraphs,
          textSelectionRange?.start ?? 0,
          textSelectionRange?.end ?? getPlainText(tb.paragraphs).length,
          doc.defaultTextStyle
        ).style.underline
      : doc.defaultTextStyle.underline;
    applyFontPatch({ underline: !cur });
  }

  function stepFontSize(delta: number): void {
    const cur = parseFloat(homeFontSize?.value || '12') || 12;
    const next = Math.max(6, Math.min(144, cur + delta));
    applyFontPatch({ fontSize: next });
  }

  function updateParagraphsOnSelected(
    mutator: (paras: RichParagraph[]) => RichParagraph[],
    label: string
  ): void {
    flushActiveTextBoxDom();
    const doc = stack.getDocument();
    const targets = doc.objects.filter(
      (o): o is TextBoxObject =>
        o.type === 'textbox' && (o.id === editingTextBoxId || selectedIds.has(o.id))
    );
    if (targets.length === 0) return;
    stack.execute(
      new ApplyFormatCommand(
        targets.map((tb) => ({ objectId: tb.id, paragraphs: mutator(tb.paragraphs) })),
        label
      )
    );
  }

  // Home tab listeners
  homeBoldBtn?.addEventListener('click', toggleBold);
  homeItalicBtn?.addEventListener('click', toggleItalic);
  homeUnderlineBtn?.addEventListener('click', toggleUnderline);
  homeStrikeBtn?.addEventListener('click', () => {
    const active = homeStrikeBtn.getAttribute('aria-pressed') === 'true';
    applyFontPatch({ strike: !active });
  });
  homeSubBtn?.addEventListener('click', () => {
    const active = homeSubBtn.getAttribute('aria-pressed') === 'true';
    applyFontPatch({ subscript: !active, superscript: false });
  });
  homeSupBtn?.addEventListener('click', () => {
    const active = homeSupBtn.getAttribute('aria-pressed') === 'true';
    applyFontPatch({ superscript: !active, subscript: false });
  });
  homeFontSize?.addEventListener('change', () => {
    const v = parseFloat(homeFontSize.value);
    if (isNaN(v) || v < 6 || v > 144) {
      showToast('Font size must be between 6 and 144 pt.', 'error');
      return;
    }
    applyFontPatch({ fontSize: v });
  });
  homeSizeUpBtn?.addEventListener('click', () => stepFontSize(2));
  homeSizeDownBtn?.addEventListener('click', () => stepFontSize(-2));
  homeColorInput?.addEventListener('input', () => applyFontPatch({ color: homeColorInput.value }));
  homeHighlightInput?.addEventListener('input', () =>
    applyFontPatch({ highlightColor: homeHighlightInput.value })
  );
  homeHighlightClearBtn?.addEventListener('click', () => applyFontPatch({ highlightColor: null }));
  homeClearFormatBtn?.addEventListener('click', () => {
    const def = stack.getDocument().defaultTextStyle;
    updateParagraphsOnSelected(
      (paras) => clearFormattingInRange(paras, 0, getPlainText(paras).length, def),
      'Clear formatting'
    );
  });
  homeSetDefaultBtn?.addEventListener('click', () => {
    const doc = stack.getDocument();
    const next: TextRunStyle = {
      ...doc.defaultTextStyle,
      fontFamily: homeFontInput?.value.trim() || doc.defaultTextStyle.fontFamily,
      fontSize: parseFloat(homeFontSize?.value || '') || doc.defaultTextStyle.fontSize,
    };
    stack.execute(new SetDefaultTextStyleCommand(next));
    showToast(`Default font set to ${next.fontFamily} ${next.fontSize} pt.`, 'success');
  });

  homeCaseSelect?.addEventListener('change', () => {
    const mode = homeCaseSelect.value as 'upper' | 'lower' | 'title' | '';
    homeCaseSelect.value = '';
    if (!mode) return;
    updateParagraphsOnSelected(
      (paras) => changeCaseInRange(paras, 0, getPlainText(paras).length, mode),
      'Change case'
    );
  });

  homeAlignBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      const align = btn.dataset.homeAlign as ParagraphAlign | undefined;
      if (!align) return;
      updateParagraphsOnSelected(
        (paras) => paras.map((p) => ({ ...p, align })),
        `Align ${align}`
      );
    });
  });

  homeBulletBtn?.addEventListener('click', () => {
    updateParagraphsOnSelected(
      (paras) =>
        paras.map((p) =>
          p.list?.type === 'bullet'
            ? (({ list: _l, ...rest }) => rest)(p)
            : { ...p, list: { type: 'bullet', style: 'disc', level: 0 } }
        ),
      'Toggle bullets'
    );
  });

  homeNumberBtn?.addEventListener('click', () => {
    updateParagraphsOnSelected(
      (paras) =>
        paras.map((p) =>
          p.list?.type === 'number'
            ? (({ list: _l, ...rest }) => rest)(p)
            : { ...p, list: { type: 'number', style: 'decimal', level: 0 } }
        ),
      'Toggle numbering'
    );
  });

  homeIndentBtn?.addEventListener('click', () =>
    updateParagraphsOnSelected((paras) => changeParagraphIndent(paras, 18), 'Increase indent')
  );
  homeOutdentBtn?.addEventListener('click', () =>
    updateParagraphsOnSelected((paras) => changeParagraphIndent(paras, -18), 'Decrease indent')
  );

  homeSpacingSelect?.addEventListener('change', () => {
    const spacing = parseFloat(homeSpacingSelect.value) || 1.15;
    updateParagraphsOnSelected(
      (paras) => paras.map((p) => ({ ...p, lineSpacing: spacing })),
      'Line spacing'
    );
  });

  homeStylePreset?.addEventListener('change', () => {
    const name = homeStylePreset.value;
    homeStylePreset.value = '';
    const preset = STYLE_PRESETS.find((s) => s.name === name);
    if (!preset) return;
    updateParagraphsOnSelected((paras) => applyParagraphPreset(paras, preset), `Style: ${name}`);
  });

  // Format Painter
  homePainterBtn?.addEventListener('click', () => {
    const doc = stack.getDocument();
    if (formatPainterStyle) {
      applyFontPatch(formatPainterStyle);
      formatPainterStyle = null;
      homePainterBtn.setAttribute('aria-pressed', 'false');
      homePainterBtn.classList.remove('bg-[#4F46E5]', 'text-white');
      return;
    }
    const tb = doc.objects.find(
      (o): o is TextBoxObject =>
        o.type === 'textbox' && (o.id === editingTextBoxId || selectedIds.has(o.id))
    );
    if (!tb) {
      showToast('Select text first to copy its formatting.', 'info');
      return;
    }
    const state = detectSelectionFormatState(
      tb.paragraphs,
      textSelectionRange?.start ?? 0,
      textSelectionRange?.end ?? getPlainText(tb.paragraphs).length,
      doc.defaultTextStyle
    );
    formatPainterStyle = { ...state.style };
    homePainterBtn.setAttribute('aria-pressed', 'true');
    homePainterBtn.classList.add('bg-[#4F46E5]', 'text-white');
    showToast('Format Painter active: click another text box or press Ctrl+Shift+V.', 'info');
  });

  // Clipboard (Copy / Cut / Paste objects)
  function copySelectedObjects(): void {
    const doc = stack.getDocument();
    const sel = doc.objects.filter((o) => selectedIds.has(o.id));
    if (sel.length === 0) return;
    objectClipboard = sel.map((o) => cloneObjectItem(o));
    showToast(`Copied ${sel.length} object(s).`, 'info');
  }

  function cutSelectedObjects(): void {
    copySelectedObjects();
    if (selectedIds.size > 0) {
      stack.execute(new DeleteObjectsCommand(Array.from(selectedIds)));
      selectedIds.clear();
    }
  }

  function pasteObjects(): void {
    if (objectClipboard.length === 0) return;
    const pid = getActivePageId() ?? stack.getDocument().pages[0]?.id;
    if (!pid) return;
    const cmd = new PasteObjectsCommand(objectClipboard, pid, 18);
    stack.execute(cmd);
    selectedIds.clear();
    cmd.getPastedIds().forEach((id) => selectedIds.add(id));
    viewer.refreshObjectLayers();
  }

  homeCopyBtn?.addEventListener('click', copySelectedObjects);
  homeCutBtn?.addEventListener('click', cutSelectedObjects);
  homePasteBtn?.addEventListener('click', pasteObjects);

  // Mobile Bar
  mobBoldBtn?.addEventListener('click', toggleBold);
  mobItalicBtn?.addEventListener('click', toggleItalic);
  mobUnderlineBtn?.addEventListener('click', toggleUnderline);
  mobSizeInput?.addEventListener('change', () => {
    const v = parseFloat(mobSizeInput.value);
    if (!isNaN(v) && v >= 6 && v <= 144) applyFontPatch({ fontSize: v });
  });
  mobColorInput?.addEventListener('input', () => applyFontPatch({ color: mobColorInput.value }));
  mobPicBtn?.addEventListener('click', () => insertPictureInput?.click());
  mobTbBtn?.addEventListener('click', () => {
    const pid = getActivePageId() ?? stack.getDocument().pages[0]?.id;
    if (!pid) return;
    const doc = stack.getDocument();
    const page = doc.pages.find((p) => p.id === pid);
    if (!page) return;
    const dims = getVisualPageDimensions(page);
    createClickTextBox(pid, 60, 120, Math.max(120, dims.width - 120));
  });

  // Mini Toolbar
  miniBoldBtn?.addEventListener('click', () => {
    toggleBold();
    miniToolbar?.classList.add('hidden');
  });
  miniItalicBtn?.addEventListener('click', () => {
    toggleItalic();
    miniToolbar?.classList.add('hidden');
  });
  miniUnderlineBtn?.addEventListener('click', () => {
    toggleUnderline();
    miniToolbar?.classList.add('hidden');
  });
  miniColorInput?.addEventListener('input', () => applyFontPatch({ color: miniColorInput.value }));
  miniHighlightInput?.addEventListener('input', () =>
    applyFontPatch({ highlightColor: miniHighlightInput.value })
  );

  // Paragraph Modal
  homeParaDialogBtn?.addEventListener('click', () => paraModal?.classList.remove('hidden'));
  paraCancelBtn?.addEventListener('click', () => paraModal?.classList.add('hidden'));
  paraForm?.addEventListener('submit', (e) => {
    e.preventDefault();
    const leftIndent = Math.max(0, Math.min(216, parseFloat(getById<HTMLInputElement>('para-left-indent')?.value || '0') || 0));
    const rightIndent = Math.max(0, Math.min(216, parseFloat(getById<HTMLInputElement>('para-right-indent')?.value || '0') || 0));
    const firstLineIndent = Math.max(-72, Math.min(144, parseFloat(getById<HTMLInputElement>('para-first-indent')?.value || '0') || 0));
    const lineSpacing = Math.max(0.8, Math.min(3, parseFloat(getById<HTMLInputElement>('para-line-spacing')?.value || '1.15') || 1.15));
    const spaceBefore = Math.max(0, Math.min(72, parseFloat(getById<HTMLInputElement>('para-space-before')?.value || '0') || 0));
    const spaceAfter = Math.max(0, Math.min(72, parseFloat(getById<HTMLInputElement>('para-space-after')?.value || '4') || 4));
    updateParagraphsOnSelected(
      (paras) =>
        paras.map((p) => ({
          ...p,
          leftIndent,
          rightIndent,
          firstLineIndent,
          lineSpacing,
          spaceBefore,
          spaceAfter,
        })),
      'Paragraph settings'
    );
    paraModal?.classList.add('hidden');
  });

  // Insert Pictures
  async function insertImageOnPage(pageId: string, file: File): Promise<void> {
    try {
      const norm = await normalizeImageFile(file);
      imageBuffers.set(norm.meta.id, norm.bytes);
      imageObjectUrls.set(norm.meta.id, norm.objectUrl);

      const doc = stack.getDocument();
      const page = doc.pages.find((p) => p.id === pageId) ?? doc.pages[0];
      if (!page) return;
      const dims = getVisualPageDimensions(page);
      const margins = getPageSectionMap(doc).get(page.id)?.section.margins ?? doc.defaultMargins ?? DEFAULT_MARGINS;
      const maxW = Math.max(60, dims.width - margins.left - margins.right);
      const maxH = Math.max(60, dims.height - margins.top - margins.bottom);

      let w = norm.meta.width * 0.75;
      let h = norm.meta.height * 0.75;
      const scaleDown = Math.min(1, maxW / Math.max(1, w), maxH / Math.max(1, h));
      w = Math.round(w * scaleDown);
      h = Math.round(h * scaleDown);

      const id = createObjectId('img');
      stack.execute(
        new InsertImageCommand(
          {
            id,
            type: 'image',
            assetId: norm.meta.id,
            pageId: page.id,
            x: Math.round((dims.width - w) / 2),
            y: Math.round((dims.height - h) / 2),
            width: w,
            height: h,
            rotation: 0,
            aspectLocked: true,
          },
          norm.meta
        )
      );
      selectedIds.clear();
      selectedIds.add(id);
      viewer.refreshObjectLayers();
      switchRibbonTab('picture');
      if (norm.meta.downscaledFrom) {
        showToast(
          `Inserted "${file.name}" (downscaled to ${norm.meta.width}×${norm.meta.height} px for export).`,
          'info'
        );
      } else {
        showToast(`Inserted "${file.name}".`, 'success');
      }
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : 'Failed to insert picture.', 'error');
    }
  }

  insertPictureBtn?.addEventListener('click', () => insertPictureInput?.click());
  insertPictureInput?.addEventListener('change', async () => {
    const file = insertPictureInput.files?.[0];
    insertPictureInput.value = '';
    if (!file) return;
    const pid = getActivePageId() ?? stack.getDocument().pages[0]?.id;
    if (pid) await insertImageOnPage(pid, file);
  });

  // Contextual Picture Format listeners
  picCropBtn?.addEventListener('click', () => {
    const id = Array.from(selectedIds)[0];
    if (!id) return;
    cropObjectId = cropObjectId === id ? null : id;
    syncToolbarState(stack.getDocument());
    viewer.refreshObjectLayers();
  });
  picRotLeftBtn?.addEventListener('click', () => {
    if (selectedIds.size > 0) stack.execute(new RotateObjectsCommand(Array.from(selectedIds), -90));
  });
  picRotRightBtn?.addEventListener('click', () => {
    if (selectedIds.size > 0) stack.execute(new RotateObjectsCommand(Array.from(selectedIds), 90));
  });
  const applyPicDims = (changed: 'w' | 'h') => {
    const doc = stack.getDocument();
    const obj = doc.objects.find((o) => selectedIds.has(o.id) && o.type === 'image') as ImageObject | undefined;
    if (!obj) return;
    const wVal = parseFloat(picWidthInput?.value || '') || obj.width;
    const hVal = parseFloat(picHeightInput?.value || '') || obj.height;
    const locked = picAspectLock?.checked ?? true;
    let nextW = Math.max(16, wVal);
    let nextH = Math.max(16, hVal);
    if (locked) {
      const ratio = obj.width / Math.max(1, obj.height);
      if (changed === 'w') nextH = Math.max(16, Math.round(nextW / ratio));
      else nextW = Math.max(16, Math.round(nextH * ratio));
    }
    stack.execute(new ResizeObjectsCommand([{ id: obj.id, x: obj.x, y: obj.y, width: nextW, height: nextH }]));
  };
  picWidthInput?.addEventListener('change', () => applyPicDims('w'));
  picHeightInput?.addEventListener('change', () => applyPicDims('h'));
  picReplaceBtn?.addEventListener('click', () => picReplaceInput?.click());
  picReplaceInput?.addEventListener('change', async () => {
    const file = picReplaceInput.files?.[0];
    picReplaceInput.value = '';
    const objId = Array.from(selectedIds)[0];
    if (!file || !objId) return;
    try {
      const norm = await normalizeImageFile(file);
      imageBuffers.set(norm.meta.id, norm.bytes);
      imageObjectUrls.set(norm.meta.id, norm.objectUrl);
      stack.execute(new ReplaceImageCommand(objId, norm.meta));
      showToast(`Replaced picture with "${file.name}".`, 'success');
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : 'Failed to replace picture.', 'error');
    }
  });

  // Insert Shapes & Lines
  insertShapeBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (insertShapeMenu) {
      const r = insertShapeBtn.getBoundingClientRect();
      insertShapeMenu.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - 200))}px`;
      insertShapeMenu.style.top = `${r.bottom + 4}px`;
    }
    insertShapeMenu?.classList.toggle('hidden');
  });
  document.addEventListener('click', () => insertShapeMenu?.classList.add('hidden'));

  insertShapeOpts.forEach((btn) => {
    btn.addEventListener('click', () => {
      insertShapeMenu?.classList.add('hidden');
      const kind = btn.dataset.shapeKind;
      const pid = getActivePageId() ?? stack.getDocument().pages[0]?.id;
      if (!kind || !pid) return;

      const id = createObjectId('shp');
      if (kind === 'line' || kind === 'arrow') {
        const lineObj: Omit<LineObject, 'zIndex'> = {
          id,
          type: 'line',
          pageId: pid,
          x: 120,
          y: 200,
          width: 160,
          height: 8,
          rotation: 0,
          x1: 120,
          y1: 200,
          x2: 280,
          y2: 200,
          strokeColor: '#4F46E5',
          strokeWidth: 2,
          dashStyle: 'solid',
          startArrow: false,
          endArrow: kind === 'arrow',
        };
        stack.execute(new InsertShapeCommand(lineObj));
      } else {
        const shpObj: Omit<ShapeObject, 'zIndex'> = {
          id,
          type: 'shape',
          pageId: pid,
          x: 140,
          y: 180,
          width: 140,
          height: 90,
          rotation: 0,
          shapeKind: kind as ShapeKind,
          fillColor: '#EEF2FF',
          strokeColor: '#4F46E5',
          strokeWidth: 1.5,
          dashStyle: 'solid',
        };
        stack.execute(new InsertShapeCommand(shpObj));
      }
      selectedIds.clear();
      selectedIds.add(id);
      viewer.refreshObjectLayers();
      switchRibbonTab('shape');
    });
  });

  // Contextual Shape Format listeners
  const updateShapeStyle = (patch: Partial<ShapeObject> & Partial<LineObject>) => {
    const id = Array.from(selectedIds)[0];
    if (id) stack.execute(new EditShapeStyleCommand(id, patch));
  };
  shapeFillInput?.addEventListener('input', () => updateShapeStyle({ fillColor: shapeFillInput.value }));
  shapeNoFillBtn?.addEventListener('click', () => updateShapeStyle({ fillColor: null }));
  shapeStrokeInput?.addEventListener('input', () => updateShapeStyle({ strokeColor: shapeStrokeInput.value }));
  shapeWidthInput?.addEventListener('change', () => {
    const w = Math.max(0.5, Math.min(16, parseFloat(shapeWidthInput.value) || 1.5));
    updateShapeStyle({ strokeWidth: w });
  });
  shapeDashSelect?.addEventListener('change', () =>
    updateShapeStyle({ dashStyle: shapeDashSelect.value as ShapeObject['dashStyle'] })
  );
  shapeStartArrow?.addEventListener('change', () =>
    updateShapeStyle({ startArrow: shapeStartArrow.checked })
  );
  shapeEndArrow?.addEventListener('change', () =>
    updateShapeStyle({ endArrow: shapeEndArrow.checked })
  );

  arrangeOpBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      const op = btn.dataset.arrangeOp as ArrangeOp | undefined;
      if (op && selectedIds.size > 0) {
        stack.execute(new ArrangeObjectsCommand(Array.from(selectedIds), op));
      }
    });
  });

  // Insert Table Hover Grid (10 x 8) & Custom Modal
  function createAndInsertTable(rowsCount: number, colsCount: number): void {
    const pid = getActivePageId() ?? stack.getDocument().pages[0]?.id;
    if (!pid) return;
    const doc = stack.getDocument();
    const page = doc.pages.find((p) => p.id === pid) ?? doc.pages[0];
    if (!page) return;
    const dims = getVisualPageDimensions(page);
    const margins = getPageSectionMap(doc).get(page.id)?.section.margins ?? doc.defaultMargins ?? DEFAULT_MARGINS;
    const availW = Math.max(120, dims.width - margins.left - margins.right);
    const colW = Math.round((availW / colsCount) * 10) / 10;
    const rowH = 26;

    const makeCell = (): TableCell => ({
      id: createObjectId('cell'),
      paragraphs: [createParagraph('', doc.defaultTextStyle)],
      vAlign: 'top',
      borders: {
        top: { enabled: true, color: '#111827', width: 0.75 },
        right: { enabled: true, color: '#111827', width: 0.75 },
        bottom: { enabled: true, color: '#111827', width: 0.75 },
        left: { enabled: true, color: '#111827', width: 0.75 },
      },
    });

    const rows = Array.from({ length: rowsCount }, () => ({
      id: createObjectId('row'),
      cells: Array.from({ length: colsCount }, makeCell),
    }));

    const id = createObjectId('tbl');
    stack.execute(
      new InsertTableCommand({
        id,
        type: 'table',
        pageId: pid,
        x: margins.left,
        y: margins.top + 20,
        width: colW * colsCount,
        height: rowH * rowsCount,
        rotation: 0,
        colWidths: Array.from({ length: colsCount }, () => colW),
        rowHeights: Array.from({ length: rowsCount }, () => rowH),
        rows,
      })
    );
    selectedIds.clear();
    selectedIds.add(id);
    editingTableCell = { tableId: id, rowIdx: 0, colIdx: 0 };
    viewer.refreshObjectLayers();
    viewer.focusTableCell(id, 0, 0);
    switchRibbonTab('table');
  }

  if (insertTableGrid) {
    for (let r = 1; r <= 8; r++) {
      for (let c = 1; c <= 10; c++) {
        const sq = document.createElement('button');
        sq.type = 'button';
        sq.className = 'w-4 h-4 border border-[#E9E5DC] dark:border-[#343A48] rounded-[2px] cursor-pointer';
        sq.dataset.tr = String(r);
        sq.dataset.tc = String(c);
        sq.addEventListener('mouseenter', () => {
          if (insertTableGridLabel) insertTableGridLabel.textContent = `${r} × ${c} Table`;
          insertTableGrid.querySelectorAll('button').forEach((b) => {
            const br = parseInt((b as HTMLElement).dataset.tr || '0', 10);
            const bc = parseInt((b as HTMLElement).dataset.tc || '0', 10);
            b.classList.toggle('bg-[#4F46E5]/30', br <= r && bc <= c);
            b.classList.toggle('border-[#4F46E5]', br <= r && bc <= c);
          });
        });
        sq.addEventListener('click', () => {
          insertTableMenu?.classList.add('hidden');
          createAndInsertTable(r, c);
        });
        insertTableGrid.appendChild(sq);
      }
    }
  }

  insertTableBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (insertTableMenu) {
      const r = insertTableBtn.getBoundingClientRect();
      insertTableMenu.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - 220))}px`;
      insertTableMenu.style.top = `${r.bottom + 4}px`;
    }
    insertTableMenu?.classList.toggle('hidden');
  });
  document.addEventListener('click', () => insertTableMenu?.classList.add('hidden'));
  insertTableCustomBtn?.addEventListener('click', () => {
    insertTableMenu?.classList.add('hidden');
    tableModal?.classList.remove('hidden');
  });
  tableModalCancel?.addEventListener('click', () => tableModal?.classList.add('hidden'));
  tableForm?.addEventListener('submit', (e) => {
    e.preventDefault();
    const cols = Math.max(1, Math.min(12, parseInt(getById<HTMLInputElement>('table-cols-input')?.value || '3', 10) || 3));
    const rows = Math.max(1, Math.min(30, parseInt(getById<HTMLInputElement>('table-rows-input')?.value || '3', 10) || 3));
    tableModal?.classList.add('hidden');
    createAndInsertTable(rows, cols);
  });

  // Contextual Table Layout listeners
  const mutateActiveTable = (label: string, fn: (t: TableObject) => TableObject) => {
    const tid = editingTableCell?.tableId ?? Array.from(selectedIds)[0];
    if (!tid) return;
    stack.execute(new EditTableCommand(tid, label, fn));
  };
  const makeBlankCell = (): TableCell => ({
    id: createObjectId('cell'),
    paragraphs: [createParagraph('', stack.getDocument().defaultTextStyle)],
    vAlign: 'top',
    borders: {
      top: { enabled: true, color: '#111827', width: 0.75 },
      right: { enabled: true, color: '#111827', width: 0.75 },
      bottom: { enabled: true, color: '#111827', width: 0.75 },
      left: { enabled: true, color: '#111827', width: 0.75 },
    },
  });

  tblRowAboveBtn?.addEventListener('click', () =>
    mutateActiveTable('Insert row above', (t) => {
      const rIdx = editingTableCell?.rowIdx ?? 0;
      const newRow = { id: createObjectId('row'), cells: t.colWidths.map(makeBlankCell) };
      t.rows.splice(rIdx, 0, newRow);
      t.rowHeights.splice(rIdx, 0, 26);
      t.height = t.rowHeights.reduce((a, b) => a + b, 0);
      return t;
    })
  );
  tblRowBelowBtn?.addEventListener('click', () =>
    mutateActiveTable('Insert row below', (t) => {
      const rIdx = (editingTableCell?.rowIdx ?? t.rows.length - 1) + 1;
      const newRow = { id: createObjectId('row'), cells: t.colWidths.map(makeBlankCell) };
      t.rows.splice(rIdx, 0, newRow);
      t.rowHeights.splice(rIdx, 0, 26);
      t.height = t.rowHeights.reduce((a, b) => a + b, 0);
      return t;
    })
  );
  tblColLeftBtn?.addEventListener('click', () =>
    mutateActiveTable('Insert column left', (t) => {
      const cIdx = editingTableCell?.colIdx ?? 0;
      t.colWidths.splice(cIdx, 0, 72);
      t.rows.forEach((r) => r.cells.splice(cIdx, 0, makeBlankCell()));
      t.width = t.colWidths.reduce((a, b) => a + b, 0);
      return t;
    })
  );
  tblColRightBtn?.addEventListener('click', () =>
    mutateActiveTable('Insert column right', (t) => {
      const cIdx = (editingTableCell?.colIdx ?? t.colWidths.length - 1) + 1;
      t.colWidths.splice(cIdx, 0, 72);
      t.rows.forEach((r) => r.cells.splice(cIdx, 0, makeBlankCell()));
      t.width = t.colWidths.reduce((a, b) => a + b, 0);
      return t;
    })
  );
  tblDelRowBtn?.addEventListener('click', () =>
    mutateActiveTable('Delete row', (t) => {
      if (t.rows.length <= 1) return t;
      const rIdx = editingTableCell?.rowIdx ?? t.rows.length - 1;
      t.rows.splice(rIdx, 1);
      t.rowHeights.splice(rIdx, 1);
      t.height = t.rowHeights.reduce((a, b) => a + b, 0);
      return t;
    })
  );
  tblDelColBtn?.addEventListener('click', () =>
    mutateActiveTable('Delete column', (t) => {
      if (t.colWidths.length <= 1) return t;
      const cIdx = editingTableCell?.colIdx ?? t.colWidths.length - 1;
      t.colWidths.splice(cIdx, 1);
      t.rows.forEach((r) => r.cells.splice(cIdx, 1));
      t.width = t.colWidths.reduce((a, b) => a + b, 0);
      return t;
    })
  );
  tblDelTableBtn?.addEventListener('click', () => {
    const tid = editingTableCell?.tableId ?? Array.from(selectedIds)[0];
    if (tid) {
      stack.execute(new DeleteObjectsCommand([tid]));
      selectedIds.delete(tid);
      editingTableCell = null;
      switchRibbonTab('home');
    }
  });
  tblValignSelect?.addEventListener('change', () =>
    mutateActiveTable('Cell alignment', (t) => {
      const r = editingTableCell?.rowIdx ?? 0;
      const c = editingTableCell?.colIdx ?? 0;
      if (t.rows[r]?.cells[c]) {
        t.rows[r].cells[c].vAlign = tblValignSelect.value as TableCell['vAlign'];
      }
      return t;
    })
  );
  tblBordersSelect?.addEventListener('change', () => {
    const mode = tblBordersSelect.value;
    mutateActiveTable('Table borders', (t) => {
      const maxR = t.rows.length - 1;
      const maxC = t.colWidths.length - 1;
      t.rows.forEach((row, rIdx) => {
        row.cells.forEach((cell, cIdx) => {
          const allOn = mode === 'all';
          const out = mode === 'outside';
          cell.borders = {
            top: { enabled: allOn || (out && rIdx === 0), color: '#111827', width: 0.75 },
            bottom: { enabled: allOn || (out && rIdx === maxR), color: '#111827', width: 0.75 },
            left: { enabled: allOn || (out && cIdx === 0), color: '#111827', width: 0.75 },
            right: { enabled: allOn || (out && cIdx === maxC), color: '#111827', width: 0.75 },
          };
        });
      });
      return t;
    });
  });
  tblShadingInput?.addEventListener('input', () =>
    mutateActiveTable('Cell shading', (t) => {
      const r = editingTableCell?.rowIdx ?? 0;
      const c = editingTableCell?.colIdx ?? 0;
      if (t.rows[r]?.cells[c]) t.rows[r].cells[c].shading = tblShadingInput.value;
      return t;
    })
  );
  tblBoldHeader?.addEventListener('change', () =>
    mutateActiveTable('Header row bold', (t) => {
      t.boldHeaderRow = tblBoldHeader.checked;
      return t;
    })
  );

  // Draw Text Box & Marquee Select Modes
  insertTextBoxModeBtn?.addEventListener('click', () => {
    drawTextBoxMode = !drawTextBoxMode;
    marqueeSelectMode = false;
    insertTextBoxModeBtn.setAttribute('aria-pressed', String(drawTextBoxMode));
    insertTextBoxModeBtn.classList.toggle('bg-[#4F46E5]', drawTextBoxMode);
    insertTextBoxModeBtn.classList.toggle('text-white', drawTextBoxMode);
    if (drawTextBoxMode) showToast('Drag on any page to draw a text box.', 'info');
  });

  layoutMarqueeBtn?.addEventListener('click', () => {
    marqueeSelectMode = !marqueeSelectMode;
    drawTextBoxMode = false;
    layoutMarqueeBtn.setAttribute('aria-pressed', String(marqueeSelectMode));
    layoutMarqueeBtn.classList.toggle('bg-[#4F46E5]', marqueeSelectMode);
    layoutMarqueeBtn.classList.toggle('text-white', marqueeSelectMode);
  });

  // Insert Plain Date & Symbols
  function insertPlainTextAtFocusOrBox(txt: string): void {
    if (editingTextBoxId) {
      document.execCommand('insertText', false, txt);
      return;
    }
    const pid = getActivePageId() ?? stack.getDocument().pages[0]?.id;
    if (!pid) return;
    const doc = stack.getDocument();
    const id = createObjectId('tb');
    stack.execute(
      new CreateTextBoxCommand({
        id,
        type: 'textbox',
        pageId: pid,
        x: 60,
        y: 120,
        width: 240,
        height: 24,
        rotation: 0,
        autoHeight: true,
        paragraphs: [createParagraph(txt, doc.defaultTextStyle)],
      })
    );
    selectedIds.clear();
    selectedIds.add(id);
    viewer.refreshObjectLayers();
  }

  insertPlainDateBtn?.addEventListener('click', () => {
    const now = new Date();
    const dd = String(now.getDate()).padStart(2, '0');
    const mm = String(now.getMonth() + 1).padStart(2, '0');
    insertPlainTextAtFocusOrBox(`${dd}/${mm}/${now.getFullYear()}`);
  });

  function renderSymbolsGrid(q: string): void {
    if (!symbolsGrid) return;
    symbolsGrid.innerHTML = '';
    const query = q.trim().toLowerCase();
    for (const sym of SYMBOLS_LIST) {
      if (query && !sym.name.includes(query) && !sym.ch.includes(query)) continue;
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = sym.ch;
      b.title = sym.name;
      b.className =
        'h-8 rounded border border-[#E9E5DC] dark:border-[#343A48] hover:bg-[#4F46E5] hover:text-white text-sm cursor-pointer';
      b.addEventListener('click', () => {
        symbolsModal?.classList.add('hidden');
        insertPlainTextAtFocusOrBox(sym.ch);
      });
      symbolsGrid.appendChild(b);
    }
  }
  insertSymbolBtn?.addEventListener('click', () => {
    renderSymbolsGrid('');
    symbolsModal?.classList.remove('hidden');
    symbolsSearch?.focus();
  });
  symbolsSearch?.addEventListener('input', () => renderSymbolsGrid(symbolsSearch.value));
  symbolsCloseBtn?.addEventListener('click', () => symbolsModal?.classList.add('hidden'));

  // Context menu
  document.addEventListener('click', () => contextMenu?.classList.add('hidden'));
  contextMenu?.querySelectorAll<HTMLButtonElement>('[data-ctx-action]').forEach((btn) => {
    btn.addEventListener('click', () => {
      contextMenu.classList.add('hidden');
      const act = btn.dataset.ctxAction;
      if (act === 'copy') copySelectedObjects();
      else if (act === 'cut') cutSelectedObjects();
      else if (act === 'paste') pasteObjects();
      else if (act === 'front' && selectedIds.size > 0)
        stack.execute(new ArrangeObjectsCommand(Array.from(selectedIds), 'bringToFront'));
      else if (act === 'back' && selectedIds.size > 0)
        stack.execute(new ArrangeObjectsCommand(Array.from(selectedIds), 'sendToBack'));
      else if (act === 'para') paraModal?.classList.remove('hidden');
      else if (act === 'delete' && selectedIds.size > 0) {
        stack.execute(new DeleteObjectsCommand(Array.from(selectedIds)));
        selectedIds.clear();
      }
    });
  });

  function createClickTextBox(pageId: string, x: number, y: number, width: number): void {
    const doc = stack.getDocument();
    const id = createObjectId('tb');
    editingSessionCounter += 1;
    editingTextBoxId = id;
    selectedIds.clear();
    selectedIds.add(id);
    stack.execute(
      new CreateTextBoxCommand({
        id,
        type: 'textbox',
        pageId,
        x,
        y,
        width,
        height: 22,
        rotation: 0,
        autoHeight: true,
        paragraphs: [createParagraph('', doc.defaultTextStyle)],
      })
    );
    switchRibbonTab('home');
    requestAnimationFrame(() => viewer.focusTextBoxEditor(id));
  }

  // Object Layer callbacks
  const layerCallbacks: ObjectLayerCallbacks = {
    getDocument: () => stack.getDocument(),
    getSelectedIds: () => selectedIds,
    getEditingTextBoxId: () => editingTextBoxId,
    getEditingTableCell: () => editingTableCell,
    isCropMode: (id) => cropObjectId === id,
    isDrawTextBoxMode: () => drawTextBoxMode,
    isMarqueeSelectMode: () => marqueeSelectMode,
    getImageObjectUrl: (assetId) => imageObjectUrls.get(assetId) ?? null,
    onSelectObjects: (ids, additive) => {
      if (!additive) selectedIds.clear();
      ids.forEach((id) => selectedIds.add(id));
      if (ids.length === 0) {
        editingTextBoxId = null;
        editingTableCell = null;
        cropObjectId = null;
        switchRibbonTab('home');
      } else {
        const doc = stack.getDocument();
        const primary = doc.objects.find((o) => selectedIds.has(o.id));
        if (primary?.type === 'image') switchRibbonTab('picture');
        else if (primary?.type === 'shape' || primary?.type === 'line') switchRibbonTab('shape');
        else if (primary?.type === 'table') switchRibbonTab('table');
        else if (primary?.type === 'textbox') switchRibbonTab('home');
      }
      syncToolbarState(stack.getDocument());
      viewer.refreshObjectLayers();
    },
    onCreateClickTextBox: (pageId, x, y, width) => createClickTextBox(pageId, x, y, width),
    onCreateDrawnTextBox: (pageId, x, y, width, height) => {
      drawTextBoxMode = false;
      insertTextBoxModeBtn?.setAttribute('aria-pressed', 'false');
      insertTextBoxModeBtn?.classList.remove('bg-[#4F46E5]', 'text-white');
      createClickTextBox(pageId, x, y, Math.max(90, width));
      void height;
    },
    onEnterTextBoxEdit: (objectId) => {
      if (editingTextBoxId !== objectId) {
        stack.sealCoalesce();
        editingSessionCounter += 1;
        editingTextBoxId = objectId;
        selectedIds.clear();
        selectedIds.add(objectId);
        switchRibbonTab('home');
        syncToolbarState(stack.getDocument());
      }
    },
    onCommitTextBoxEdit: (objectId, paragraphs, lines, heightPt, coalesce) => {
      const key = coalesce ? `tb:${objectId}:${editingSessionCounter}` : undefined;
      stack.execute(new EditTextCommand(objectId, paragraphs, lines, heightPt, key));
    },
    onExitTextBoxEdit: (objectId, removeIfEmpty) => {
      stack.sealCoalesce();
      if (editingTextBoxId === objectId) {
        editingTextBoxId = null;
      }
      miniToolbar?.classList.add('hidden');
      if (removeIfEmpty) {
        const exists = stack.getDocument().objects.some((o) => o.id === objectId);
        if (exists) {
          stack.execute(new DeleteObjectsCommand([objectId]));
          selectedIds.delete(objectId);
        }
      }
      syncToolbarState(stack.getDocument());
      viewer.refreshObjectLayers();
    },
    onTextSelectionChange: (objectId, startOffset, endOffset) => {
      textSelectionRange = { objectId, start: startOffset, end: endOffset };
      syncToolbarState(stack.getDocument());
      if (miniToolbar && startOffset !== endOffset) {
        const sel = window.getSelection();
        const rect = sel?.rangeCount ? sel.getRangeAt(0).getBoundingClientRect() : null;
        if (rect && rect.width > 0) {
          miniToolbar.style.left = `${Math.max(8, rect.left)}px`;
          miniToolbar.style.top = `${Math.max(8, rect.top - 36)}px`;
          miniToolbar.classList.remove('hidden');
        }
      } else {
        miniToolbar?.classList.add('hidden');
      }
    },
    onMoveObjects: (moves) => {
      stack.execute(new MoveObjectsCommand(moves));
    },
    onResizeObject: (id, x, y, width, height, extra) => {
      stack.execute(
        new ResizeObjectsCommand([
          {
            id,
            x,
            y,
            width,
            height,
            ...(extra?.x1 !== undefined ? { x1: extra.x1, y1: extra.y1, x2: extra.x2, y2: extra.y2 } : {}),
            ...(extra?.lines ? { committedLines: extra.lines } : {}),
          },
        ])
      );
    },
    onRotateObject: (id, deltaDeg) => stack.execute(new RotateObjectsCommand([id], deltaDeg)),
    onUpdateCrop: (id, crop: CropRect) => stack.execute(new CropImageCommand(id, crop)),
    onSelectTableCell: (tableId, rowIdx, colIdx) => {
      editingTableCell = { tableId, rowIdx, colIdx };
      switchRibbonTab('table');
    },
    onCommitTableCell: (tableId, rowIdx, colIdx, paragraphs, newRowHeightPt) => {
      stack.execute(
        new EditTableCommand(tableId, 'Edit table cell', (t) => {
          if (t.rows[rowIdx]?.cells[colIdx]) {
            t.rows[rowIdx].cells[colIdx].paragraphs = paragraphs;
          }
          t.rowHeights[rowIdx] = Math.max(t.rowHeights[rowIdx] ?? 24, newRowHeightPt);
          t.height = t.rowHeights.reduce((a, b) => a + b, 0);
          return t;
        })
      );
    },
    onTableTabNext: (tableId, rowIdx, colIdx, reverse) => {
      const tbl = stack.getDocument().objects.find((o) => o.id === tableId && o.type === 'table') as
        | TableObject
        | undefined;
      if (!tbl) return;
      const cols = tbl.colWidths.length;
      const rows = tbl.rows.length;
      let nr = rowIdx;
      let nc = colIdx + (reverse ? -1 : 1);
      if (nc >= cols) {
        nc = 0;
        nr += 1;
      } else if (nc < 0) {
        nc = cols - 1;
        nr -= 1;
      }
      if (nr >= rows) {
        // Tab in last cell adds a new row
        stack.execute(
          new EditTableCommand(tableId, 'Add table row', (t) => {
            t.rows.push({ id: createObjectId('row'), cells: t.colWidths.map(makeBlankCell) });
            t.rowHeights.push(26);
            t.height = t.rowHeights.reduce((a, b) => a + b, 0);
            return t;
          })
        );
        editingTableCell = { tableId, rowIdx: rows, colIdx: 0 };
        queueMicrotask(() => viewer.focusTableCell(tableId, rows, 0));
      } else if (nr >= 0) {
        editingTableCell = { tableId, rowIdx: nr, colIdx: nc };
        viewer.focusTableCell(tableId, nr, nc);
      }
    },
    onResizeTableTrack: (tableId, kind, idx, newSizePt) => {
      stack.execute(
        new EditTableCommand(tableId, `Resize ${kind}`, (t) => {
          if (kind === 'col' && t.colWidths[idx] !== undefined) {
            t.colWidths[idx] = newSizePt;
            t.width = t.colWidths.reduce((a, b) => a + b, 0);
          } else if (kind === 'row' && t.rowHeights[idx] !== undefined) {
            t.rowHeights[idx] = newSizePt;
            t.height = t.rowHeights.reduce((a, b) => a + b, 0);
          }
          return t;
        })
      );
    },
    onPasteImageFile: (pageId, file) => void insertImageOnPage(pageId, file),
    onContextMenu: (clientX, clientY, _objId, _pageId) => {
      if (!contextMenu) return;
      contextMenu.style.left = `${clientX}px`;
      contextMenu.style.top = `${clientY}px`;
      contextMenu.classList.remove('hidden');
    },
    onNotify: showToast,
    getPageSlotRects: () => viewer.getPageSlotRects(),
  };

  viewer.setObjectLayerCallbacks(layerCallbacks);

  // Global clipboard paste for images when not inside an input
  document.addEventListener('paste', (e) => {
    const activeEl = document.activeElement as HTMLElement | null;
    if (activeEl && (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA')) return;
    if (editingTextBoxId) return;
    const files = e.clipboardData?.files;
    if (files && files.length > 0) {
      const imgFile = Array.from(files).find((f) => f.type.startsWith('image/'));
      if (imgFile) {
        e.preventDefault();
        const pid = getActivePageId() ?? stack.getDocument().pages[0]?.id;
        if (pid) void insertImageOnPage(pid, imgFile);
      }
    }
  });

  // Word keyboard shortcuts for formatting, Delete, arrow nudge, Format Painter
  document.addEventListener('keydown', (e) => {
    const target = e.target as HTMLElement | null;
    const isInput = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT');
    if (isInput) return;

    const mod = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();

    if (mod && key === 'b') {
      e.preventDefault();
      toggleBold();
      return;
    }
    if (mod && key === 'i') {
      e.preventDefault();
      toggleItalic();
      return;
    }
    if (mod && key === 'u') {
      e.preventDefault();
      toggleUnderline();
      return;
    }
    if (mod && e.shiftKey && (e.key === '>' || e.key === '.')) {
      e.preventDefault();
      stepFontSize(2);
      return;
    }
    if (mod && e.shiftKey && (e.key === '<' || e.key === ',')) {
      e.preventDefault();
      stepFontSize(-2);
      return;
    }
    if (mod && key === '=') {
      e.preventDefault();
      applyFontPatch(e.shiftKey ? { superscript: true, subscript: false } : { subscript: true, superscript: false });
      return;
    }
    if (mod && key === 'l') {
      e.preventDefault();
      updateParagraphsOnSelected((p) => p.map((x) => ({ ...x, align: 'left' })), 'Align left');
      return;
    }
    if (mod && key === 'e') {
      e.preventDefault();
      updateParagraphsOnSelected((p) => p.map((x) => ({ ...x, align: 'center' })), 'Align center');
      return;
    }
    if (mod && key === 'r') {
      e.preventDefault();
      updateParagraphsOnSelected((p) => p.map((x) => ({ ...x, align: 'right' })), 'Align right');
      return;
    }
    if (mod && key === 'j') {
      e.preventDefault();
      updateParagraphsOnSelected((p) => p.map((x) => ({ ...x, align: 'justify' })), 'Justify');
      return;
    }
    if (mod && e.shiftKey && key === 'c') {
      e.preventDefault();
      homePainterBtn?.click();
      return;
    }
    if (mod && e.shiftKey && key === 'v' && formatPainterStyle) {
      e.preventDefault();
      homePainterBtn?.click();
      return;
    }

    // Object-level Delete, Copy, Cut, Paste, Arrow Nudge when NOT typing inside contenteditable
    if (!editingTextBoxId && !editingTableCell && selectedIds.size > 0) {
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        stack.execute(new DeleteObjectsCommand(Array.from(selectedIds)));
        selectedIds.clear();
        syncToolbarState(stack.getDocument());
      } else if (mod && key === 'c') {
        e.preventDefault();
        copySelectedObjects();
      } else if (mod && key === 'x') {
        e.preventDefault();
        cutSelectedObjects();
      } else if (mod && key === 'v') {
        e.preventDefault();
        pasteObjects();
      } else if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) {
        e.preventDefault();
        const step = e.shiftKey ? 10 : 1;
        const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
        const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
        const doc = stack.getDocument();
        const moves = doc.objects
          .filter((o) => selectedIds.has(o.id))
          .map((o) =>
            o.type === 'line'
              ? { id: o.id, pageId: o.pageId, x: o.x + dx, y: o.y + dy, x1: o.x1 + dx, y1: o.y1 + dy, x2: o.x2 + dx, y2: o.y2 + dy }
              : { id: o.id, pageId: o.pageId, x: Math.max(0, o.x + dx), y: Math.max(0, o.y + dy) }
          );
        if (moves.length > 0) stack.execute(new MoveObjectsCommand(moves));
      }
    }
  });

  return {
    syncFromDocument: (doc: EditorDocument) => {
      // Prune deleted object IDs from selection
      const validObjIds = new Set(doc.objects.map((o) => o.id));
      for (const id of Array.from(selectedIds)) {
        if (!validObjIds.has(id)) selectedIds.delete(id);
      }
      if (editingTextBoxId && !validObjIds.has(editingTextBoxId)) {
        editingTextBoxId = null;
      }
      syncToolbarState(doc);
    },
  };
}
