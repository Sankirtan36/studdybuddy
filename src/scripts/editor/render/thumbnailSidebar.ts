import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { EditorDocument, Page } from '../model/types';
import { getPageSectionMap } from '../model/sections';
import { resolveNumbering } from '../model/numbering';

export interface ThumbnailSidebarCallbacks {
  onSelect: (pageId: string, event: MouseEvent | KeyboardEvent) => void;
  onReorder: (fromIndices: number[], toIndex: number) => void;
}

export class ThumbnailSidebar {
  private readonly listEl: HTMLElement;
  private readonly callbacks: ThumbnailSidebarCallbacks;

  private doc: EditorDocument | null = null;
  private proxies = new Map<string, PDFDocumentProxy>();
  private selectedPageIds = new Set<string>();
  private activePageId: string | null = null;
  private dragFromIndices: number[] = [];
  private renderGeneration = 0;

  constructor(listEl: HTMLElement, callbacks: ThumbnailSidebarCallbacks) {
    this.listEl = listEl;
    this.callbacks = callbacks;
  }

  setSourceProxies(proxies: Map<string, PDFDocumentProxy>): void {
    this.proxies = proxies;
  }

  setDocument(doc: EditorDocument, selectedIds: Set<string>, activeId: string | null): void {
    this.doc = doc;
    this.selectedPageIds = new Set(selectedIds);
    this.activePageId = activeId;
    this.rebuild();
  }

  setSelection(selectedIds: Set<string>, activeId: string | null): void {
    this.selectedPageIds = new Set(selectedIds);
    this.activePageId = activeId;

    const items = this.listEl.querySelectorAll<HTMLElement>('[data-thumb-id]');
    items.forEach((item) => {
      const pid = item.dataset.thumbId || '';
      const isSelected = this.selectedPageIds.has(pid);
      item.classList.toggle('border-[#4F46E5]', isSelected);
      item.classList.toggle('dark:border-[#A5A0FF]', isSelected);
      item.classList.toggle('bg-[#F0EEE7]', isSelected);
      item.classList.toggle('dark:bg-[#2B3140]', isSelected);
      item.classList.toggle('border-[#E9E5DC]', !isSelected);
      item.classList.toggle('dark:border-[#343A48]', !isSelected);
      item.setAttribute('aria-selected', String(isSelected));
    });
  }

  scrollActiveIntoView(): void {
    if (!this.activePageId) return;
    const activeEl = this.listEl.querySelector<HTMLElement>(`[data-thumb-id="${this.activePageId}"]`);
    activeEl?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  private rebuild(): void {
    this.renderGeneration += 1;
    const gen = this.renderGeneration;
    this.listEl.innerHTML = '';

    if (!this.doc) return;

    const renderQueue: Array<{ page: Page; canvas: HTMLCanvasElement }> = [];
    const secMap = getPageSectionMap(this.doc);
    const numMap = resolveNumbering(this.doc);

    this.doc.pages.forEach((page, idx) => {
      const secInfo = secMap.get(page.id);
      const numInfo = numMap.get(page.id);

      if (secInfo?.isSectionStart) {
        const divider = document.createElement('div');
        divider.className =
          'flex items-center gap-2 py-1 px-1 text-[10px] font-semibold text-[#4F46E5] dark:text-[#A5A0FF] select-none';
        divider.innerHTML = `<span class="flex-1 h-px bg-[#4F46E5]/30 dark:bg-[#A5A0FF]/30"></span><span>Section ${secInfo.sectionIndex + 1}</span><span class="flex-1 h-px bg-[#4F46E5]/30 dark:bg-[#A5A0FF]/30"></span>`;
        this.listEl.appendChild(divider);
      }

      const item = document.createElement('div');
      item.dataset.thumbId = page.id;
      item.dataset.thumbIndex = String(idx);
      item.draggable = true;
      item.tabIndex = 0;
      item.setAttribute('role', 'option');
      item.setAttribute('aria-label', `Page ${idx + 1}`);

      const isSelected = this.selectedPageIds.has(page.id);
      item.setAttribute('aria-selected', String(isSelected));
      item.className = [
        'group relative p-2 rounded-xl border transition-colors cursor-pointer select-none flex flex-col items-center gap-1.5 focus:outline-none focus:ring-2 focus:ring-[#4F46E5]',
        isSelected
          ? 'border-[#4F46E5] dark:border-[#A5A0FF] bg-[#F0EEE7] dark:bg-[#2B3140]'
          : 'border-[#E9E5DC] dark:border-[#343A48] bg-[#FCFBF8] dark:bg-[#242936] hover:bg-[#F0EEE7]/60 dark:hover:bg-[#2D3342]',
      ].join(' ');

      const thumbBox = document.createElement('div');
      thumbBox.className =
        'w-full flex items-center justify-center bg-white rounded border border-[#E9E5DC] dark:border-[#343A48] overflow-hidden shadow-xs';
      const isSwapped = page.rotation === 90 || page.rotation === 270;
      const wPt = isSwapped ? page.height : page.width;
      const hPt = isSwapped ? page.width : page.height;
      const aspect = Math.max(0.4, Math.min(2.2, hPt / (wPt || 1)));
      thumbBox.style.aspectRatio = `1 / ${aspect.toFixed(3)}`;

      const canvas = document.createElement('canvas');
      canvas.className = 'w-full h-full object-contain block pointer-events-none';
      thumbBox.appendChild(canvas);
      item.appendChild(thumbBox);

      const labelRow = document.createElement('div');
      labelRow.className = 'w-full flex items-center justify-between gap-1 px-0.5';

      const label = document.createElement('span');
      label.className = 'text-[11px] font-medium text-[#656873] dark:text-[#A1A1AA]';
      label.textContent = page.source.type === 'blank' ? `${idx + 1} · Blank` : String(idx + 1);
      labelRow.appendChild(label);

      if (numInfo?.displayNumber) {
        const numBadge = document.createElement('span');
        numBadge.className =
          'px-1.5 py-0.2 rounded bg-[#4F46E5]/10 dark:bg-[#A5A0FF]/15 text-[#4F46E5] dark:text-[#A5A0FF] text-[10px] font-semibold';
        numBadge.title = 'Resolved page number';
        numBadge.textContent = numInfo.displayNumber;
        labelRow.appendChild(numBadge);
      }

      item.appendChild(labelRow);

      item.addEventListener('click', (e) => {
        this.callbacks.onSelect(page.id, e);
      });

      item.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          this.callbacks.onSelect(page.id, e);
        }
      });

      // Desktop HTML5 Drag & Drop Reorder
      item.addEventListener('dragstart', (e) => {
        if (!this.doc) return;
        const selectedIndices = this.doc.pages
          .map((p, i) => (this.selectedPageIds.has(p.id) ? i : -1))
          .filter((i) => i !== -1);
        this.dragFromIndices = selectedIndices.includes(idx) ? selectedIndices : [idx];
        e.dataTransfer?.setData('text/plain', String(idx));
        item.classList.add('opacity-50');
      });

      item.addEventListener('dragend', () => {
        item.classList.remove('opacity-50');
        this.clearDropHighlights();
        this.dragFromIndices = [];
      });

      item.addEventListener('dragover', (e) => {
        e.preventDefault();
        item.classList.add('ring-2', 'ring-[#4F46E5]');
      });

      item.addEventListener('dragleave', () => {
        item.classList.remove('ring-2', 'ring-[#4F46E5]');
      });

      item.addEventListener('drop', (e) => {
        e.preventDefault();
        this.clearDropHighlights();
        if (this.dragFromIndices.length === 0) return;
        this.callbacks.onReorder(this.dragFromIndices, idx);
      });

      // Touch drag-to-reorder fallback for mobile/tablet
      let touchStartY = 0;
      let touchDragging = false;
      item.addEventListener(
        'touchstart',
        (e) => {
          if (e.touches.length !== 1) return;
          touchStartY = e.touches[0].clientY;
          touchDragging = false;
        },
        { passive: true }
      );

      item.addEventListener(
        'touchmove',
        (e) => {
          if (e.touches.length !== 1) return;
          if (Math.abs(e.touches[0].clientY - touchStartY) > 18) {
            touchDragging = true;
          }
        },
        { passive: true }
      );

      item.addEventListener('touchend', (e) => {
        if (!touchDragging || !this.doc) return;
        const touch = e.changedTouches[0];
        const target = document.elementFromPoint(touch.clientX, touch.clientY) as HTMLElement | null;
        const dropItem = target?.closest<HTMLElement>('[data-thumb-index]');
        if (dropItem) {
          const toIndex = parseInt(dropItem.dataset.thumbIndex || '-1', 10);
          if (toIndex >= 0 && toIndex !== idx) {
            this.callbacks.onReorder([idx], toIndex);
          }
        }
      });

      this.listEl.appendChild(item);
      renderQueue.push({ page, canvas });
    });

    this.processThumbQueueIdle(renderQueue, gen);
  }

  private clearDropHighlights(): void {
    this.listEl.querySelectorAll<HTMLElement>('[data-thumb-id]').forEach((el) => {
      el.classList.remove('ring-2', 'ring-[#4F46E5]');
    });
  }

  private processThumbQueueIdle(
    queue: Array<{ page: Page; canvas: HTMLCanvasElement }>,
    gen: number
  ): void {
    let cursor = 0;

    const step = async () => {
      if (gen !== this.renderGeneration || cursor >= queue.length) return;
      const batchEnd = Math.min(cursor + 3, queue.length);
      for (; cursor < batchEnd; cursor++) {
        if (gen !== this.renderGeneration) return;
        const { page, canvas } = queue[cursor];
        await this.renderThumbnail(page, canvas, gen);
      }
      if (cursor < queue.length && gen === this.renderGeneration) {
        if (typeof window.requestIdleCallback === 'function') {
          window.requestIdleCallback(() => void step(), { timeout: 250 });
        } else {
          setTimeout(() => void step(), 16);
        }
      }
    };

    void step();
  }

  private async renderThumbnail(
    page: Page,
    canvas: HTMLCanvasElement,
    gen: number
  ): Promise<void> {
    const thumbScale = 0.22;
    const isSwapped = page.rotation === 90 || page.rotation === 270;
    const wPt = isSwapped ? page.height : page.width;
    const hPt = isSwapped ? page.width : page.height;
    canvas.width = Math.max(40, Math.round(wPt * thumbScale));
    canvas.height = Math.max(40, Math.round(hPt * thumbScale));

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    if (page.source.type === 'blank') {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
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
      const viewport = pdfPage.getViewport({ scale: thumbScale, rotation: page.rotation });
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await pdfPage.render({ canvasContext: ctx, canvas, viewport }).promise;
      pdfPage.cleanup();
    } catch {
      // Ignore canceled/failed thumbnail
    }
  }
}
