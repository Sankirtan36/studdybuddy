import type {
  CropRect,
  EditorDocument,
  ImageObject,
  LineObject,
  ObjectItem,
  Page,
  RichParagraph,
  ShapeObject,
  TableObject,
  TextBoxObject,
  TextRunStyle,
} from '../model/types';
import {
  DEFAULT_MARGINS,
  getPageSectionMap,
} from '../model/sections';
import { getVisualPageDimensions } from '../model/headerFooter';
import {
  clampRectToPage,
  computeCropRectUpdate,
  computeSnapGuides,
  resizeWithAspectLock,
  resolveCrossPageDrop,
  type ResizeHandle,
  type SnapGuide,
} from '../model/geometry';
import {
  createParagraph,
  isRichTextEmpty,
} from '../richText/richTextModel';
import {
  extractParagraphsFromDom,
  getDomSelectionOffsets,
  measureDomLineBreaks,
  renderParagraphsToDom,
  restoreDomSelectionOffsets,
} from '../richText/domBridge';
import { sanitizePastedHtml } from '../richText/sanitizePaste';

export interface ObjectLayerCallbacks {
  getDocument: () => EditorDocument;
  getSelectedIds: () => Set<string>;
  getEditingTextBoxId: () => string | null;
  getEditingTableCell: () => { tableId: string; rowIdx: number; colIdx: number } | null;
  isCropMode: (objectId: string) => boolean;
  isDrawTextBoxMode: () => boolean;
  isMarqueeSelectMode: () => boolean;
  getImageObjectUrl: (assetId: string) => string | null;
  onSelectObjects: (ids: string[], additive?: boolean) => void;
  onCreateClickTextBox: (pageId: string, x: number, y: number, width: number) => void;
  onCreateDrawnTextBox: (pageId: string, x: number, y: number, width: number, height: number) => void;
  onEnterTextBoxEdit: (objectId: string) => void;
  onCommitTextBoxEdit: (
    objectId: string,
    paragraphs: RichParagraph[],
    lines: ReturnType<typeof measureDomLineBreaks>,
    heightPt: number,
    coalesce: boolean
  ) => void;
  onExitTextBoxEdit: (objectId: string, removeIfEmpty: boolean) => void;
  onTextSelectionChange: (
    objectId: string,
    startOffset: number,
    endOffset: number
  ) => void;
  onMoveObjects: (
    moves: Array<{
      id: string;
      pageId: string;
      x: number;
      y: number;
      x1?: number;
      y1?: number;
      x2?: number;
      y2?: number;
    }>
  ) => void;
  onResizeObject: (
    id: string,
    x: number,
    y: number,
    width: number,
    height: number,
    extra?: { x1?: number; y1?: number; x2?: number; y2?: number; lines?: ReturnType<typeof measureDomLineBreaks> }
  ) => void;
  onRotateObject: (id: string, deltaDeg: number) => void;
  onUpdateCrop: (id: string, crop: CropRect) => void;
  onSelectTableCell: (tableId: string, rowIdx: number, colIdx: number) => void;
  onCommitTableCell: (
    tableId: string,
    rowIdx: number,
    colIdx: number,
    paragraphs: RichParagraph[],
    newRowHeightPt: number
  ) => void;
  onTableTabNext: (tableId: string, rowIdx: number, colIdx: number, reverse: boolean) => void;
  onResizeTableTrack: (tableId: string, kind: 'col' | 'row', idx: number, newSizePt: number) => void;
  onPasteImageFile: (pageId: string, file: File) => void;
  onContextMenu: (clientX: number, clientY: number, objectId: string | null, pageId: string) => void;
  onNotify: (msg: string, kind?: 'info' | 'success' | 'error') => void;
  getPageSlotRects: () => Array<{
    pageId: string;
    left: number;
    top: number;
    width: number;
    height: number;
    scale: number;
  }>;
}

function renderDashArray(dash: 'solid' | 'dashed' | 'dotted', strokeWidth: number): string {
  if (dash === 'dashed') return `${strokeWidth * 4},${strokeWidth * 2.5}`;
  if (dash === 'dotted') return `${strokeWidth * 1.2},${strokeWidth * 2}`;
  return '';
}

function renderShapeSvg(obj: ShapeObject, scale: number): SVGSVGElement {
  const w = Math.max(4, obj.width * scale);
  const h = Math.max(4, obj.height * scale);
  const sw = Math.max(1, obj.strokeWidth * scale);
  const pad = sw / 2;
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('width', String(w));
  svg.setAttribute('height', String(h));
  svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
  svg.setAttribute('class', 'block w-full h-full overflow-visible pointer-events-none');
  if (obj.opacity !== undefined) svg.style.opacity = String(obj.opacity);

  let el: SVGElement;
  if (obj.shapeKind === 'ellipse') {
    el = document.createElementNS('http://www.w3.org/2000/svg', 'ellipse');
    el.setAttribute('cx', String(w / 2));
    el.setAttribute('cy', String(h / 2));
    el.setAttribute('rx', String(Math.max(1, w / 2 - pad)));
    el.setAttribute('ry', String(Math.max(1, h / 2 - pad)));
  } else if (obj.shapeKind === 'triangle') {
    el = document.createElementNS('http://www.w3.org/2000/svg', 'polygon');
    el.setAttribute('points', `${w / 2},${pad} ${w - pad},${h - pad} ${pad},${h - pad}`);
  } else if (obj.shapeKind === 'diamond') {
    el = document.createElementNS('http://www.w3.org/2000/svg', 'polygon');
    el.setAttribute('points', `${w / 2},${pad} ${w - pad},${h / 2} ${w / 2},${h - pad} ${pad},${h / 2}`);
  } else if (obj.shapeKind === 'rightArrow') {
    el = document.createElementNS('http://www.w3.org/2000/svg', 'polygon');
    const shaftTop = h * 0.28;
    const shaftBot = h * 0.72;
    const headX = w * 0.62;
    el.setAttribute(
      'points',
      `${pad},${shaftTop} ${headX},${shaftTop} ${headX},${pad} ${w - pad},${h / 2} ${headX},${h - pad} ${headX},${shaftBot} ${pad},${shaftBot}`
    );
  } else {
    el = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    el.setAttribute('x', String(pad));
    el.setAttribute('y', String(pad));
    el.setAttribute('width', String(Math.max(1, w - sw)));
    el.setAttribute('height', String(Math.max(1, h - sw)));
    if (obj.shapeKind === 'roundedRect') {
      const r = Math.min(14 * scale, w * 0.2, h * 0.2);
      el.setAttribute('rx', String(r));
      el.setAttribute('ry', String(r));
    }
  }

  el.setAttribute('fill', obj.fillColor ?? 'none');
  el.setAttribute('stroke', obj.strokeColor);
  el.setAttribute('stroke-width', String(sw));
  const dash = renderDashArray(obj.dashStyle, sw);
  if (dash) el.setAttribute('stroke-dasharray', dash);
  svg.appendChild(el);
  return svg;
}

function renderLineSvg(obj: LineObject, scale: number): SVGSVGElement {
  const w = Math.max(8, obj.width * scale);
  const h = Math.max(8, obj.height * scale);
  const sw = Math.max(1, obj.strokeWidth * scale);
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('width', String(w));
  svg.setAttribute('height', String(h));
  svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
  svg.setAttribute('class', 'block w-full h-full overflow-visible pointer-events-none');

  const lx1 = (obj.x1 - obj.x) * scale;
  const ly1 = (obj.y1 - obj.y) * scale;
  const lx2 = (obj.x2 - obj.x) * scale;
  const ly2 = (obj.y2 - obj.y) * scale;

  const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
  line.setAttribute('x1', String(lx1));
  line.setAttribute('y1', String(ly1));
  line.setAttribute('x2', String(lx2));
  line.setAttribute('y2', String(ly2));
  line.setAttribute('stroke', obj.strokeColor);
  line.setAttribute('stroke-width', String(sw));
  const dash = renderDashArray(obj.dashStyle, sw);
  if (dash) line.setAttribute('stroke-dasharray', dash);
  svg.appendChild(line);

  const drawArrowHead = (tipX: number, tipY: number, fromX: number, fromY: number) => {
    const angle = Math.atan2(tipY - fromY, tipX - fromX);
    const len = Math.max(7, sw * 4);
    const p1x = tipX - len * Math.cos(angle - Math.PI / 6);
    const p1y = tipY - len * Math.sin(angle - Math.PI / 6);
    const p2x = tipX - len * Math.cos(angle + Math.PI / 6);
    const p2y = tipY - len * Math.sin(angle + Math.PI / 6);
    const poly = document.createElementNS('http://www.w3.org/2000/svg', 'polygon');
    poly.setAttribute('points', `${tipX},${tipY} ${p1x},${p1y} ${p2x},${p2y}`);
    poly.setAttribute('fill', obj.strokeColor);
    svg.appendChild(poly);
  };

  if (obj.startArrow) drawArrowHead(lx1, ly1, lx2, ly2);
  if (obj.endArrow) drawArrowHead(lx2, ly2, lx1, ly1);
  return svg;
}

export function renderPageObjectLayer(
  layerEl: HTMLElement,
  page: Page,
  scale: number,
  cb: ObjectLayerCallbacks
): void {
  const editingTbId = cb.getEditingTextBoxId();
  const activeEditor =
    editingTbId &&
    document.activeElement instanceof HTMLElement &&
    document.activeElement.dataset.textboxEditor === editingTbId
      ? document.activeElement
      : null;

  // If the user is actively typing inside a TextBox on this page, avoid destroying its DOM mid-keystroke
  if (activeEditor && layerEl.contains(activeEditor)) {
    return;
  }

  layerEl.innerHTML = '';
  const doc = cb.getDocument();
  const secInfo = getPageSectionMap(doc).get(page.id);
  const margins = secInfo?.section.margins ?? doc.defaultMargins ?? DEFAULT_MARGINS;
  const pageDims = getVisualPageDimensions(page);

  const pageObjects = doc.objects
    .filter((o) => o.pageId === page.id)
    .sort((a, b) => a.zIndex - b.zIndex);

  const selectedIds = cb.getSelectedIds();
  const editingTableCell = cb.getEditingTableCell();

  const guidesEl = document.createElement('div');
  guidesEl.className = 'absolute inset-0 pointer-events-none z-40';
  layerEl.appendChild(guidesEl);

  const showGuides = (guides: SnapGuide[]) => {
    guidesEl.innerHTML = '';
    for (const g of guides) {
      const line = document.createElement('div');
      line.className = 'absolute bg-[#4F46E5]';
      if (g.axis === 'x') {
        line.style.left = `${g.pos * scale}px`;
        line.style.top = '0';
        line.style.bottom = '0';
        line.style.width = '1px';
      } else {
        line.style.top = `${g.pos * scale}px`;
        line.style.left = '0';
        line.style.right = '0';
        line.style.height = '1px';
      }
      guidesEl.appendChild(line);
    }
  };

  // Page background interaction: click-and-type, draw text box, or marquee select
  let bgPointerDown: { x: number; y: number } | null = null;
  let rubberBand: HTMLDivElement | null = null;

  layerEl.onmousedown = (e) => {
    if (e.target !== layerEl) return;
    if (e.button === 2) return;
    const rect = layerEl.getBoundingClientRect();
    const ptX = (e.clientX - rect.left) / scale;
    const ptY = (e.clientY - rect.top) / scale;

    if (cb.isDrawTextBoxMode() || cb.isMarqueeSelectMode() || e.altKey) {
      bgPointerDown = { x: ptX, y: ptY };
      rubberBand = document.createElement('div');
      rubberBand.className =
        'absolute border border-dashed border-[#4F46E5] bg-[#4F46E5]/10 pointer-events-none z-40';
      rubberBand.style.left = `${ptX * scale}px`;
      rubberBand.style.top = `${ptY * scale}px`;
      layerEl.appendChild(rubberBand);

      const onMove = (ev: MouseEvent) => {
        if (!bgPointerDown || !rubberBand) return;
        const curX = (ev.clientX - rect.left) / scale;
        const curY = (ev.clientY - rect.top) / scale;
        const rx = Math.min(bgPointerDown.x, curX);
        const ry = Math.min(bgPointerDown.y, curY);
        const rw = Math.abs(curX - bgPointerDown.x);
        const rh = Math.abs(curY - bgPointerDown.y);
        rubberBand.style.left = `${rx * scale}px`;
        rubberBand.style.top = `${ry * scale}px`;
        rubberBand.style.width = `${rw * scale}px`;
        rubberBand.style.height = `${rh * scale}px`;
      };

      const onUp = (ev: MouseEvent) => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        rubberBand?.remove();
        rubberBand = null;
        if (!bgPointerDown) return;
        const curX = (ev.clientX - rect.left) / scale;
        const curY = (ev.clientY - rect.top) / scale;
        const rx = Math.min(bgPointerDown.x, curX);
        const ry = Math.min(bgPointerDown.y, curY);
        const rw = Math.abs(curX - bgPointerDown.x);
        const rh = Math.abs(curY - bgPointerDown.y);
        bgPointerDown = null;

        if (cb.isDrawTextBoxMode()) {
          cb.onCreateDrawnTextBox(page.id, rx, ry, Math.max(120, rw), Math.max(28, rh));
        } else if (rw > 6 && rh > 6) {
          const hitIds = pageObjects
            .filter(
              (o) =>
                o.x < rx + rw && o.x + o.width > rx && o.y < ry + rh && o.y + o.height > ry
            )
            .map((o) => o.id);
          cb.onSelectObjects(hitIds, ev.shiftKey);
        } else {
          cb.onSelectObjects([]);
        }
      };

      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
      return;
    }

    // Default Word behavior: single click on blank area creates a text box to right margin
    // (Skip if clicking inside header/footer margin bands)
    if (ptY < margins.top || ptY > pageDims.height - margins.bottom) {
      cb.onSelectObjects([]);
      return;
    }

    e.preventDefault();
    const clampedX = Math.max(margins.left, Math.min(ptX, pageDims.width - margins.right - 90));
    const boxWidth = Math.max(90, pageDims.width - margins.right - clampedX);
    cb.onCreateClickTextBox(page.id, clampedX, ptY, boxWidth);
  };

  layerEl.oncontextmenu = (e) => {
    if (e.target !== layerEl) return;
    e.preventDefault();
    cb.onContextMenu(e.clientX, e.clientY, null, page.id);
  };

  const attachMoveDrag = (el: HTMLElement, obj: ObjectItem, handleEl?: HTMLElement) => {
    const target = handleEl ?? el;
    target.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      if (!handleEl && obj.type === 'textbox' && editingTbId === obj.id) return;
      e.stopPropagation();

      if (!selectedIds.has(obj.id)) {
        cb.onSelectObjects([obj.id], e.shiftKey);
      }

      const startX = e.clientX;
      const startY = e.clientY;
      const movingObjs = pageObjects.filter((o) =>
        selectedIds.has(obj.id) ? selectedIds.has(o.id) : o.id === obj.id
      );
      const origPositions = new Map(
        movingObjs.map((o) => [
          o.id,
          {
            x: o.x,
            y: o.y,
            ...(o.type === 'line' ? { x1: o.x1, y1: o.y1, x2: o.x2, y2: o.y2 } : {}),
          },
        ])
      );
      const otherObjs = pageObjects.filter((o) => !origPositions.has(o.id));
      let moved = false;

      const onMove = (ev: MouseEvent) => {
        const dxPt = (ev.clientX - startX) / scale;
        const dyPt = (ev.clientY - startY) / scale;
        if (Math.abs(dxPt) > 1 || Math.abs(dyPt) > 1) moved = true;
        if (!moved) return;

        const orig = origPositions.get(obj.id)!;
        const snapped = computeSnapGuides(
          { x: orig.x + dxPt, y: orig.y + dyPt, width: obj.width, height: obj.height },
          page,
          margins,
          otherObjs
        );
        showGuides(snapped.guides);
        el.style.left = `${snapped.x * scale}px`;
        el.style.top = `${snapped.y * scale}px`;
      };

      const onUp = (ev: MouseEvent) => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        showGuides([]);
        if (!moved) return;

        const dxPt = (ev.clientX - startX) / scale;
        const dyPt = (ev.clientY - startY) / scale;

        // Check cross-page drop
        const slotRects = cb.getPageSlotRects();
        const dropTarget = resolveCrossPageDrop(ev.clientX, ev.clientY, slotRects);
        const destPageId = dropTarget ? dropTarget.pageId : page.id;

        if (destPageId !== page.id && dropTarget && movingObjs.length === 1) {
          const destPage = doc.pages.find((p) => p.id === destPageId) ?? page;
          const destDims = getVisualPageDimensions(destPage);
          const clamped = clampRectToPage(
            {
              x: dropTarget.ptX - obj.width / 2,
              y: dropTarget.ptY - obj.height / 2,
              width: obj.width,
              height: obj.height,
            },
            destDims.width,
            destDims.height
          );
          if (obj.type === 'line') {
            const ddx = clamped.x - obj.x;
            const ddy = clamped.y - obj.y;
            cb.onMoveObjects([
              {
                id: obj.id,
                pageId: destPageId,
                x: clamped.x,
                y: clamped.y,
                x1: obj.x1 + ddx,
                y1: obj.y1 + ddy,
                x2: obj.x2 + ddx,
                y2: obj.y2 + ddy,
              },
            ]);
          } else {
            cb.onMoveObjects([{ id: obj.id, pageId: destPageId, x: clamped.x, y: clamped.y }]);
          }
          return;
        }

        const origPrimary = origPositions.get(obj.id)!;
        const snappedPrimary = computeSnapGuides(
          { x: origPrimary.x + dxPt, y: origPrimary.y + dyPt, width: obj.width, height: obj.height },
          page,
          margins,
          otherObjs
        );
        const finalDx = snappedPrimary.x - origPrimary.x;
        const finalDy = snappedPrimary.y - origPrimary.y;

        const moves = movingObjs.map((mo) => {
          const op = origPositions.get(mo.id)!;
          if (mo.type === 'line' && op.x1 !== undefined && op.y1 !== undefined && op.x2 !== undefined && op.y2 !== undefined) {
            return {
              id: mo.id,
              pageId: page.id,
              x: op.x + finalDx,
              y: op.y + finalDy,
              x1: op.x1 + finalDx,
              y1: op.y1 + finalDy,
              x2: op.x2 + finalDx,
              y2: op.y2 + finalDy,
            };
          }
          return {
            id: mo.id,
            pageId: page.id,
            x: Math.max(0, Math.min(pageDims.width - mo.width, op.x + finalDx)),
            y: Math.max(0, Math.min(pageDims.height - mo.height, op.y + finalDy)),
          };
        });
        cb.onMoveObjects(moves);
      };

      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    });
  };

  const addResizeHandles = (
    wrapper: HTMLElement,
    obj: ObjectItem,
    handles: ResizeHandle[],
    defaultLocked: boolean
  ) => {
    const posMap: Record<ResizeHandle, string> = {
      nw: '-top-1.5 -left-1.5 cursor-nwse-resize',
      n: '-top-1.5 left-1/2 -translate-x-1/2 cursor-ns-resize',
      ne: '-top-1.5 -right-1.5 cursor-nesw-resize',
      e: 'top-1/2 -right-1.5 -translate-y-1/2 cursor-ew-resize',
      se: '-bottom-1.5 -right-1.5 cursor-nwse-resize',
      s: '-bottom-1.5 left-1/2 -translate-x-1/2 cursor-ns-resize',
      sw: '-bottom-1.5 -left-1.5 cursor-nesw-resize',
      w: 'top-1/2 -left-1.5 -translate-y-1/2 cursor-ew-resize',
    };

    for (const h of handles) {
      const dot = document.createElement('div');
      dot.dataset.resizeHandle = h;
      dot.className = `absolute w-3 h-3 rounded-xs bg-white border-2 border-[#4F46E5] z-30 ${posMap[h]}`;
      dot.addEventListener('mousedown', (e) => {
        e.stopPropagation();
        const startX = e.clientX;
        const startY = e.clientY;
        const origRect = { x: obj.x, y: obj.y, width: obj.width, height: obj.height };

        const onMove = (ev: MouseEvent) => {
          const dx = (ev.clientX - startX) / scale;
          const dy = (ev.clientY - startY) / scale;
          const lock = obj.type === 'image' ? (ev.shiftKey ? !defaultLocked : defaultLocked) : ev.shiftKey;
          const next = resizeWithAspectLock(origRect, h, dx, dy, lock);
          wrapper.style.left = `${next.x * scale}px`;
          wrapper.style.top = `${next.y * scale}px`;
          wrapper.style.width = `${next.width * scale}px`;
          if (obj.type !== 'textbox') {
            wrapper.style.height = `${next.height * scale}px`;
          }
        };

        const onUp = (ev: MouseEvent) => {
          window.removeEventListener('mousemove', onMove);
          window.removeEventListener('mouseup', onUp);
          const dx = (ev.clientX - startX) / scale;
          const dy = (ev.clientY - startY) / scale;
          const lock = obj.type === 'image' ? (ev.shiftKey ? !defaultLocked : defaultLocked) : ev.shiftKey;
          const next = clampRectToPage(
            resizeWithAspectLock(origRect, h, dx, dy, lock),
            pageDims.width,
            pageDims.height
          );
          if (obj.type === 'textbox') {
            const ce = wrapper.querySelector<HTMLElement>('[data-textbox-editor]');
            const measuredH = ce ? Math.max(18, ce.scrollHeight / scale) : next.height;
            const lines = ce ? measureDomLineBreaks(ce, obj.paragraphs, scale) : undefined;
            cb.onResizeObject(obj.id, next.x, next.y, next.width, measuredH, { lines });
          } else {
            cb.onResizeObject(obj.id, next.x, next.y, next.width, next.height);
          }
        };

        window.addEventListener('mousemove', onMove);
        window.addEventListener('mouseup', onUp);
      });
      wrapper.appendChild(dot);
    }
  };

  for (const obj of pageObjects) {
    const isSelected = selectedIds.has(obj.id);
    const wrapper = document.createElement('div');
    wrapper.dataset.objectId = obj.id;
    wrapper.dataset.objectType = obj.type;
    wrapper.style.position = 'absolute';
    wrapper.style.left = `${obj.x * scale}px`;
    wrapper.style.top = `${obj.y * scale}px`;
    wrapper.style.width = `${obj.width * scale}px`;
    if (obj.type !== 'textbox') {
      wrapper.style.height = `${obj.height * scale}px`;
    } else {
      wrapper.style.minHeight = `${obj.height * scale}px`;
    }
    wrapper.style.zIndex = String(10 + obj.zIndex);
    if (obj.rotation) {
      wrapper.style.transform = `rotate(${obj.rotation}deg)`;
      wrapper.style.transformOrigin = 'center center';
    }
    wrapper.className = isSelected
      ? 'outline-1 outline-dashed outline-[#4F46E5] select-none'
      : 'hover:outline-1 hover:outline-dashed hover:outline-[#4F46E5]/40';

    wrapper.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!selectedIds.has(obj.id)) cb.onSelectObjects([obj.id]);
      cb.onContextMenu(e.clientX, e.clientY, obj.id, page.id);
    });

    if (obj.type === 'textbox') {
      renderTextBoxNode(wrapper, obj, doc.defaultTextStyle, scale, isSelected, editingTbId === obj.id, cb, attachMoveDrag, addResizeHandles);
    } else if (obj.type === 'image') {
      renderImageNode(wrapper, obj, scale, isSelected, cb.isCropMode(obj.id), cb, attachMoveDrag, addResizeHandles);
    } else if (obj.type === 'shape') {
      wrapper.classList.add('cursor-move');
      wrapper.appendChild(renderShapeSvg(obj, scale));
      attachMoveDrag(wrapper, obj);
      if (isSelected) addResizeHandles(wrapper, obj, ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'], false);
    } else if (obj.type === 'line') {
      wrapper.classList.add('cursor-move');
      wrapper.appendChild(renderLineSvg(obj, scale));
      attachMoveDrag(wrapper, obj);
      if (isSelected) addLineEndpointHandles(wrapper, obj, scale, cb);
    } else if (obj.type === 'table') {
      renderTableNode(wrapper, obj, pageDims.height, scale, isSelected, editingTableCell, doc.defaultTextStyle, cb, attachMoveDrag);
    }

    layerEl.appendChild(wrapper);
  }
}

function renderTextBoxNode(
  wrapper: HTMLElement,
  obj: TextBoxObject,
  defaultStyle: TextRunStyle,
  scale: number,
  isSelected: boolean,
  isEditing: boolean,
  cb: ObjectLayerCallbacks,
  attachMoveDrag: (el: HTMLElement, obj: ObjectItem, handleEl?: HTMLElement) => void,
  addResizeHandles: (w: HTMLElement, o: ObjectItem, h: ResizeHandle[], lock: boolean) => void
): void {
  if (obj.style?.fillColor) wrapper.style.backgroundColor = obj.style.fillColor;
  if (obj.style?.borderColor && obj.style.borderWidth) {
    wrapper.style.border = `${obj.style.borderWidth * scale}px solid ${obj.style.borderColor}`;
  }

  // Border drag strip when editing or selected
  const dragBar = document.createElement('div');
  dragBar.title = 'Drag to move text box';
  dragBar.className = isSelected || isEditing
    ? 'absolute -top-2.5 left-2 right-2 h-2.5 cursor-move flex items-center justify-center'
    : 'hidden';
  if (isSelected || isEditing) {
    dragBar.innerHTML = '<span class="w-8 h-1 rounded-full bg-[#4F46E5]/60"></span>';
  }
  wrapper.appendChild(dragBar);
  attachMoveDrag(wrapper, obj, dragBar);
  if (!isEditing) {
    attachMoveDrag(wrapper, obj);
  }

  const editor = document.createElement('div');
  editor.dataset.textboxEditor = obj.id;
  editor.contentEditable = 'true';
  editor.spellcheck = true;
  editor.className =
    'outline-none w-full min-h-[1em] cursor-text select-text px-0.5 py-0.5';
  renderParagraphsToDom(editor, obj.paragraphs, scale, defaultStyle);

  let latestParagraphs = obj.paragraphs;
  let commitTimer: ReturnType<typeof setTimeout> | null = null;

  const commitNow = (coalesce: boolean) => {
    if (commitTimer !== null) {
      clearTimeout(commitTimer);
      commitTimer = null;
    }
    latestParagraphs = extractParagraphsFromDom(editor, latestParagraphs, defaultStyle);
    const lines = measureDomLineBreaks(editor, latestParagraphs, scale);
    const heightPt = Math.max(18, editor.scrollHeight / scale);
    cb.onCommitTextBoxEdit(obj.id, latestParagraphs, lines, heightPt, coalesce);
  };

  editor.addEventListener('mousedown', (e) => {
    e.stopPropagation();
    if (!isEditing) {
      cb.onEnterTextBoxEdit(obj.id);
    }
  });

  editor.addEventListener('focus', () => {
    if (!isEditing) cb.onEnterTextBoxEdit(obj.id);
  });

  editor.addEventListener('input', () => {
    if (commitTimer !== null) clearTimeout(commitTimer);
    commitTimer = setTimeout(() => commitNow(true), 220);
  });

  editor.addEventListener('mouseup', () => {
    const offsets = getDomSelectionOffsets(editor);
    if (offsets) cb.onTextSelectionChange(obj.id, offsets.start, offsets.end);
  });

  editor.addEventListener('keyup', () => {
    const offsets = getDomSelectionOffsets(editor);
    if (offsets) cb.onTextSelectionChange(obj.id, offsets.start, offsets.end);
  });

  editor.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      commitNow(false);
      editor.blur();
      cb.onExitTextBoxEdit(obj.id, isRichTextEmpty(latestParagraphs));
      return;
    }
    if (e.key === 'Tab') {
      e.preventDefault();
      const offsets = getDomSelectionOffsets(editor);
      const updated = extractParagraphsFromDom(editor, latestParagraphs, defaultStyle);
      // Indent list or paragraph on Tab / Shift+Tab
      const delta = e.shiftKey ? -18 : 18;
      const next = updated.map((p) => {
        if (p.list) {
          return { ...p, list: { ...p.list, level: Math.max(0, Math.min(4, p.list.level + (e.shiftKey ? -1 : 1))) } };
        }
        return { ...p, leftIndent: Math.max(0, Math.min(216, p.leftIndent + delta)) };
      });
      latestParagraphs = next;
      renderParagraphsToDom(editor, next, scale, defaultStyle);
      if (offsets) restoreDomSelectionOffsets(editor, offsets.start, offsets.end);
      commitNow(false);
    }
  });

  editor.addEventListener('paste', (e) => {
    const files = e.clipboardData?.files;
    if (files && files.length > 0) {
      const imgFile = Array.from(files).find((f) => f.type.startsWith('image/'));
      if (imgFile) {
        e.preventDefault();
        cb.onPasteImageFile(obj.pageId, imgFile);
        return;
      }
    }
    const html = e.clipboardData?.getData('text/html');
    if (html) {
      e.preventDefault();
      const sanitized = sanitizePastedHtml(html, defaultStyle);
      const plain = sanitized.map((p) => p.runs.map((r) => r.text).join('')).join('\n');
      document.execCommand('insertText', false, plain);
      commitNow(false);
    }
  });

  editor.addEventListener('blur', () => {
    latestParagraphs = extractParagraphsFromDom(editor, latestParagraphs, defaultStyle);
    const empty = isRichTextEmpty(latestParagraphs);
    if (!empty) {
      commitNow(false);
    }
    cb.onExitTextBoxEdit(obj.id, empty);
  });

  wrapper.appendChild(editor);

  if (isSelected) {
    addResizeHandles(wrapper, obj, ['w', 'e'], false);
  }
}

function renderImageNode(
  wrapper: HTMLElement,
  obj: ImageObject,
  scale: number,
  isSelected: boolean,
  cropMode: boolean,
  cb: ObjectLayerCallbacks,
  attachMoveDrag: (el: HTMLElement, obj: ObjectItem) => void,
  addResizeHandles: (w: HTMLElement, o: ObjectItem, h: ResizeHandle[], lock: boolean) => void
): void {
  wrapper.classList.add('cursor-move');
  const url = cb.getImageObjectUrl(obj.assetId);

  const frame = document.createElement('div');
  frame.className = 'w-full h-full overflow-hidden relative pointer-events-none';
  if (obj.opacity !== undefined) frame.style.opacity = String(obj.opacity);

  if (url) {
    const img = document.createElement('img');
    img.src = url;
    img.alt = 'Inserted picture';
    img.draggable = false;
    if (obj.crop) {
      const c = obj.crop;
      img.style.position = 'absolute';
      img.style.width = `${(100 / Math.max(0.05, c.width)).toFixed(2)}%`;
      img.style.height = `${(100 / Math.max(0.05, c.height)).toFixed(2)}%`;
      img.style.left = `${((-c.x / Math.max(0.05, c.width)) * 100).toFixed(2)}%`;
      img.style.top = `${((-c.y / Math.max(0.05, c.height)) * 100).toFixed(2)}%`;
      img.style.maxWidth = 'none';
    } else {
      img.className = 'w-full h-full object-fill block';
    }
    frame.appendChild(img);
  }
  wrapper.appendChild(frame);
  attachMoveDrag(wrapper, obj);

  if (isSelected && !cropMode) {
    addResizeHandles(wrapper, obj, ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'], obj.aspectLocked);
    // Top rotate handle
    const rotBtn = document.createElement('button');
    rotBtn.type = 'button';
    rotBtn.title = 'Rotate 15° clockwise';
    rotBtn.textContent = '↻';
    rotBtn.className =
      'absolute -top-6 left-1/2 -translate-x-1/2 w-5 h-5 rounded-full bg-[#4F46E5] text-white text-[11px] flex items-center justify-center shadow cursor-pointer z-30';
    rotBtn.addEventListener('mousedown', (e) => e.stopPropagation());
    rotBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      cb.onRotateObject(obj.id, 15);
    });
    wrapper.appendChild(rotBtn);
  }

  if (isSelected && cropMode) {
    const cropBox = document.createElement('div');
    cropBox.className = 'absolute inset-0 border-2 border-emerald-500 bg-emerald-500/10 z-30';
    const handles: ResizeHandle[] = ['nw', 'ne', 'se', 'sw'];
    const pos: Record<string, string> = {
      nw: '-top-1.5 -left-1.5 cursor-nwse-resize',
      ne: '-top-1.5 -right-1.5 cursor-nesw-resize',
      se: '-bottom-1.5 -right-1.5 cursor-nwse-resize',
      sw: '-bottom-1.5 -left-1.5 cursor-nesw-resize',
    };
    for (const h of handles) {
      const dot = document.createElement('div');
      dot.className = `absolute w-3 h-3 bg-emerald-500 border border-white ${pos[h]}`;
      dot.addEventListener('mousedown', (e) => {
        e.stopPropagation();
        const startX = e.clientX;
        const startY = e.clientY;
        const origCrop = obj.crop ?? { x: 0, y: 0, width: 1, height: 1 };
        const onUp = (ev: MouseEvent) => {
          window.removeEventListener('mouseup', onUp);
          const dxNorm = (ev.clientX - startX) / Math.max(20, obj.width * scale);
          const dyNorm = (ev.clientY - startY) / Math.max(20, obj.height * scale);
          cb.onUpdateCrop(obj.id, computeCropRectUpdate(origCrop, h, dxNorm, dyNorm));
        };
        window.addEventListener('mouseup', onUp);
      });
      cropBox.appendChild(dot);
    }
    wrapper.appendChild(cropBox);
  }
}

function addLineEndpointHandles(
  wrapper: HTMLElement,
  obj: LineObject,
  scale: number,
  cb: ObjectLayerCallbacks
): void {
  const makeEnd = (which: 'start' | 'end', px: number, py: number) => {
    const dot = document.createElement('div');
    dot.className =
      'absolute w-3 h-3 rounded-full bg-white border-2 border-[#4F46E5] -translate-x-1/2 -translate-y-1/2 cursor-crosshair z-30';
    dot.style.left = `${(px - obj.x) * scale}px`;
    dot.style.top = `${(py - obj.y) * scale}px`;
    dot.addEventListener('mousedown', (e) => {
      e.stopPropagation();
      const startClientX = e.clientX;
      const startClientY = e.clientY;
      const onUp = (ev: MouseEvent) => {
        window.removeEventListener('mouseup', onUp);
        const dx = (ev.clientX - startClientX) / scale;
        const dy = (ev.clientY - startClientY) / scale;
        let nx1 = which === 'start' ? obj.x1 + dx : obj.x1;
        let ny1 = which === 'start' ? obj.y1 + dy : obj.y1;
        let nx2 = which === 'end' ? obj.x2 + dx : obj.x2;
        let ny2 = which === 'end' ? obj.y2 + dy : obj.y2;

        // Shift constrains to 0, 45, or 90 degrees
        if (ev.shiftKey) {
          const anchorX = which === 'end' ? nx1 : nx2;
          const anchorY = which === 'end' ? ny1 : ny2;
          const freeX = which === 'end' ? nx2 : nx1;
          const freeY = which === 'end' ? ny2 : ny1;
          const ang = Math.atan2(freeY - anchorY, freeX - anchorX);
          const snappedAng = Math.round(ang / (Math.PI / 4)) * (Math.PI / 4);
          const dist = Math.hypot(freeX - anchorX, freeY - anchorY);
          const sx = anchorX + dist * Math.cos(snappedAng);
          const sy = anchorY + dist * Math.sin(snappedAng);
          if (which === 'end') {
            nx2 = sx;
            ny2 = sy;
          } else {
            nx1 = sx;
            ny1 = sy;
          }
        }

        const minX = Math.min(nx1, nx2);
        const minY = Math.min(ny1, ny2);
        const w = Math.max(8, Math.abs(nx2 - nx1));
        const h = Math.max(8, Math.abs(ny2 - ny1));
        cb.onResizeObject(obj.id, minX, minY, w, h, { x1: nx1, y1: ny1, x2: nx2, y2: ny2 });
      };
      window.addEventListener('mouseup', onUp);
    });
    wrapper.appendChild(dot);
  };

  makeEnd('start', obj.x1, obj.y1);
  makeEnd('end', obj.x2, obj.y2);
}

function renderTableNode(
  wrapper: HTMLElement,
  obj: TableObject,
  pageHeightPt: number,
  scale: number,
  isSelected: boolean,
  editingCell: { tableId: string; rowIdx: number; colIdx: number } | null,
  defaultStyle: TextRunStyle,
  cb: ObjectLayerCallbacks,
  attachMoveDrag: (el: HTMLElement, obj: ObjectItem, handleEl?: HTMLElement) => void
): void {
  const dragBar = document.createElement('div');
  dragBar.title = 'Drag to move table';
  dragBar.className =
    'absolute -top-3 left-0 px-1.5 h-3 rounded-t bg-[#4F46E5] text-white text-[9px] leading-3 cursor-move z-30 ' +
    (isSelected || editingCell?.tableId === obj.id ? 'flex items-center' : 'hidden group-hover:flex');
  dragBar.textContent = 'Table';
  wrapper.appendChild(dragBar);
  attachMoveDrag(wrapper, obj, dragBar);

  const table = document.createElement('table');
  table.className = 'w-full border-collapse table-fixed bg-transparent';
  table.style.width = `${obj.width * scale}px`;

  obj.rows.forEach((row, rIdx) => {
    const tr = document.createElement('tr');
    const rowH = (obj.rowHeights[rIdx] ?? 24) * scale;
    tr.style.minHeight = `${rowH}px`;

    row.cells.forEach((cell, cIdx) => {
      const td = document.createElement('td');
      td.style.width = `${(obj.colWidths[cIdx] ?? 80) * scale}px`;
      td.style.minHeight = `${rowH}px`;
      td.style.padding = `${3 * scale}px ${4 * scale}px`;
      td.style.verticalAlign = cell.vAlign ?? 'top';
      if (cell.shading) td.style.backgroundColor = cell.shading;

      const b = cell.borders;
      const sideCss = (side?: { enabled: boolean; color: string; width: number }) =>
        side?.enabled === false ? 'none' : `${Math.max(0.5, (side?.width ?? 0.75) * scale)}px solid ${side?.color ?? '#111827'}`;
      td.style.borderTop = sideCss(b?.top);
      td.style.borderRight = sideCss(b?.right);
      td.style.borderBottom = sideCss(b?.bottom);
      td.style.borderLeft = sideCss(b?.left);

      const cellDiv = document.createElement('div');
      cellDiv.contentEditable = 'true';
      cellDiv.spellcheck = true;
      cellDiv.className = 'outline-none w-full min-h-[1em] cursor-text select-text';
      const cellStyle =
        obj.boldHeaderRow && rIdx === 0 ? { ...defaultStyle, bold: true } : defaultStyle;
      const paras = cell.paragraphs.length > 0 ? cell.paragraphs : [createParagraph('', cellStyle)];
      renderParagraphsToDom(cellDiv, paras, scale, cellStyle);

      cellDiv.addEventListener('mousedown', (e) => {
        e.stopPropagation();
        cb.onSelectObjects([obj.id]);
        cb.onSelectTableCell(obj.id, rIdx, cIdx);
      });

      cellDiv.addEventListener('keydown', (e) => {
        if (e.key === 'Tab') {
          e.preventDefault();
          const parsed = extractParagraphsFromDom(cellDiv, paras, cellStyle);
          const newH = Math.max(obj.rowHeights[rIdx] ?? 24, td.scrollHeight / scale);
          cb.onCommitTableCell(obj.id, rIdx, cIdx, parsed, newH);
          cb.onTableTabNext(obj.id, rIdx, cIdx, e.shiftKey);
        }
      });

      cellDiv.addEventListener('blur', () => {
        const parsed = extractParagraphsFromDom(cellDiv, paras, cellStyle);
        const newH = Math.max(obj.rowHeights[rIdx] ?? 24, td.scrollHeight / scale);
        if (obj.y + obj.height > pageHeightPt) {
          cb.onNotify('Table exceeds page height. Consider moving it up or shortening rows.', 'info');
        }
        cb.onCommitTableCell(obj.id, rIdx, cIdx, parsed, newH);
      });

      td.appendChild(cellDiv);
      tr.appendChild(td);
    });

    table.appendChild(tr);
  });

  wrapper.appendChild(table);

  // Column resize handles when selected
  if (isSelected || editingCell?.tableId === obj.id) {
    let accX = 0;
    obj.colWidths.forEach((cw, cIdx) => {
      accX += cw;
      const colHandle = document.createElement('div');
      colHandle.title = 'Drag to resize column';
      colHandle.className =
        'absolute top-0 bottom-0 w-1.5 -translate-x-1/2 cursor-col-resize hover:bg-[#4F46E5]/50 z-30';
      colHandle.style.left = `${accX * scale}px`;
      colHandle.addEventListener('mousedown', (e) => {
        e.stopPropagation();
        const sx = e.clientX;
        const onUp = (ev: MouseEvent) => {
          window.removeEventListener('mouseup', onUp);
          const dx = (ev.clientX - sx) / scale;
          cb.onResizeTableTrack(obj.id, 'col', cIdx, Math.max(24, cw + dx));
        };
        window.addEventListener('mouseup', onUp);
      });
      wrapper.appendChild(colHandle);
    });
  }
}
