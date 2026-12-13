import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist';
import type { EditorDocument, HFZoneName, Page } from '../model/types';
import type { HFKind } from '../model/headerFooter';
import { resolveNumbering } from '../model/numbering';
import {
  renderPageHFOverlay,
  type HFEditViewState,
  type HFOverlayCallbacks,
} from './headerFooterOverlay';
import { renderPageObjectLayer, type ObjectLayerCallbacks } from './objectLayer';

interface PageSlot {
  pageId: string;
  wrapper: HTMLDivElement;
  canvas: HTMLCanvasElement;
  objectLayer: HTMLDivElement;
  hfOverlay: HTMLDivElement;
  badge: HTMLSpanElement;
  renderedKey: string | null;
  renderTask: RenderTask | null;
}

export interface PdfViewerCallbacks {
  onPageSelect: (pageId: string, event: MouseEvent) => void;
  onActivePageChange: (pageId: string, pageNumber: number) => void;
  onEnterHFEdit?: (pageId: string, kind: HFKind, zone: HFZoneName) => void;
  onSelectHFZone?: (pageId: string, kind: HFKind, zone: HFZoneName) => void;
  getImageObjectUrl?: (assetId: string) => string | null;
  onOverlapWarningChange?: (warning: string | null) => void;
}

export class PdfViewer {
  private readonly viewportEl: HTMLElement;
  private readonly containerEl: HTMLElement;
  private readonly callbacks: PdfViewerCallbacks;

  private doc: EditorDocument | null = null;
  private proxies = new Map<string, PDFDocumentProxy>();
  private slots = new Map<string, PageSlot>();
  private selectedPageIds = new Set<string>();
  private activePageId: string | null = null;
  private scale = 1.0;
  private observer: IntersectionObserver | null = null;
  private visiblePageIds = new Set<string>();
  private scrollRaf: number | null = null;
  private renderGeneration = 0;
  private hfEditState: HFEditViewState | null = null;
  private suppressScrollSyncUntil = 0;
  private objectLayerCallbacks: ObjectLayerCallbacks | null = null;
  private lastPageStructureKey = '';

  constructor(
    viewportEl: HTMLElement,
    containerEl: HTMLElement,
    callbacks: PdfViewerCallbacks
  ) {
    this.viewportEl = viewportEl;
    this.containerEl = containerEl;
    this.callbacks = callbacks;

    this.observer = new IntersectionObserver(
      (entries) => {
        let changed = false;
        for (const entry of entries) {
          const pid = (entry.target as HTMLElement).dataset.pageId;
          if (!pid) continue;
          if (entry.isIntersecting) {
            if (!this.visiblePageIds.has(pid)) {
              this.visiblePageIds.add(pid);
              changed = true;
            }
          } else if (this.visiblePageIds.has(pid)) {
            this.visiblePageIds.delete(pid);
            changed = true;
          }
        }
        if (changed) {
          this.scheduleWindowRender();
        }
      },
      {
        root: this.viewportEl,
        rootMargin: '400px 0px',
        threshold: 0.05,
      }
    );

    this.viewportEl.addEventListener('scroll', () => {
      if (performance.now() < this.suppressScrollSyncUntil) return;
      if (this.scrollRaf !== null) return;
      this.scrollRaf = requestAnimationFrame(() => {
        this.scrollRaf = null;
        if (performance.now() < this.suppressScrollSyncUntil) return;
        this.updateActiveFromScroll();
      });
    });
  }

  setSourceProxies(proxies: Map<string, PDFDocumentProxy>): void {
    this.proxies = proxies;
  }

  getScale(): number {
    return this.scale;
  }

  setScale(newScale: number): void {
    const clamped = Math.min(3.0, Math.max(0.5, Number(newScale.toFixed(2))));
    if (clamped === this.scale) return;
    this.scale = clamped;
    this.rebuildSlots();
  }

  fitToWidth(): number {
    if (!this.doc || this.doc.pages.length === 0) return this.scale;
    const refPage =
      this.doc.pages.find((p) => p.id === this.activePageId) ?? this.doc.pages[0];
    const isSwapped = refPage.rotation === 90 || refPage.rotation === 270;
    const logicalWidth = isSwapped ? refPage.height : refPage.width;
    const availWidth = Math.max(280, this.viewportEl.clientWidth - 48);
    const nextScale = Math.min(3.0, Math.max(0.5, Number((availWidth / logicalWidth).toFixed(2))));
    this.scale = nextScale;
    this.rebuildSlots();
    return nextScale;
  }

  setSelectedPages(selectedIds: Set<string>, activeId: string | null): void {
    this.selectedPageIds = new Set(selectedIds);
    this.activePageId = activeId;
    for (const [pid, slot] of this.slots) {
      const isSelected = this.selectedPageIds.has(pid);
      slot.wrapper.classList.toggle('ring-2', isSelected);
      slot.wrapper.classList.toggle('ring-[#4F46E5]', isSelected);
      slot.wrapper.classList.toggle('dark:ring-[#A5A0FF]', isSelected);
      slot.wrapper.setAttribute('aria-selected', String(isSelected));
    }
  }

  setDocument(doc: EditorDocument): void {
    this.doc = doc;
    const nextKey = doc.pages
      .map((p) => `${p.id}:${p.width}:${p.height}:${p.rotation}`)
      .join('|');
    if (nextKey === this.lastPageStructureKey && this.slots.size === doc.pages.length) {
      this.refreshObjectLayers();
      this.refreshHeaderFooterOverlays();
      return;
    }
    this.lastPageStructureKey = nextKey;
    this.rebuildSlots();
  }

  setHFEditState(state: HFEditViewState | null): void {
    this.hfEditState = state;
    this.refreshHeaderFooterOverlays();
  }

  setObjectLayerCallbacks(cb: ObjectLayerCallbacks): void {
    this.objectLayerCallbacks = cb;
    this.refreshObjectLayers();
  }

  refreshObjectLayers(): void {
    if (!this.doc || !this.objectLayerCallbacks) return;
    for (const page of this.doc.pages) {
      const slot = this.slots.get(page.id);
      if (!slot) continue;
      renderPageObjectLayer(slot.objectLayer, page, this.scale, this.objectLayerCallbacks);
    }
  }

  focusTextBoxEditor(objectId: string): void {
    const el = this.containerEl.querySelector<HTMLElement>(`[data-textbox-editor="${objectId}"]`);
    if (el) {
      el.focus();
    }
  }

  focusTableCell(tableId: string, rowIdx: number, colIdx: number): void {
    const wrapper = this.containerEl.querySelector<HTMLElement>(`[data-object-id="${tableId}"]`);
    const rows = wrapper?.querySelectorAll('tr');
    const cell = rows?.[rowIdx]?.querySelectorAll('td')?.[colIdx]?.querySelector<HTMLElement>('[contenteditable]');
    cell?.focus();
  }

  getPageSlotRects(): Array<{
    pageId: string;
    left: number;
    top: number;
    width: number;
    height: number;
    scale: number;
  }> {
    const out: Array<{
      pageId: string;
      left: number;
      top: number;
      width: number;
      height: number;
      scale: number;
    }> = [];
    for (const [pageId, slot] of this.slots.entries()) {
      const r = slot.wrapper.getBoundingClientRect();
      out.push({
        pageId,
        left: r.left,
        top: r.top,
        width: r.width,
        height: r.height,
        scale: this.scale,
      });
    }
    return out;
  }

  refreshHeaderFooterOverlays(): void {
    if (!this.doc) return;
    const numMap = resolveNumbering(this.doc);
    let combinedWarning: string | null = null;

    const overlayCallbacks: HFOverlayCallbacks = {
      onEnterEdit: (pageId, kind, zone) => {
        this.callbacks.onEnterHFEdit?.(pageId, kind, zone);
      },
      onSelectZone: (pageId, kind, zone) => {
        this.callbacks.onSelectHFZone?.(pageId, kind, zone);
      },
      getImageObjectUrl: (assetId) => this.callbacks.getImageObjectUrl?.(assetId) ?? null,
    };

    for (const page of this.doc.pages) {
      const slot = this.slots.get(page.id);
      if (!slot) continue;
      const { overlapWarning } = renderPageHFOverlay(
        slot.hfOverlay,
        this.doc,
        page,
        this.scale,
        this.hfEditState,
        overlayCallbacks,
        numMap.get(page.id)
      );
      if (overlapWarning && !combinedWarning) {
        combinedWarning = overlapWarning;
      }
    }

    this.callbacks.onOverlapWarningChange?.(combinedWarning);
  }

  scrollToPage(pageId: string): void {
    const slot = this.slots.get(pageId);
    if (!slot) return;
    this.suppressScrollSyncUntil = performance.now() + 300;
    slot.wrapper.scrollIntoView({ behavior: 'auto', block: 'start' });
  }

  private getEffectiveDimensions(page: Page): { widthPx: number; heightPx: number } {
    const isSwapped = page.rotation === 90 || page.rotation === 270;
    const wPt = isSwapped ? page.height : page.width;
    const hPt = isSwapped ? page.width : page.height;
    return {
      widthPx: Math.max(1, Math.round(wPt * this.scale)),
      heightPx: Math.max(1, Math.round(hPt * this.scale)),
    };
  }

  private rebuildSlots(): void {
    this.renderGeneration += 1;
    for (const slot of this.slots.values()) {
      slot.renderTask?.cancel();
      this.observer?.unobserve(slot.wrapper);
    }
    this.slots.clear();
    this.visiblePageIds.clear();
    this.containerEl.innerHTML = '';

    if (!this.doc) return;

    this.doc.pages.forEach((page, idx) => {
      const { widthPx, heightPx } = this.getEffectiveDimensions(page);
      const wrapper = document.createElement('div');
      wrapper.dataset.pageId = page.id;
      wrapper.dataset.pageNumber = String(idx + 1);
      wrapper.tabIndex = 0;
      wrapper.setAttribute('role', 'region');
      wrapper.setAttribute('aria-label', `Page ${idx + 1}`);
      wrapper.style.width = `${widthPx}px`;
      wrapper.style.height = `${heightPx}px`;
      wrapper.className =
        'relative bg-white shadow-md rounded-sm border border-[#E9E5DC] dark:border-[#343A48] shrink-0 transition-shadow cursor-pointer focus:outline-none';

      const isSelected = this.selectedPageIds.has(page.id);
      if (isSelected) {
        wrapper.classList.add('ring-2', 'ring-[#4F46E5]', 'dark:ring-[#A5A0FF]');
      }

      const canvas = document.createElement('canvas');
      canvas.className = 'block w-full h-full rounded-sm';
      wrapper.appendChild(canvas);

      const objectLayer = document.createElement('div');
      objectLayer.className = 'absolute inset-0 pointer-events-auto z-10';
      wrapper.appendChild(objectLayer);

      const hfOverlay = document.createElement('div');
      hfOverlay.className = 'absolute inset-0 pointer-events-none z-20';
      wrapper.appendChild(hfOverlay);

      const badge = document.createElement('span');
      badge.className =
        'absolute bottom-2 right-2 px-2 py-0.5 rounded bg-[#171923]/75 text-white text-[10px] font-medium pointer-events-none select-none z-30';
      badge.textContent = page.source.type === 'blank' ? `Page ${idx + 1} · Blank` : `Page ${idx + 1}`;
      wrapper.appendChild(badge);

      wrapper.addEventListener('click', (e) => {
        this.callbacks.onPageSelect(page.id, e);
      });

      this.containerEl.appendChild(wrapper);
      this.slots.set(page.id, {
        pageId: page.id,
        wrapper,
        canvas,
        objectLayer,
        hfOverlay,
        badge,
        renderedKey: null,
        renderTask: null,
      });

      this.observer?.observe(wrapper);
    });

    this.refreshObjectLayers();
    this.refreshHeaderFooterOverlays();

    // Seed initial visible pages immediately
    if (this.doc.pages.length > 0) {
      const seedCount = Math.min(3, this.doc.pages.length);
      for (let i = 0; i < seedCount; i++) {
        this.visiblePageIds.add(this.doc.pages[i].id);
      }
      this.scheduleWindowRender();
    }
  }

  private scheduleWindowRender(): void {
    const gen = this.renderGeneration;
    queueMicrotask(() => {
      if (gen !== this.renderGeneration) return;
      void this.renderWindow(gen);
    });
  }

  private async renderWindow(gen: number): Promise<void> {
    if (!this.doc || gen !== this.renderGeneration) return;

    const pages = this.doc.pages;
    if (pages.length === 0) return;

    const visibleIndices: number[] = [];
    pages.forEach((p, idx) => {
      if (this.visiblePageIds.has(p.id)) visibleIndices.push(idx);
    });

    const minIdx = visibleIndices.length > 0 ? Math.max(0, Math.min(...visibleIndices) - 2) : 0;
    const maxIdx =
      visibleIndices.length > 0
        ? Math.min(pages.length - 1, Math.max(...visibleIndices) + 2)
        : Math.min(pages.length - 1, 2);

    // Release far-offscreen canvases (> 6 pages outside active window)
    pages.forEach((p, idx) => {
      const slot = this.slots.get(p.id);
      if (!slot) return;
      if (idx < minIdx - 4 || idx > maxIdx + 4) {
        slot.renderTask?.cancel();
        slot.renderTask = null;
        if (slot.renderedKey !== null) {
          slot.canvas.width = 0;
          slot.canvas.height = 0;
          slot.renderedKey = null;
        }
      }
    });

    for (let idx = minIdx; idx <= maxIdx; idx++) {
      if (gen !== this.renderGeneration) return;
      const page = pages[idx];
      const slot = this.slots.get(page.id);
      if (!slot) continue;
      await this.renderSinglePage(page, slot, gen);
    }
  }

  private async renderSinglePage(page: Page, slot: PageSlot, gen: number): Promise<void> {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const key = `${page.source.type === 'pdf' ? `${page.source.fileId}:${page.source.pageIndex}` : 'blank'}:${page.rotation}:${this.scale}:${dpr}`;
    if (slot.renderedKey === key) return;

    slot.renderTask?.cancel();
    slot.renderTask = null;

    const { widthPx, heightPx } = this.getEffectiveDimensions(page);
    slot.canvas.width = Math.max(1, Math.floor(widthPx * dpr));
    slot.canvas.height = Math.max(1, Math.floor(heightPx * dpr));
    slot.canvas.style.width = `${widthPx}px`;
    slot.canvas.style.height = `${heightPx}px`;

    const ctx = slot.canvas.getContext('2d');
    if (!ctx) return;

    if (page.source.type === 'blank') {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, slot.canvas.width, slot.canvas.height);
      slot.renderedKey = key;
      return;
    }

    const proxy = this.proxies.get(page.source.fileId);
    if (!proxy) return;

    try {
      const pdfPage = await proxy.getPage(page.source.pageIndex + 1);
      if (gen !== this.renderGeneration) {
        pdfPage.cleanup();
        return;
      }

      const viewport = pdfPage.getViewport({
        scale: this.scale * dpr,
        rotation: page.rotation,
      });

      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, slot.canvas.width, slot.canvas.height);

      const renderTask = pdfPage.render({
        canvasContext: ctx,
        canvas: slot.canvas,
        viewport,
      });
      slot.renderTask = renderTask;

      await renderTask.promise;
      if (gen === this.renderGeneration) {
        slot.renderedKey = key;
      }
      pdfPage.cleanup();
    } catch (err: unknown) {
      const e = err as { name?: string };
      if (e?.name !== 'RenderingCancelledException') {
        slot.renderedKey = null;
      }
    } finally {
      if (slot.renderTask) {
        slot.renderTask = null;
      }
    }
  }

  private updateActiveFromVisibility(): void {
    if (!this.doc) return;
    for (let i = 0; i < this.doc.pages.length; i++) {
      const p = this.doc.pages[i];
      if (this.visiblePageIds.has(p.id)) {
        if (this.activePageId !== p.id) {
          this.activePageId = p.id;
          this.callbacks.onActivePageChange(p.id, i + 1);
        }
        break;
      }
    }
  }

  private updateActiveFromScroll(): void {
    if (!this.doc) return;
    const viewportTop = this.viewportEl.getBoundingClientRect().top;
    let closestId: string | null = null;
    let closestIdx = 0;
    let bestDist = Number.POSITIVE_INFINITY;

    this.doc.pages.forEach((p, idx) => {
      const slot = this.slots.get(p.id);
      if (!slot) return;
      const dist = Math.abs(slot.wrapper.getBoundingClientRect().top - viewportTop - 24);
      if (dist < bestDist) {
        bestDist = dist;
        closestId = p.id;
        closestIdx = idx;
      }
    });

    if (closestId && closestId !== this.activePageId) {
      this.activePageId = closestId;
      this.callbacks.onActivePageChange(closestId, closestIdx + 1);
    }
  }

  destroy(): void {
    this.renderGeneration += 1;
    for (const slot of this.slots.values()) {
      slot.renderTask?.cancel();
    }
    this.observer?.disconnect();
    this.slots.clear();
  }
}
