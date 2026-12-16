import type { EditorDocument, HFBlock, HFZoneName, Page } from '../model/types';
import { getPageSectionMap } from '../model/sections';
import { resolveNumbering, type ResolvedPageNumber } from '../model/numbering';
import {
  buildEffectiveZoneContent,
  computeHeaderFooterLayout,
  expandFieldValue,
  resolveHeaderFooterDetails,
  type FieldExpansionContext,
  type HFKind,
} from '../model/headerFooter';

export interface HFEditViewState {
  active: boolean;
  pageId: string;
  kind: HFKind;
  zone: HFZoneName;
}

export interface HFOverlayCallbacks {
  onEnterEdit: (pageId: string, kind: HFKind, zone: HFZoneName) => void;
  onSelectZone: (pageId: string, kind: HFKind, zone: HFZoneName) => void;
  getImageObjectUrl: (assetId: string) => string | null;
}

function renderZoneLines(
  container: HTMLElement,
  lines: HFBlock[][],
  zone: HFZoneName,
  scale: number,
  ctx: FieldExpansionContext,
  getImageObjectUrl: (assetId: string) => string | null
): void {
  container.innerHTML = '';
  const alignClass =
    zone === 'center' ? 'items-center text-center' : zone === 'right' ? 'items-end text-right' : 'items-start text-left';
  container.className = `flex flex-col ${alignClass} justify-start overflow-hidden min-w-0`;

  for (const line of lines) {
    const lineEl = document.createElement('div');
    lineEl.className = 'flex flex-wrap items-baseline gap-1 max-w-full';
    if (zone === 'center') lineEl.classList.add('justify-center');
    if (zone === 'right') lineEl.classList.add('justify-end');

    for (const block of line) {
      if (block.type === 'text') {
        for (const run of block.runs) {
          if (!run.text) continue;
          const span = document.createElement('span');
          span.textContent = run.text;
          span.style.fontFamily =
            run.fontFamily === 'Times-Roman'
              ? '"Times New Roman", "Noto Serif", serif'
              : run.fontFamily === 'Courier'
                ? '"Courier New", "JetBrains Mono", monospace'
                : run.fontFamily === 'JetBrains Mono'
                  ? '"JetBrains Mono", monospace'
                  : run.fontFamily === 'Noto Serif' || run.fontFamily === 'Liberation Serif'
                    ? '"Noto Serif", Georgia, serif'
                    : '"Inter", Arial, sans-serif';
          span.style.fontSize = `${Math.max(6, run.fontSize * scale)}px`;
          span.style.lineHeight = '1.25';
          span.style.fontWeight = run.bold ? '700' : '400';
          span.style.fontStyle = run.italic ? 'italic' : 'normal';
          const dec: string[] = [];
          if (run.underline) dec.push('underline');
          if (run.strike) dec.push('line-through');
          if (dec.length > 0) span.style.textDecoration = dec.join(' ');
          span.style.color = run.color;
          lineEl.appendChild(span);
        }
      } else if (block.type === 'field') {
        const val = expandFieldValue(block.field, ctx, block.format);
        if (!val) continue;
        const span = document.createElement('span');
        span.textContent = val;
        const fs = block.style?.fontSize ?? 10;
        span.style.fontSize = `${Math.max(6, fs * scale)}px`;
        span.style.lineHeight = '1.25';
        span.style.fontWeight = block.style?.bold ? '700' : '400';
        span.style.fontStyle = block.style?.italic ? 'italic' : 'normal';
        span.style.color = block.style?.color ?? '#373B46';
        lineEl.appendChild(span);
      } else if (block.type === 'image') {
        const url = getImageObjectUrl(block.assetId);
        if (url) {
          const img = document.createElement('img');
          img.src = url;
          img.alt = 'Header/Footer logo';
          img.style.width = `${Math.max(8, block.width * scale)}px`;
          img.style.height = `${Math.max(8, block.height * scale)}px`;
          img.className = 'object-contain inline-block shrink-0';
          lineEl.appendChild(img);
        }
      }
    }

    if (lineEl.childNodes.length > 0) {
      container.appendChild(lineEl);
    }
  }
}

export function renderPageHFOverlay(
  overlayRoot: HTMLElement,
  doc: EditorDocument,
  page: Page,
  scale: number,
  editState: HFEditViewState | null,
  callbacks: HFOverlayCallbacks,
  precomputedNum?: ResolvedPageNumber
): { overlapWarning: string | null } {
  overlayRoot.innerHTML = '';

  const secMap = getPageSectionMap(doc);
  const secInfo = secMap.get(page.id);
  const numInfo = precomputedNum ?? resolveNumbering(doc).get(page.id);
  if (!secInfo || !numInfo) return { overlapWarning: null };

  const headerEff = buildEffectiveZoneContent(doc, page.id, 'header', numInfo, doc.pages.length);
  const footerEff = buildEffectiveZoneContent(doc, page.id, 'footer', numInfo, doc.pages.length);
  const layout = computeHeaderFooterLayout(
    doc,
    page,
    secInfo.section,
    headerEff.estimatedHeight,
    footerEff.estimatedHeight
  );

  const ctx: FieldExpansionContext = {
    displayNumber: numInfo.displayNumber,
    totalPages: doc.pages.length,
    sectionPages: numInfo.sectionPageCount,
  };

  const isEditing = Boolean(editState?.active);
  const isEditingThisPage = Boolean(editState?.active && editState.pageId === page.id);

  // Subtle body dimming when editing headers/footers
  if (isEditing) {
    const bodyDim = document.createElement('div');
    bodyDim.className = 'absolute pointer-events-none bg-white/35 transition-opacity';
    bodyDim.style.left = '0';
    bodyDim.style.right = '0';
    bodyDim.style.top = `${layout.margins.top * scale}px`;
    bodyDim.style.bottom = `${layout.margins.bottom * scale}px`;
    overlayRoot.appendChild(bodyDim);
  }

  const buildBand = (kind: HFKind, eff: typeof headerEff) => {
    const band = document.createElement('div');
    band.dataset.hfBand = kind;
    band.style.position = 'absolute';
    band.style.left = `${layout.contentLeftX * scale}px`;
    band.style.width = `${layout.contentWidth * scale}px`;

    if (kind === 'header') {
      band.style.top = `${layout.headerTopY * scale}px`;
      band.style.minHeight = `${Math.max(36 * scale, (layout.margins.top - layout.headerTopY) * scale)}px`;
    } else {
      band.style.bottom = `${layout.footerBottomY * scale}px`;
      band.style.minHeight = `${Math.max(36 * scale, (layout.margins.bottom - layout.footerBottomY) * scale)}px`;
    }

    const isActiveBand = isEditingThisPage && editState?.kind === kind;
    band.className = [
      'grid grid-cols-3 gap-1 pointer-events-auto transition-colors rounded-xs',
      isEditing
        ? isActiveBand
          ? 'border border-dashed border-[#4F46E5] bg-[#4F46E5]/[0.04]'
          : 'border border-dashed border-[#656873]/35 hover:border-[#4F46E5]/60'
        : 'border border-dashed border-transparent hover:border-[#4F46E5]/40',
    ].join(' ');

    if (isActiveBand) {
      const details = resolveHeaderFooterDetails(doc, page.id, kind);
      const variantLabel =
        details?.variant === 'first'
          ? 'First Page'
          : details?.variant === 'odd'
            ? 'Odd Page'
            : details?.variant === 'even'
              ? 'Even Page'
              : 'All Pages';
      const linkedTag = details?.isLinked ? ' · Same as previous' : '';
      const tag = document.createElement('div');
      tag.className =
        'absolute -top-5 left-0 px-1.5 py-0.5 rounded bg-[#4F46E5] text-white text-[9px] font-semibold whitespace-nowrap pointer-events-none shadow-xs z-10';
      tag.textContent = `${kind === 'header' ? 'Header' : 'Footer'} · Section ${secInfo.sectionIndex + 1} · ${variantLabel}${linkedTag}`;
      band.appendChild(tag);
    }

    const zones: HFZoneName[] = ['left', 'center', 'right'];
    for (const z of zones) {
      const zoneEl = document.createElement('div');
      zoneEl.dataset.hfZone = z;
      const isActiveZone = isActiveBand && editState?.zone === z;

      renderZoneLines(
        zoneEl,
        eff.zones[z].lines,
        z,
        scale,
        ctx,
        callbacks.getImageObjectUrl
      );

      zoneEl.style.minHeight = `${36 * scale}px`;
      if (isEditing) {
        zoneEl.classList.add(
          'cursor-text',
          'px-1',
          'py-0.5',
          'rounded-xs',
          isActiveZone ? 'ring-1' : 'hover:bg-[#4F46E5]/[0.05]'
        );
        if (isActiveZone) {
          zoneEl.classList.add('ring-[#4F46E5]', 'bg-[#4F46E5]/[0.06]');
        }
        zoneEl.addEventListener('click', (e) => {
          e.stopPropagation();
          callbacks.onSelectZone(page.id, kind, z);
        });
      }

      band.addEventListener('dblclick', (e) => {
        e.stopPropagation();
        const targetZone =
          ((e.target as HTMLElement)?.closest('[data-hf-zone]') as HTMLElement | null)?.dataset
            .hfZone as HFZoneName | undefined;
        callbacks.onEnterEdit(page.id, kind, targetZone ?? 'left');
      });

      band.appendChild(zoneEl);
    }

    overlayRoot.appendChild(band);
  };

  buildBand('header', headerEff);
  buildBand('footer', footerEff);

  let overlapWarning: string | null = null;
  if (layout.headerOverlapsBody || layout.footerOverlapsBody) {
    overlapWarning =
      'Header/footer height exceeds page margin and may overlap existing page content.';
  } else if (headerEff.hasZoneCollision || footerEff.hasZoneCollision) {
    overlapWarning =
      'Page number shares a zone with header/footer text; stacked automatically to prevent overlap.';
  }

  return { overlapWarning };
}
