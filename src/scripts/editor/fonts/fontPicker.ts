import {
  ensureBrowserFontLoaded,
  filterFonts,
  getWordCompatibleEntries,
  queryLocalSystemFonts,
} from './fontManager';
import { getCssFontFamily, resolveFontFamilyName } from './wordFontMap';

export interface FontPickerItem {
  kind: 'header' | 'font';
  label: string;
  family?: string;
  badge?: string;
  tooltip?: string;
}

export interface FontPickerOptions {
  inputEl: HTMLInputElement;
  toggleBtn: HTMLButtonElement;
  dropdownEl: HTMLElement;
  getDocumentFonts: () => string[];
  getRecentFonts: () => string[];
  getUploadedFonts: () => string[];
  onSelectFont: (family: string) => void;
  onUploadFontClick: () => void;
  onNotify: (msg: string, kind?: 'info' | 'success' | 'error') => void;
}

const ROW_HEIGHT = 30;
const VISIBLE_BUFFER = 6;
const MAX_CONCURRENT_PREVIEWS = 4;

export function createFontPicker(opts: FontPickerOptions): {
  setCurrentFont: (family: string) => void;
  close: () => void;
} {
  const {
    inputEl,
    toggleBtn,
    dropdownEl,
    getDocumentFonts,
    getRecentFonts,
    getUploadedFonts,
    onSelectFont,
    onUploadFontClick,
    onNotify,
  } = opts;

  let isOpen = false;
  let searchQuery = '';
  let categoryFilter = 'all';
  let scriptFilter = 'all';
  let localFonts: string[] = [];
  let localNoticeShown = false;
  let activeIndex = -1;
  let items: FontPickerItem[] = [];
  let activePreviewLoads = 0;
  const previewQueue: string[] = [];

  // Build dropdown shell
  dropdownEl.innerHTML = `
    <div class="p-2 border-b border-[#E9E5DC] dark:border-[#343A48] space-y-1.5 bg-[#FCFBF8] dark:bg-[#242936]">
      <input
        type="text"
        data-fp-search
        placeholder="Search 1,900+ fonts..."
        aria-label="Search fonts"
        class="w-full h-7 px-2 rounded border border-[#E9E5DC] dark:border-[#343A48] bg-[#F7F5EF] dark:bg-[#171923] text-xs focus:outline-none focus:ring-1 focus:ring-[#4F46E5]"
      />
      <div class="flex flex-wrap items-center gap-1 text-[10px]">
        <select data-fp-category aria-label="Font category" class="h-6 px-1.5 rounded border border-[#E9E5DC] dark:border-[#343A48] bg-[#F7F5EF] dark:bg-[#171923]">
          <option value="all">All styles</option>
          <option value="serif">Serif</option>
          <option value="sans_serif">Sans</option>
          <option value="monospace">Monospace</option>
          <option value="handwriting">Handwriting</option>
          <option value="display">Display</option>
        </select>
        <select data-fp-script aria-label="Font script" class="h-6 px-1.5 rounded border border-[#E9E5DC] dark:border-[#343A48] bg-[#F7F5EF] dark:bg-[#171923]">
          <option value="all">All scripts</option>
          <option value="latin">Latin</option>
          <option value="devanagari">Devanagari (Hindi)</option>
          <option value="gujarati">Gujarati</option>
        </select>
      </div>
    </div>
    <div data-fp-viewport class="relative overflow-y-auto h-64 bg-[#FCFBF8] dark:bg-[#1C202B]" role="listbox">
      <div data-fp-spacer class="relative w-full"></div>
    </div>
    <div class="p-1.5 border-t border-[#E9E5DC] dark:border-[#343A48] flex items-center justify-between gap-1 bg-[#FCFBF8] dark:bg-[#242936] text-[11px]">
      <button type="button" data-fp-local class="px-2 py-1 rounded hover:bg-[#F0EEE7] dark:hover:bg-[#2D3342] cursor-pointer truncate" title="Access fonts installed on your computer">
        My computer's fonts
      </button>
      <button type="button" data-fp-upload class="px-2 py-1 rounded font-medium text-[#4F46E5] dark:text-[#A5A0FF] hover:bg-[#F0EEE7] dark:hover:bg-[#2D3342] cursor-pointer shrink-0">
        + Upload font
      </button>
    </div>
  `;

  const searchInput = dropdownEl.querySelector<HTMLInputElement>('[data-fp-search]')!;
  const catSelect = dropdownEl.querySelector<HTMLSelectElement>('[data-fp-category]')!;
  const scriptSelect = dropdownEl.querySelector<HTMLSelectElement>('[data-fp-script]')!;
  const viewportEl = dropdownEl.querySelector<HTMLElement>('[data-fp-viewport]')!;
  const spacerEl = dropdownEl.querySelector<HTMLElement>('[data-fp-spacer]')!;
  const localBtn = dropdownEl.querySelector<HTMLButtonElement>('[data-fp-local]')!;
  const uploadBtn = dropdownEl.querySelector<HTMLButtonElement>('[data-fp-upload]')!;

  function pumpPreviewQueue(): void {
    while (activePreviewLoads < MAX_CONCURRENT_PREVIEWS && previewQueue.length > 0) {
      const fam = previewQueue.shift()!;
      activePreviewLoads += 1;
      void ensureBrowserFontLoaded(fam).finally(() => {
        activePreviewLoads -= 1;
        pumpPreviewQueue();
      });
    }
  }

  function queueFontPreview(family: string): void {
    if (!previewQueue.includes(family) && previewQueue.length < 24) {
      previewQueue.push(family);
      pumpPreviewQueue();
    }
  }

  function rebuildItems(): void {
    const out: FontPickerItem[] = [];
    const q = searchQuery.trim().toLowerCase();

    const docFonts = getDocumentFonts().filter((f) => !q || f.toLowerCase().includes(q));
    if (docFonts.length > 0 && categoryFilter === 'all' && scriptFilter === 'all') {
      out.push({ kind: 'header', label: 'Document fonts' });
      docFonts.forEach((f) => out.push({ kind: 'font', label: f, family: f }));
    }

    const recent = getRecentFonts().filter(
      (f) => (!q || f.toLowerCase().includes(q)) && !docFonts.includes(f)
    );
    if (recent.length > 0 && categoryFilter === 'all' && scriptFilter === 'all') {
      out.push({ kind: 'header', label: 'Recently used' });
      recent.slice(0, 6).forEach((f) => out.push({ kind: 'font', label: f, family: f }));
    }

    const wordEntries = getWordCompatibleEntries().filter((w) => {
      if (q && !w.wordName.toLowerCase().includes(q) && !w.openEquivalent.toLowerCase().includes(q)) {
        return false;
      }
      if (categoryFilter !== 'all' && w.category !== categoryFilter) return false;
      return true;
    });
    if (wordEntries.length > 0 && (scriptFilter === 'all' || scriptFilter === 'latin')) {
      out.push({ kind: 'header', label: 'Word-compatible fonts' });
      for (const w of wordEntries) {
        out.push({
          kind: 'font',
          label: w.wordName,
          family: w.wordName,
          badge: 'Compatible',
          tooltip: `Compatible font: ${w.openEquivalent} (${w.license})`,
        });
      }
    }

    const uploaded = getUploadedFonts().filter((f) => !q || f.toLowerCase().includes(q));
    if (uploaded.length > 0) {
      out.push({ kind: 'header', label: 'Uploaded fonts (local)' });
      uploaded.forEach((f) => out.push({ kind: 'font', label: f, family: f, badge: 'Uploaded' }));
    }

    const localFiltered = localFonts.filter((f) => !q || f.toLowerCase().includes(q));
    if (localFiltered.length > 0) {
      out.push({ kind: 'header', label: 'My computer' });
      localFiltered.forEach((f) => out.push({ kind: 'font', label: f, family: f, badge: 'Local' }));
    }

    const googleFiltered = filterFonts(searchQuery, categoryFilter, scriptFilter);
    if (googleFiltered.length > 0) {
      out.push({ kind: 'header', label: `All fonts (${googleFiltered.length})` });
      for (const g of googleFiltered) {
        out.push({ kind: 'font', label: g.family, family: g.family });
      }
    }

    if (out.length === 0) {
      out.push({ kind: 'header', label: 'No matching fonts' });
    }

    items = out;
    activeIndex = items.findIndex((i) => i.kind === 'font');
    spacerEl.style.height = `${items.length * ROW_HEIGHT}px`;
    viewportEl.scrollTop = 0;
    renderVisibleRows();
  }

  function renderVisibleRows(): void {
    const scrollTop = viewportEl.scrollTop;
    const viewH = viewportEl.clientHeight || 256;
    const startIdx = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - VISIBLE_BUFFER);
    const endIdx = Math.min(
      items.length - 1,
      Math.ceil((scrollTop + viewH) / ROW_HEIGHT) + VISIBLE_BUFFER
    );

    spacerEl.innerHTML = '';
    for (let i = startIdx; i <= endIdx; i++) {
      const item = items[i];
      const row = document.createElement('div');
      row.style.position = 'absolute';
      row.style.top = `${i * ROW_HEIGHT}px`;
      row.style.left = '0';
      row.style.right = '0';
      row.style.height = `${ROW_HEIGHT}px`;

      if (item.kind === 'header') {
        row.className =
          'px-2.5 flex items-center text-[10px] font-semibold uppercase tracking-wide text-[#656873] dark:text-[#A1A1AA] bg-[#F0EEE7]/60 dark:bg-[#242936]/80 select-none';
        row.textContent = item.label;
      } else if (item.family) {
        const fam = item.family;
        const isFocused = i === activeIndex;
        row.setAttribute('role', 'option');
        row.setAttribute('aria-selected', String(isFocused));
        row.title = item.tooltip || fam;
        row.className = [
          'px-2.5 flex items-center justify-between gap-2 text-xs cursor-pointer truncate',
          isFocused
            ? 'bg-[#4F46E5]/12 text-[#4F46E5] dark:text-[#A5A0FF]'
            : 'hover:bg-[#F0EEE7] dark:hover:bg-[#2D3342]',
        ].join(' ');

        const nameSpan = document.createElement('span');
        nameSpan.className = 'truncate';
        nameSpan.textContent = item.label;
        nameSpan.style.fontFamily = getCssFontFamily(fam);
        row.appendChild(nameSpan);

        if (item.badge) {
          const badgeEl = document.createElement('span');
          badgeEl.className =
            'shrink-0 px-1.5 py-0.5 rounded bg-[#E9E5DC]/70 dark:bg-[#343A48] text-[9px] font-medium text-[#656873] dark:text-[#A1A1AA]';
          badgeEl.textContent = item.badge;
          row.appendChild(badgeEl);
        }

        queueFontPreview(fam);

        row.addEventListener('mousedown', (e) => {
          e.preventDefault();
          chooseFont(fam);
        });
      }

      spacerEl.appendChild(row);
    }
  }

  function chooseFont(family: string): void {
    const resolved = resolveFontFamilyName(family);
    inputEl.value = resolved.requested;
    void ensureBrowserFontLoaded(resolved.requested);
    close();
    onSelectFont(resolved.requested);
  }

  function open(): void {
    if (isOpen) return;
    isOpen = true;
    const rect = inputEl.getBoundingClientRect();
    dropdownEl.style.position = 'fixed';
    dropdownEl.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - 300))}px`;
    dropdownEl.style.top = `${Math.min(rect.bottom + 4, window.innerHeight - 340)}px`;
    dropdownEl.style.zIndex = '90';
    dropdownEl.classList.remove('hidden');
    searchQuery = '';
    searchInput.value = '';
    rebuildItems();
    searchInput.focus();
  }

  function close(): void {
    if (!isOpen) return;
    isOpen = false;
    dropdownEl.classList.add('hidden');
  }

  toggleBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (isOpen) close();
    else open();
  });

  dropdownEl.addEventListener('click', (e) => e.stopPropagation());
  document.addEventListener('click', () => close());

  viewportEl.addEventListener('scroll', () => renderVisibleRows());

  searchInput.addEventListener('input', () => {
    searchQuery = searchInput.value;
    rebuildItems();
  });

  catSelect.addEventListener('change', () => {
    categoryFilter = catSelect.value;
    rebuildItems();
  });

  scriptSelect.addEventListener('change', () => {
    scriptFilter = scriptSelect.value;
    rebuildItems();
  });

  searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      let next = activeIndex + 1;
      while (next < items.length && items[next].kind !== 'font') next += 1;
      if (next < items.length) {
        activeIndex = next;
        const targetTop = activeIndex * ROW_HEIGHT;
        if (targetTop + ROW_HEIGHT > viewportEl.scrollTop + viewportEl.clientHeight) {
          viewportEl.scrollTop = targetTop + ROW_HEIGHT - viewportEl.clientHeight;
        }
        renderVisibleRows();
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      let prev = activeIndex - 1;
      while (prev >= 0 && items[prev].kind !== 'font') prev -= 1;
      if (prev >= 0) {
        activeIndex = prev;
        const targetTop = activeIndex * ROW_HEIGHT;
        if (targetTop < viewportEl.scrollTop) {
          viewportEl.scrollTop = targetTop;
        }
        renderVisibleRows();
      }
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const current = items[activeIndex];
      if (current?.kind === 'font' && current.family) {
        chooseFont(current.family);
      }
    }
  });

  // Direct typing in the ribbon font box like Word
  inputEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const typed = inputEl.value.trim();
      if (!typed) return;
      const matches = filterFonts(typed);
      const exact = matches.find((m) => m.family.toLowerCase() === typed.toLowerCase());
      const wordMatch = getWordCompatibleEntries().find(
        (w) => w.wordName.toLowerCase() === typed.toLowerCase()
      );
      if (wordMatch) {
        chooseFont(wordMatch.wordName);
      } else if (exact) {
        chooseFont(exact.family);
      } else if (matches.length > 0) {
        chooseFont(matches[0].family);
      } else {
        chooseFont(typed);
      }
    }
  });

  localBtn.addEventListener('click', async () => {
    try {
      const list = await queryLocalSystemFonts();
      localFonts = list;
      if (!localNoticeShown) {
        localNoticeShown = true;
        onNotify(
          'Embedding local system fonts in exported PDFs is your responsibility under each font’s license.',
          'info'
        );
      }
      rebuildItems();
    } catch (err: unknown) {
      onNotify(
        err instanceof Error ? err.message : 'Local fonts unavailable in this browser.',
        'error'
      );
    }
  });

  uploadBtn.addEventListener('click', () => {
    close();
    onUploadFontClick();
  });

  return {
    setCurrentFont: (family: string) => {
      inputEl.value = family;
    },
    close,
  };
}
