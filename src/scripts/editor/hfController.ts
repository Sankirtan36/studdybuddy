import type {
  EditorDocument,
  HFBlock,
  HFContent,
  HFFieldType,
  HFZoneName,
  ImageAssetMeta,
  NumberingConfig,
  NumberingFormat,
  TextRun,
  TextRunStyle,
} from './model/types';
import {
  DEFAULT_TEXT_STYLE,
  cloneHFContent,
  getPageSectionMap,
} from './model/sections';
import { formatPageNumber, resolveNumbering } from './model/numbering';
import {
  expandTemplateText,
  resolveHeaderFooterDetails,
  type HFKind,
} from './model/headerFooter';
import type { CommandStack } from './commands/commandStack';
import {
  InsertHeaderFooterImageCommand,
  InsertSectionBreakCommand,
  RemoveSectionBreakCommand,
  SetHeaderFooterContentCommand,
  SetHeaderFooterOptionsCommand,
  SetNumberingConfigCommand,
  SetSectionMarginsCommand,
} from './commands/sectionCommands';
import type { PdfViewer } from './render/pdfViewer';
import { createFontPicker } from './fonts/fontPicker';

function getById<T extends HTMLElement>(id: string): T | null {
  return document.getElementById(id) as T | null;
}

export interface HFControllerOptions {
  stack: CommandStack;
  viewer: PdfViewer;
  getActivePageId: () => string | null;
  imageBuffers: Map<string, ArrayBuffer>;
  imageObjectUrls: Map<string, string>;
  showToast: (msg: string, kind?: 'info' | 'success' | 'error') => void;
}

export interface HFControllerHandle {
  enterEditMode: (pageId: string, kind: HFKind, zone?: HFZoneName) => void;
  exitEditMode: () => void;
  isEditing: () => boolean;
  switchRibbonTab: (tabName: string) => void;
  openPageNumberModal: () => void;
  syncFromDocument: (doc: EditorDocument) => void;
  updateStatusBarSection: (doc: EditorDocument) => void;
}

export function initHeaderFooterController(opts: HFControllerOptions): HFControllerHandle {
  const { stack, viewer, getActivePageId, imageBuffers, imageObjectUrls, showToast } = opts;

  const ribbonTabs = document.querySelectorAll<HTMLButtonElement>('.editor-ribbon-tab');
  const ribbonPanels = document.querySelectorAll<HTMLElement>('[data-ribbon-panel]');
  const hfRibbonTab = getById<HTMLButtonElement>('editor-hf-ribbon-tab');
  const hfContextBadge = getById<HTMLElement>('editor-hf-context-badge');
  const sectionStatusEl = getById<HTMLElement>('editor-section-status');

  // Insert tab controls
  const insertHeaderBtn = getById<HTMLButtonElement>('editor-insert-header-btn');
  const insertFooterBtn = getById<HTMLButtonElement>('editor-insert-footer-btn');
  const pnGalleryBtn = getById<HTMLButtonElement>('editor-pn-gallery-btn');
  const pnGalleryMenu = getById<HTMLElement>('editor-pn-gallery-menu');
  const pnPresetBtns = document.querySelectorAll<HTMLButtonElement>('.pn-preset-btn');
  const pnFormatOpenBtn = getById<HTMLButtonElement>('editor-pn-format-open-btn');
  const insertDateBtn = getById<HTMLButtonElement>('editor-insert-date-btn');

  // Layout tab controls
  const insertSectionBtn = getById<HTMLButtonElement>('editor-insert-section-btn');
  const removeSectionBtn = getById<HTMLButtonElement>('editor-remove-section-btn');
  const marginsSelect = getById<HTMLSelectElement>('editor-margins-select');

  // Header & Footer contextual tab controls
  const hfCloseBtn = getById<HTMLButtonElement>('hf-close-btn');
  const hfDiffFirst = getById<HTMLInputElement>('hf-diff-first');
  const hfDiffOddEven = getById<HTMLInputElement>('hf-diff-odd-even');
  const hfLinkPrevWrap = getById<HTMLElement>('hf-link-prev-wrap');
  const hfLinkPrev = getById<HTMLInputElement>('hf-link-prev');
  const hfDistanceInput = getById<HTMLInputElement>('hf-distance-input');
  const hfInsertPageBtn = getById<HTMLButtonElement>('hf-insert-page-btn');
  const hfInsertPagesBtn = getById<HTMLButtonElement>('hf-insert-pages-btn');
  const hfInsertDateBtn = getById<HTMLButtonElement>('hf-insert-date-btn');
  const hfInsertImageBtn = getById<HTMLButtonElement>('hf-insert-image-btn');
  const hfInsertImageInput = getById<HTMLInputElement>('hf-insert-image-input');

  const hfZoneBtns = document.querySelectorAll<HTMLButtonElement>('.hf-zone-btn');
  const hfZoneTextInput = getById<HTMLInputElement>('hf-zone-text-input');
  const hfFontInput = getById<HTMLInputElement>('hf-font-input');
  const hfFontToggle = getById<HTMLButtonElement>('hf-font-toggle');
  const hfFontDropdown = getById<HTMLElement>('hf-font-dropdown');
  const hfFontSize = getById<HTMLInputElement>('hf-font-size');
  const hfBoldBtn = getById<HTMLButtonElement>('hf-bold-btn');
  const hfItalicBtn = getById<HTMLButtonElement>('hf-italic-btn');
  const hfUnderlineBtn = getById<HTMLButtonElement>('hf-underline-btn');
  const hfStrikeBtn = getById<HTMLButtonElement>('hf-strike-btn');
  const hfColorInput = getById<HTMLInputElement>('hf-color-input');

  // Page Number Modal
  const pnModal = getById<HTMLElement>('editor-pn-modal');
  const pnForm = getById<HTMLFormElement>('editor-pn-form');
  const pnSectionBadge = getById<HTMLElement>('pn-section-badge');
  const pnEnabled = getById<HTMLInputElement>('pn-enabled');
  const pnFormat = getById<HTMLSelectElement>('pn-format');
  const pnPosition = getById<HTMLSelectElement>('pn-position');
  const pnAlign = getById<HTMLSelectElement>('pn-align');
  const pnTemplate = getById<HTMLInputElement>('pn-template');
  const pnContinueWrap = getById<HTMLElement>('pn-continue-wrap');
  const pnContinue = getById<HTMLInputElement>('pn-continue');
  const pnStartAt = getById<HTMLInputElement>('pn-start-at');
  const pnHideFirst = getById<HTMLInputElement>('pn-hide-first');
  const pnLivePreview = getById<HTMLElement>('pn-live-preview');
  const pnCancelBtn = getById<HTMLButtonElement>('pn-cancel-btn');

  let editingState: {
    active: boolean;
    pageId: string;
    kind: HFKind;
    zone: HFZoneName;
    sessionNum: number;
  } = {
    active: false,
    pageId: '',
    kind: 'header',
    zone: 'left',
    sessionNum: 1,
  };

  let currentStyle: TextRunStyle = { ...DEFAULT_TEXT_STYLE };

  function switchRibbonTab(tabName: string): void {
    ribbonTabs.forEach((btn) => {
      const isTarget = btn.dataset.ribbonTab === tabName;
      btn.setAttribute('aria-selected', String(isTarget));
      if (isTarget) {
        btn.classList.add(
          'font-semibold',
          'text-[#4F46E5]',
          'dark:text-[#A5A0FF]',
          'bg-[#F7F5EF]',
          'dark:bg-[#171923]',
          'border',
          'border-b-0',
          'border-[#E9E5DC]',
          'dark:border-[#343A48]'
        );
        btn.classList.remove('font-medium', 'text-[#656873]', 'dark:text-[#A1A1AA]');
      } else {
        btn.classList.remove(
          'font-semibold',
          'text-[#4F46E5]',
          'dark:text-[#A5A0FF]',
          'bg-[#F7F5EF]',
          'dark:bg-[#171923]',
          'border',
          'border-b-0',
          'border-[#E9E5DC]',
          'dark:border-[#343A48]'
        );
        btn.classList.add('font-medium', 'text-[#656873]', 'dark:text-[#A1A1AA]');
      }
    });
    ribbonPanels.forEach((panel) => {
      panel.classList.toggle('hidden', panel.dataset.ribbonPanel !== tabName);
    });
  }

  ribbonTabs.forEach((btn) => {
    btn.addEventListener('click', () => {
      const tab = btn.dataset.ribbonTab;
      if (tab) switchRibbonTab(tab);
    });
  });

  function getActiveSectionInfo(doc: EditorDocument) {
    const pid = editingState.active && editingState.pageId ? editingState.pageId : getActivePageId();
    const targetPid = pid ?? doc.pages[0]?.id;
    if (!targetPid) return null;
    const map = getPageSectionMap(doc);
    return { pageId: targetPid, info: map.get(targetPid) ?? null };
  }

  let hfFontPicker: ReturnType<typeof createFontPicker> | null = null;
  if (hfFontInput && hfFontToggle && hfFontDropdown) {
    hfFontPicker = createFontPicker({
      inputEl: hfFontInput,
      toggleBtn: hfFontToggle,
      dropdownEl: hfFontDropdown,
      getDocumentFonts: () => [stack.getDocument().defaultTextStyle.fontFamily],
      getRecentFonts: () => ['Times New Roman', 'Calibri', 'Arial', 'Courier New'],
      getUploadedFonts: () =>
        Object.values(stack.getDocument().uploadedFonts ?? {}).map((u) => u.family),
      onSelectFont: (fam) => applyStyleChange({ fontFamily: fam }),
      onUploadFontClick: () => getById<HTMLInputElement>('editor-upload-font-input')?.click(),
      onNotify: showToast,
    });
  }

  function syncFormattingButtons(): void {
    const toggleBtn = (btn: HTMLButtonElement | null, active: boolean) => {
      if (!btn) return;
      btn.setAttribute('aria-pressed', String(active));
      btn.classList.toggle('bg-[#4F46E5]', active);
      btn.classList.toggle('text-white', active);
    };
    toggleBtn(hfBoldBtn, currentStyle.bold);
    toggleBtn(hfItalicBtn, currentStyle.italic);
    toggleBtn(hfUnderlineBtn, currentStyle.underline);
    toggleBtn(hfStrikeBtn, currentStyle.strike);
    hfFontPicker?.setCurrentFont(currentStyle.fontFamily);
    if (hfFontSize) hfFontSize.value = String(currentStyle.fontSize);
    if (hfColorInput) hfColorInput.value = currentStyle.color;
  }

  function extractZoneText(blocks: HFBlock[]): { text: string; firstRunStyle: TextRunStyle | null } {
    let text = '';
    let firstStyle: TextRunStyle | null = null;
    for (const b of blocks) {
      if (b.type === 'text') {
        for (const r of b.runs) {
          if (!firstStyle) firstStyle = { ...r };
          text += r.text;
        }
      }
    }
    return { text, firstRunStyle: firstStyle };
  }

  function syncEditPanelFromDoc(doc: EditorDocument): void {
    const activeSec = getActiveSectionInfo(doc);
    if (activeSec?.info && marginsSelect) {
      const topM = activeSec.info.section.margins?.top ?? doc.defaultMargins.top;
      marginsSelect.value = String(topM);
    }

    if (!editingState.active) return;
    const targetPid = editingState.pageId || getActivePageId() || doc.pages[0]?.id;
    if (!targetPid) return;

    const secInfo = getPageSectionMap(doc).get(targetPid);
    const details = resolveHeaderFooterDetails(doc, targetPid, editingState.kind);
    if (!secInfo || !details) return;

    const variantLabel =
      details.variant === 'first'
        ? 'First Page'
        : details.variant === 'odd'
          ? 'Odd Page'
          : details.variant === 'even'
            ? 'Even Page'
            : 'Default';
    const linkedSuffix = details.isLinked
      ? ` · Same as previous (editing Section ${details.sourceSectionIndex + 1})`
      : '';

    if (hfContextBadge) {
      hfContextBadge.classList.remove('hidden');
      hfContextBadge.textContent = `${editingState.kind === 'header' ? 'Header' : 'Footer'} - Section ${secInfo.sectionIndex + 1} - ${variantLabel}${linkedSuffix}`;
    }

    if (hfDiffFirst) hfDiffFirst.checked = details.config.differentFirstPage;
    if (hfDiffOddEven) hfDiffOddEven.checked = details.config.differentOddEven;
    if (hfDistanceInput) hfDistanceInput.value = String(details.config.distanceFromEdge);
    if (hfLinkPrevWrap && hfLinkPrev) {
      hfLinkPrevWrap.classList.toggle('hidden', secInfo.sectionIndex === 0);
      hfLinkPrev.checked = secInfo.section[editingState.kind].linkToPrevious;
    }

    hfZoneBtns.forEach((btn) => {
      const isZ = btn.dataset.hfZoneBtn === editingState.zone;
      btn.classList.toggle('bg-[#4F46E5]', isZ);
      btn.classList.toggle('text-white', isZ);
      btn.classList.toggle('font-semibold', isZ);
    });

    const zoneBlocks = details.content[editingState.zone];
    const { text, firstRunStyle } = extractZoneText(zoneBlocks);
    if (hfZoneTextInput && document.activeElement !== hfZoneTextInput) {
      hfZoneTextInput.value = text;
    }
    if (firstRunStyle) {
      currentStyle = { ...firstRunStyle };
      syncFormattingButtons();
    }
  }

  function enterEditMode(pageId: string, kind: HFKind, zone: HFZoneName = 'left'): void {
    stack.sealCoalesce();
    editingState = {
      active: true,
      pageId,
      kind,
      zone,
      sessionNum: editingState.sessionNum + 1,
    };
    hfRibbonTab?.classList.remove('hidden');
    switchRibbonTab('hf');
    viewer.setHFEditState({ active: true, pageId, kind, zone });
    syncEditPanelFromDoc(stack.getDocument());
    if (hfZoneTextInput && window.innerWidth >= 640) {
      hfZoneTextInput.focus();
    }
  }

  function exitEditMode(): void {
    if (!editingState.active) return;
    stack.sealCoalesce();
    editingState.active = false;
    hfRibbonTab?.classList.add('hidden');
    hfContextBadge?.classList.add('hidden');
    switchRibbonTab('home');
    viewer.setHFEditState(null);
  }

  function updateStatusBarSection(doc: EditorDocument): void {
    if (!sectionStatusEl) return;
    const pid = getActivePageId() ?? doc.pages[0]?.id;
    if (!pid) {
      sectionStatusEl.textContent = '';
      return;
    }
    const secInfo = getPageSectionMap(doc).get(pid);
    const numInfo = resolveNumbering(doc).get(pid);
    if (!secInfo) {
      sectionStatusEl.textContent = '';
      return;
    }
    const numLabel = numInfo?.displayNumber ? ` · No. ${numInfo.displayNumber}` : ' · Unnumbered';
    sectionStatusEl.textContent = `Section ${secInfo.sectionIndex + 1} of ${doc.sections.length}${numLabel}`;
  }

  function applyZoneUpdate(
    updater: (content: HFContent, zone: HFZoneName) => HFContent,
    coalesce = false
  ): void {
    const doc = stack.getDocument();
    const targetPid = editingState.pageId || getActivePageId() || doc.pages[0]?.id;
    if (!targetPid) return;

    const details = resolveHeaderFooterDetails(doc, targetPid, editingState.kind);
    if (!details) return;

    const baseContent = cloneHFContent(details.content);
    const nextContent = updater(baseContent, editingState.zone);
    const coalesceKey = coalesce
      ? `hf:${details.sourceSectionId}:${editingState.kind}:${details.variant}:${editingState.zone}:${editingState.sessionNum}`
      : undefined;

    stack.execute(
      new SetHeaderFooterContentCommand(
        details.sourceSectionId,
        editingState.kind,
        details.variant,
        nextContent,
        coalesceKey
      )
    );
  }

  // Zone text typing (coalesced into one undo step per editing session)
  hfZoneTextInput?.addEventListener('input', () => {
    const val = hfZoneTextInput.value;
    applyZoneUpdate((content, zone) => {
      const nonTextBlocks = content[zone].filter((b) => b.type !== 'text');
      const nextRun: TextRun = { ...currentStyle, text: val };
      const textBlocks: HFBlock[] = val.length > 0 ? [{ type: 'text', runs: [nextRun] }] : [];
      return {
        ...content,
        [zone]: [...textBlocks, ...nonTextBlocks],
      };
    }, true);
  });

  // Formatting controls update active zone's text runs + currentStyle
  function applyStyleChange(patch: Partial<TextRunStyle>): void {
    currentStyle = { ...currentStyle, ...patch };
    syncFormattingButtons();
    if (!editingState.active) return;

    stack.sealCoalesce();
    applyZoneUpdate((content, zone) => {
      const updated = content[zone].map((b) => {
        if (b.type === 'text') {
          return {
            type: 'text' as const,
            runs: b.runs.map((r) => ({ ...r, ...patch })),
          };
        }
        if (b.type === 'field') {
          return {
            ...b,
            style: { ...(b.style ?? {}), ...patch },
          };
        }
        return b;
      });
      return { ...content, [zone]: updated };
    }, false);
  }

  hfFontSize?.addEventListener('change', () => {
    const parsed = parseInt(hfFontSize.value, 10);
    if (isNaN(parsed) || parsed < 6 || parsed > 28) {
      showToast('Font size must be between 6 and 28 pt.', 'error');
      hfFontSize.value = String(currentStyle.fontSize);
      return;
    }
    applyStyleChange({ fontSize: parsed });
  });
  hfBoldBtn?.addEventListener('click', () => applyStyleChange({ bold: !currentStyle.bold }));
  hfItalicBtn?.addEventListener('click', () => applyStyleChange({ italic: !currentStyle.italic }));
  hfUnderlineBtn?.addEventListener('click', () =>
    applyStyleChange({ underline: !currentStyle.underline })
  );
  hfStrikeBtn?.addEventListener('click', () => applyStyleChange({ strike: !currentStyle.strike }));
  hfColorInput?.addEventListener('input', () => applyStyleChange({ color: hfColorInput.value }));

  // Zone selector buttons
  hfZoneBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      const z = btn.dataset.hfZoneBtn as HFZoneName | undefined;
      if (!z) return;
      stack.sealCoalesce();
      editingState.zone = z;
      editingState.sessionNum += 1;
      viewer.setHFEditState({
        active: true,
        pageId: editingState.pageId,
        kind: editingState.kind,
        zone: z,
      });
      syncEditPanelFromDoc(stack.getDocument());
      hfZoneTextInput?.focus();
    });
  });

  // Header/Footer options
  hfCloseBtn?.addEventListener('click', exitEditMode);

  hfDiffFirst?.addEventListener('change', () => {
    const doc = stack.getDocument();
    const details = resolveHeaderFooterDetails(doc, editingState.pageId, editingState.kind);
    if (!details) return;
    stack.execute(
      new SetHeaderFooterOptionsCommand(details.sourceSectionId, editingState.kind, {
        differentFirstPage: hfDiffFirst.checked,
      })
    );
  });

  hfDiffOddEven?.addEventListener('change', () => {
    const doc = stack.getDocument();
    const details = resolveHeaderFooterDetails(doc, editingState.pageId, editingState.kind);
    if (!details) return;
    stack.execute(
      new SetHeaderFooterOptionsCommand(details.sourceSectionId, editingState.kind, {
        differentOddEven: hfDiffOddEven.checked,
      })
    );
  });

  hfLinkPrev?.addEventListener('change', () => {
    const doc = stack.getDocument();
    const secInfo = getPageSectionMap(doc).get(editingState.pageId);
    if (!secInfo || secInfo.sectionIndex === 0) return;
    stack.execute(
      new SetHeaderFooterOptionsCommand(secInfo.section.id, editingState.kind, {
        linkToPrevious: hfLinkPrev.checked,
      })
    );
  });

  hfDistanceInput?.addEventListener('change', () => {
    const val = parseFloat(hfDistanceInput.value);
    if (isNaN(val) || val < 8 || val > 144) {
      showToast('Distance from edge must be between 8 and 144 pt.', 'error');
      syncEditPanelFromDoc(stack.getDocument());
      return;
    }
    const doc = stack.getDocument();
    const details = resolveHeaderFooterDetails(doc, editingState.pageId, editingState.kind);
    if (!details) return;
    stack.execute(
      new SetHeaderFooterOptionsCommand(details.sourceSectionId, editingState.kind, {
        distanceFromEdge: val,
      })
    );
  });

  function insertFieldIntoActiveZone(field: HFFieldType): void {
    stack.sealCoalesce();
    applyZoneUpdate((content, zone) => ({
      ...content,
      [zone]: [...content[zone], { type: 'field', field, style: { ...currentStyle } }],
    }));
  }

  hfInsertPageBtn?.addEventListener('click', () => insertFieldIntoActiveZone('page'));
  hfInsertPagesBtn?.addEventListener('click', () => insertFieldIntoActiveZone('pages'));
  hfInsertDateBtn?.addEventListener('click', () => insertFieldIntoActiveZone('date'));

  // Insert Logo/Image
  hfInsertImageBtn?.addEventListener('click', () => hfInsertImageInput?.click());
  hfInsertImageInput?.addEventListener('change', async () => {
    const file = hfInsertImageInput.files?.[0];
    hfInsertImageInput.value = '';
    if (!file) return;
    if (file.type !== 'image/png' && file.type !== 'image/jpeg') {
      showToast('Only PNG and JPEG images are supported for logos.', 'error');
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      showToast('Logo image must be 2 MB or smaller.', 'error');
      return;
    }

    try {
      const buf = await file.arrayBuffer();
      const assetId = `img-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const blob = new Blob([buf], { type: file.type });
      const objUrl = URL.createObjectURL(blob);

      const dims = await new Promise<{ w: number; h: number }>((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve({ w: img.naturalWidth, h: img.naturalHeight });
        img.onerror = () => reject(new Error('Could not decode image file.'));
        img.src = objUrl;
      });

      imageBuffers.set(assetId, buf);
      imageObjectUrls.set(assetId, objUrl);

      // Lock aspect ratio and constrain header logo height to <= 28 pt
      const targetHeight = Math.min(28, Math.max(14, dims.h * 0.25));
      const aspect = dims.w / Math.max(1, dims.h);
      const targetWidth = Math.round(targetHeight * aspect * 10) / 10;

      const doc = stack.getDocument();
      const targetPid = editingState.pageId || getActivePageId() || doc.pages[0]?.id;
      if (!targetPid) return;
      const details = resolveHeaderFooterDetails(doc, targetPid, editingState.kind);
      if (!details) return;

      const meta: ImageAssetMeta = {
        id: assetId,
        name: file.name,
        mimeType: file.type,
        width: dims.w,
        height: dims.h,
        sizeBytes: file.size,
      };

      stack.execute(
        new InsertHeaderFooterImageCommand(
          details.sourceSectionId,
          editingState.kind,
          details.variant,
          editingState.zone,
          meta,
          targetWidth,
          targetHeight
        )
      );
      showToast(`Inserted logo "${file.name}".`, 'success');
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : 'Failed to insert image.', 'error');
    }
  });

  // Insert tab triggers
  insertHeaderBtn?.addEventListener('click', () => {
    const pid = getActivePageId() ?? stack.getDocument().pages[0]?.id;
    if (pid) enterEditMode(pid, 'header', 'left');
  });

  insertFooterBtn?.addEventListener('click', () => {
    const pid = getActivePageId() ?? stack.getDocument().pages[0]?.id;
    if (pid) enterEditMode(pid, 'footer', 'left');
  });

  insertDateBtn?.addEventListener('click', () => {
    const pid = getActivePageId() ?? stack.getDocument().pages[0]?.id;
    if (!pid) return;
    if (!editingState.active) {
      enterEditMode(pid, 'header', 'right');
    }
    insertFieldIntoActiveZone('date');
  });

  // Page Number Gallery
  pnGalleryBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    const isHidden = pnGalleryMenu?.classList.contains('hidden');
    if (isHidden && pnGalleryMenu) {
      const r = pnGalleryBtn.getBoundingClientRect();
      pnGalleryMenu.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - 230))}px`;
      pnGalleryMenu.style.top = `${r.bottom + 4}px`;
    }
    pnGalleryMenu?.classList.toggle('hidden', !isHidden);
    pnGalleryBtn.setAttribute('aria-expanded', String(Boolean(isHidden)));
  });

  document.addEventListener('click', () => {
    if (pnGalleryMenu && !pnGalleryMenu.classList.contains('hidden')) {
      pnGalleryMenu.classList.add('hidden');
      pnGalleryBtn?.setAttribute('aria-expanded', 'false');
    }
  });

  pnPresetBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      pnGalleryMenu?.classList.add('hidden');
      const preset = btn.dataset.pnPreset;
      if (!preset) return;
      const [pos, align] = preset.split(':') as ['header' | 'footer', HFZoneName];
      const doc = stack.getDocument();
      const activeSec = getActiveSectionInfo(doc);
      if (!activeSec?.info) return;
      const sec = activeSec.info.section;
      stack.execute(
        new SetNumberingConfigCommand(sec.id, {
          ...sec.numbering,
          enabled: true,
          position: pos,
          align,
        })
      );
      showToast(`Page numbers set to ${pos} (${align}).`, 'success');
    });
  });

  // Page Number Format Modal
  function updatePNLivePreview(): void {
    if (!pnLivePreview || !pnFormat || !pnStartAt || !pnTemplate || !pnEnabled) return;
    if (!pnEnabled.checked) {
      pnLivePreview.textContent = 'Disabled (no numbers shown)';
      return;
    }
    const fmt = pnFormat.value as NumberingFormat;
    const start = Math.max(1, parseInt(pnStartAt.value, 10) || 1);
    const tpl = pnTemplate.value || '{page}';
    const samples = [0, 1, 2].map((offset) => {
      const formatted = formatPageNumber(start + offset, fmt);
      return expandTemplateText(tpl, {
        displayNumber: formatted,
        totalPages: stack.getDocument().pages.length,
        sectionPages: 3,
      });
    });
    if (pnHideFirst?.checked) {
      samples[0] = '(hidden)';
    }
    pnLivePreview.textContent = samples.join(', ');
  }

  function openPNModal(): void {
    const doc = stack.getDocument();
    const activeSec = getActiveSectionInfo(doc);
    if (!activeSec?.info || !pnModal) return;
    const { section, sectionIndex } = activeSec.info;
    const cfg = section.numbering;

    if (pnSectionBadge) pnSectionBadge.textContent = `Section ${sectionIndex + 1}`;
    if (pnEnabled) pnEnabled.checked = cfg.enabled;
    if (pnFormat) pnFormat.value = cfg.format;
    if (pnPosition) pnPosition.value = cfg.position;
    if (pnAlign) pnAlign.value = cfg.align;
    if (pnTemplate) pnTemplate.value = cfg.textTemplate;
    if (pnContinueWrap && pnContinue) {
      pnContinueWrap.classList.toggle('hidden', sectionIndex === 0);
      pnContinue.checked = sectionIndex > 0 && cfg.continueFromPrevious;
    }
    if (pnStartAt) {
      pnStartAt.value = String(cfg.startAt);
      pnStartAt.disabled = Boolean(pnContinue?.checked && sectionIndex > 0);
    }
    if (pnHideFirst) pnHideFirst.checked = cfg.hideOnFirstPage;

    updatePNLivePreview();
    pnModal.classList.remove('hidden');
  }

  pnFormatOpenBtn?.addEventListener('click', () => {
    pnGalleryMenu?.classList.add('hidden');
    openPNModal();
  });

  [pnEnabled, pnFormat, pnStartAt, pnTemplate, pnHideFirst, pnContinue].forEach((el) => {
    el?.addEventListener('input', () => {
      if (pnStartAt && pnContinue) {
        pnStartAt.disabled = pnContinue.checked;
      }
      updatePNLivePreview();
    });
    el?.addEventListener('change', () => {
      if (pnStartAt && pnContinue) {
        pnStartAt.disabled = pnContinue.checked;
      }
      updatePNLivePreview();
    });
  });

  pnCancelBtn?.addEventListener('click', () => pnModal?.classList.add('hidden'));

  pnForm?.addEventListener('submit', (e) => {
    e.preventDefault();
    const doc = stack.getDocument();
    const activeSec = getActiveSectionInfo(doc);
    if (!activeSec?.info) return;

    const startVal = parseInt(pnStartAt?.value || '1', 10);
    if (isNaN(startVal) || startVal < 1 || startVal > 9999) {
      showToast('Start-at page number must be an integer between 1 and 9999.', 'error');
      return;
    }

    const nextCfg: NumberingConfig = {
      enabled: Boolean(pnEnabled?.checked),
      format: (pnFormat?.value as NumberingFormat) || 'decimal',
      position: (pnPosition?.value as 'header' | 'footer') || 'footer',
      align: (pnAlign?.value as HFZoneName) || 'center',
      startAt: startVal,
      continueFromPrevious:
        activeSec.info.sectionIndex > 0 ? Boolean(pnContinue?.checked) : false,
      hideOnFirstPage: Boolean(pnHideFirst?.checked),
      textTemplate: pnTemplate?.value.trim() || '{page}',
    };

    stack.execute(new SetNumberingConfigCommand(activeSec.info.section.id, nextCfg));
    pnModal?.classList.add('hidden');
    showToast(`Updated numbering for Section ${activeSec.info.sectionIndex + 1}.`, 'success');
  });

  // Layout Tab: Section Breaks & Margins
  insertSectionBtn?.addEventListener('click', () => {
    const pid = getActivePageId();
    if (!pid) return;
    try {
      stack.execute(new InsertSectionBreakCommand(pid));
      showToast('Inserted section break before active page.', 'success');
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : 'Cannot insert section break.', 'error');
    }
  });

  removeSectionBtn?.addEventListener('click', () => {
    const doc = stack.getDocument();
    const activeSec = getActiveSectionInfo(doc);
    if (!activeSec?.info) return;
    try {
      stack.execute(new RemoveSectionBreakCommand(activeSec.info.section.id));
      showToast('Merged section into previous section.', 'info');
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : 'Cannot remove the first section.', 'error');
    }
  });

  marginsSelect?.addEventListener('change', () => {
    const val = parseInt(marginsSelect.value, 10);
    if (isNaN(val) || val < 18 || val > 144) return;
    const doc = stack.getDocument();
    const activeSec = getActiveSectionInfo(doc);
    if (!activeSec?.info) return;
    stack.execute(
      new SetSectionMarginsCommand(activeSec.info.section.id, {
        top: val,
        bottom: val,
        left: val,
        right: val,
      })
    );
  });

  // Escape exits Header & Footer edit mode (unless already handled by a dropdown/picker)
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !e.defaultPrevented && editingState.active) {
      exitEditMode();
    }
  });

  return {
    enterEditMode,
    exitEditMode,
    isEditing: () => editingState.active,
    switchRibbonTab,
    openPageNumberModal: openPNModal,
    syncFromDocument: (doc: EditorDocument) => {
      syncEditPanelFromDoc(doc);
      updateStatusBarSection(doc);
    },
    updateStatusBarSection,
  };
}
