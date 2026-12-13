import type { CropRect, ObjectItem, Page, PageMargins } from './types';
import { getVisualPageDimensions } from './headerFooter';

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type ResizeHandle = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

export interface SnapGuide {
  axis: 'x' | 'y';
  pos: number; // pt from page left (x) or top (y)
}

export function clampRectToPage(rect: Rect, pageWidth: number, pageHeight: number): Rect {
  const width = Math.max(12, Math.min(rect.width, pageWidth));
  const height = Math.max(12, Math.min(rect.height, pageHeight));
  const x = Math.max(0, Math.min(rect.x, pageWidth - width));
  const y = Math.max(0, Math.min(rect.y, pageHeight - height));
  return { x, y, width, height };
}

export function resizeWithAspectLock(
  orig: Rect,
  handle: ResizeHandle,
  dx: number,
  dy: number,
  aspectLocked: boolean,
  minSize = 16
): Rect {
  let { x, y, width, height } = orig;
  const origRatio = orig.width / Math.max(1, orig.height);

  if (handle.includes('e')) {
    width = Math.max(minSize, orig.width + dx);
  }
  if (handle.includes('w')) {
    const nextW = Math.max(minSize, orig.width - dx);
    x = orig.x + (orig.width - nextW);
    width = nextW;
  }
  if (handle.includes('s')) {
    height = Math.max(minSize, orig.height + dy);
  }
  if (handle.includes('n')) {
    const nextH = Math.max(minSize, orig.height - dy);
    y = orig.y + (orig.height - nextH);
    height = nextH;
  }

  if (aspectLocked && (handle.length === 2 || handle === 'e' || handle === 'w' || handle === 'n' || handle === 's')) {
    if (handle === 'n' || handle === 's') {
      width = Math.max(minSize, height * origRatio);
    } else {
      const nextH = Math.max(minSize, width / origRatio);
      if (handle.includes('n')) {
        y = orig.y + (orig.height - nextH);
      }
      height = nextH;
    }
  }

  return { x, y, width, height };
}

export function computeCropRectUpdate(
  origCrop: CropRect,
  handle: ResizeHandle,
  dxNorm: number,
  dyNorm: number,
  minFrac = 0.08
): CropRect {
  let { x, y, width, height } = origCrop;
  const right = x + width;
  const bottom = y + height;

  if (handle.includes('w')) {
    const nx = Math.max(0, Math.min(right - minFrac, x + dxNorm));
    width = right - nx;
    x = nx;
  }
  if (handle.includes('e')) {
    width = Math.max(minFrac, Math.min(1 - x, width + dxNorm));
  }
  if (handle.includes('n')) {
    const ny = Math.max(0, Math.min(bottom - minFrac, y + dyNorm));
    height = bottom - ny;
    y = ny;
  }
  if (handle.includes('s')) {
    height = Math.max(minFrac, Math.min(1 - y, height + dyNorm));
  }

  return { x, y, width, height };
}

export function computeSnapGuides(
  moving: Rect,
  page: Page,
  margins: PageMargins,
  otherObjects: ObjectItem[],
  threshold = 5
): { x: number; y: number; guides: SnapGuide[] } {
  const dims = getVisualPageDimensions(page);
  const xTargets = [
    margins.left,
    dims.width - margins.right,
    dims.width / 2,
    ...otherObjects.flatMap((o) => [o.x, o.x + o.width / 2, o.x + o.width]),
  ];
  const yTargets = [
    margins.top,
    dims.height - margins.bottom,
    dims.height / 2,
    ...otherObjects.flatMap((o) => [o.y, o.y + o.height / 2, o.y + o.height]),
  ];

  let snappedX = moving.x;
  let bestDx = threshold + 1;
  let xGuide: number | null = null;

  const movingXEdges = [
    { offset: 0, val: moving.x },
    { offset: moving.width / 2, val: moving.x + moving.width / 2 },
    { offset: moving.width, val: moving.x + moving.width },
  ];

  for (const edge of movingXEdges) {
    for (const target of xTargets) {
      const diff = Math.abs(edge.val - target);
      if (diff <= threshold && diff < bestDx) {
        bestDx = diff;
        snappedX = target - edge.offset;
        xGuide = target;
      }
    }
  }

  let snappedY = moving.y;
  let bestDy = threshold + 1;
  let yGuide: number | null = null;

  const movingYEdges = [
    { offset: 0, val: moving.y },
    { offset: moving.height / 2, val: moving.y + moving.height / 2 },
    { offset: moving.height, val: moving.y + moving.height },
  ];

  for (const edge of movingYEdges) {
    for (const target of yTargets) {
      const diff = Math.abs(edge.val - target);
      if (diff <= threshold && diff < bestDy) {
        bestDy = diff;
        snappedY = target - edge.offset;
        yGuide = target;
      }
    }
  }

  const clamped = clampRectToPage(
    { x: snappedX, y: snappedY, width: moving.width, height: moving.height },
    dims.width,
    dims.height
  );

  const guides: SnapGuide[] = [];
  if (xGuide !== null) guides.push({ axis: 'x', pos: xGuide });
  if (yGuide !== null) guides.push({ axis: 'y', pos: yGuide });

  return { x: clamped.x, y: clamped.y, guides };
}

/**
 * Pure helper to determine which page a dragged object's center lands on
 * when given client coordinates and page bounding boxes.
 */
export function resolveCrossPageDrop(
  clientX: number,
  clientY: number,
  pageRects: Array<{ pageId: string; left: number; top: number; width: number; height: number; scale: number }>
): { pageId: string; ptX: number; ptY: number } | null {
  for (const pr of pageRects) {
    if (
      clientX >= pr.left &&
      clientX <= pr.left + pr.width &&
      clientY >= pr.top &&
      clientY <= pr.top + pr.height
    ) {
      return {
        pageId: pr.pageId,
        ptX: (clientX - pr.left) / Math.max(0.1, pr.scale),
        ptY: (clientY - pr.top) / Math.max(0.1, pr.scale),
      };
    }
  }
  return null;
}
