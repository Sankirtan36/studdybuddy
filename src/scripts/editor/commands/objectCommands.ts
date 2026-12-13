import type {
  CropRect,
  EditorDocument,
  ImageAssetMeta,
  ImageObject,
  LineObject,
  MeasuredLine,
  ObjectItem,
  RichParagraph,
  ShapeObject,
  TableObject,
  TextBoxObject,
  TextBoxStyle,
  TextRunStyle,
} from '../model/types';
import { cloneObjectItem, createObjectId } from '../model/documentModel';
import type { Command } from './commandStack';

function getNextZIndex(doc: EditorDocument, pageId: string): number {
  let maxZ = 0;
  for (const o of doc.objects) {
    if (o.pageId === pageId && o.zIndex > maxZ) maxZ = o.zIndex;
  }
  return maxZ + 1;
}

export class CreateTextBoxCommand implements Command {
  readonly label = 'Insert text box';
  private readonly item: TextBoxObject;

  constructor(item: Omit<TextBoxObject, 'zIndex'> & { zIndex?: number }) {
    this.item = {
      ...item,
      zIndex: item.zIndex ?? 1,
    };
  }

  do(doc: EditorDocument): EditorDocument {
    const zIndex = getNextZIndex(doc, this.item.pageId);
    const created: TextBoxObject = { ...this.item, zIndex };
    return {
      ...doc,
      objects: [...doc.objects, created],
    };
  }

  undo(doc: EditorDocument): EditorDocument {
    return {
      ...doc,
      objects: doc.objects.filter((o) => o.id !== this.item.id),
    };
  }
}

export class EditTextCommand implements Command {
  readonly label = 'Edit text';
  readonly coalesceKey?: string;
  private readonly objectId: string;
  private readonly nextParagraphs: RichParagraph[];
  private readonly nextLines?: MeasuredLine[];
  private readonly nextHeight?: number;
  private prevSnapshot: TextBoxObject | null = null;

  constructor(
    objectId: string,
    nextParagraphs: RichParagraph[],
    nextLines?: MeasuredLine[],
    nextHeight?: number,
    coalesceKey?: string
  ) {
    this.objectId = objectId;
    this.nextParagraphs = JSON.parse(JSON.stringify(nextParagraphs)) as RichParagraph[];
    this.nextLines = nextLines ? (JSON.parse(JSON.stringify(nextLines)) as MeasuredLine[]) : undefined;
    this.nextHeight = nextHeight;
    this.coalesceKey = coalesceKey;
  }

  do(doc: EditorDocument): EditorDocument {
    const idx = doc.objects.findIndex((o) => o.id === this.objectId && o.type === 'textbox');
    if (idx === -1) return doc;
    const orig = doc.objects[idx] as TextBoxObject;
    if (!this.prevSnapshot) {
      this.prevSnapshot = cloneObjectItem(orig) as TextBoxObject;
    }
    const updated: TextBoxObject = {
      ...orig,
      paragraphs: JSON.parse(JSON.stringify(this.nextParagraphs)) as RichParagraph[],
      ...(this.nextLines ? { committedLines: this.nextLines } : {}),
      ...(this.nextHeight !== undefined && orig.autoHeight ? { height: this.nextHeight } : {}),
    };
    const nextObjects = [...doc.objects];
    nextObjects[idx] = updated;
    return { ...doc, objects: nextObjects };
  }

  undo(doc: EditorDocument): EditorDocument {
    if (!this.prevSnapshot) return doc;
    const prev = this.prevSnapshot;
    return {
      ...doc,
      objects: doc.objects.map((o) => (o.id === this.objectId ? cloneObjectItem(prev) : o)),
    };
  }

  mergeWith(next: Command): Command | null {
    if (!(next instanceof EditTextCommand) || next.objectId !== this.objectId) {
      return null;
    }
    const merged = new EditTextCommand(
      this.objectId,
      next.nextParagraphs,
      next.nextLines,
      next.nextHeight,
      this.coalesceKey
    );
    merged.prevSnapshot = this.prevSnapshot;
    return merged;
  }
}

export class ApplyFormatCommand implements Command {
  readonly label: string;
  private readonly updates: Array<{
    objectId: string;
    paragraphs: RichParagraph[];
    committedLines?: MeasuredLine[];
    height?: number;
  }>;
  private prevObjects: Map<string, ObjectItem> | null = null;

  constructor(
    updates: Array<{
      objectId: string;
      paragraphs: RichParagraph[];
      committedLines?: MeasuredLine[];
      height?: number;
    }>,
    label = 'Format text'
  ) {
    this.updates = updates.map((u) => ({
      objectId: u.objectId,
      paragraphs: JSON.parse(JSON.stringify(u.paragraphs)) as RichParagraph[],
      ...(u.committedLines ? { committedLines: u.committedLines } : {}),
      ...(u.height !== undefined ? { height: u.height } : {}),
    }));
    this.label = label;
  }

  do(doc: EditorDocument): EditorDocument {
    const map = new Map(this.updates.map((u) => [u.objectId, u]));
    if (!this.prevObjects) {
      this.prevObjects = new Map();
      for (const o of doc.objects) {
        if (map.has(o.id)) this.prevObjects.set(o.id, cloneObjectItem(o));
      }
    }
    const nextObjects = doc.objects.map((o) => {
      const upd = map.get(o.id);
      if (!upd || o.type !== 'textbox') return o;
      return {
        ...o,
        paragraphs: JSON.parse(JSON.stringify(upd.paragraphs)) as RichParagraph[],
        ...(upd.committedLines ? { committedLines: upd.committedLines } : {}),
        ...(upd.height !== undefined && o.autoHeight ? { height: upd.height } : {}),
      };
    });
    return { ...doc, objects: nextObjects };
  }

  undo(doc: EditorDocument): EditorDocument {
    if (!this.prevObjects) return doc;
    const prevMap = this.prevObjects;
    return {
      ...doc,
      objects: doc.objects.map((o) => {
        const prev = prevMap.get(o.id);
        return prev ? cloneObjectItem(prev) : o;
      }),
    };
  }
}

export class EditTextBoxStyleCommand implements Command {
  readonly label = 'Style text box';
  private readonly objectIds: string[];
  private readonly stylePatch: TextBoxStyle;
  private prevStyles: Map<string, TextBoxStyle | undefined> | null = null;

  constructor(objectIds: string[], stylePatch: TextBoxStyle) {
    this.objectIds = [...objectIds];
    this.stylePatch = { ...stylePatch };
  }

  do(doc: EditorDocument): EditorDocument {
    const set = new Set(this.objectIds);
    if (!this.prevStyles) {
      this.prevStyles = new Map();
      for (const o of doc.objects) {
        if (set.has(o.id) && o.type === 'textbox') {
          this.prevStyles.set(o.id, o.style ? { ...o.style } : undefined);
        }
      }
    }
    return {
      ...doc,
      objects: doc.objects.map((o) =>
        set.has(o.id) && o.type === 'textbox'
          ? { ...o, style: { ...(o.style ?? {}), ...this.stylePatch } }
          : o
      ),
    };
  }

  undo(doc: EditorDocument): EditorDocument {
    if (!this.prevStyles) return doc;
    const prev = this.prevStyles;
    return {
      ...doc,
      objects: doc.objects.map((o) =>
        prev.has(o.id) && o.type === 'textbox' ? { ...o, style: prev.get(o.id) } : o
      ),
    };
  }
}

export interface ObjectMoveSpec {
  id: string;
  pageId: string;
  x: number;
  y: number;
  x1?: number;
  y1?: number;
  x2?: number;
  y2?: number;
}

export class MoveObjectsCommand implements Command {
  readonly label = 'Move';
  private readonly moves: ObjectMoveSpec[];
  private prevObjects: Map<string, ObjectItem> | null = null;

  constructor(moves: ObjectMoveSpec[]) {
    this.moves = moves.map((m) => ({ ...m }));
  }

  do(doc: EditorDocument): EditorDocument {
    const map = new Map(this.moves.map((m) => [m.id, m]));
    if (!this.prevObjects) {
      this.prevObjects = new Map();
      for (const o of doc.objects) {
        if (map.has(o.id)) this.prevObjects.set(o.id, cloneObjectItem(o));
      }
    }
    return {
      ...doc,
      objects: doc.objects.map((o) => {
        const mv = map.get(o.id);
        if (!mv) return o;
        if (o.type === 'line' && mv.x1 !== undefined && mv.y1 !== undefined && mv.x2 !== undefined && mv.y2 !== undefined) {
          return {
            ...o,
            pageId: mv.pageId,
            x: mv.x,
            y: mv.y,
            x1: mv.x1,
            y1: mv.y1,
            x2: mv.x2,
            y2: mv.y2,
          };
        }
        return { ...o, pageId: mv.pageId, x: mv.x, y: mv.y };
      }),
    };
  }

  undo(doc: EditorDocument): EditorDocument {
    if (!this.prevObjects) return doc;
    const prev = this.prevObjects;
    return {
      ...doc,
      objects: doc.objects.map((o) => (prev.has(o.id) ? cloneObjectItem(prev.get(o.id)!) : o)),
    };
  }
}

export interface ObjectResizeSpec {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  x1?: number;
  y1?: number;
  x2?: number;
  y2?: number;
  committedLines?: MeasuredLine[];
}

export class ResizeObjectsCommand implements Command {
  readonly label = 'Resize';
  private readonly resizes: ObjectResizeSpec[];
  private prevObjects: Map<string, ObjectItem> | null = null;

  constructor(resizes: ObjectResizeSpec[]) {
    this.resizes = resizes.map((r) => ({ ...r }));
  }

  do(doc: EditorDocument): EditorDocument {
    const map = new Map(this.resizes.map((r) => [r.id, r]));
    if (!this.prevObjects) {
      this.prevObjects = new Map();
      for (const o of doc.objects) {
        if (map.has(o.id)) this.prevObjects.set(o.id, cloneObjectItem(o));
      }
    }
    return {
      ...doc,
      objects: doc.objects.map((o) => {
        const rs = map.get(o.id);
        if (!rs) return o;
        if (o.type === 'line' && rs.x1 !== undefined && rs.y1 !== undefined && rs.x2 !== undefined && rs.y2 !== undefined) {
          return {
            ...o,
            x: rs.x,
            y: rs.y,
            width: rs.width,
            height: rs.height,
            x1: rs.x1,
            y1: rs.y1,
            x2: rs.x2,
            y2: rs.y2,
          };
        }
        if (o.type === 'textbox' && rs.committedLines) {
          return {
            ...o,
            x: rs.x,
            y: rs.y,
            width: rs.width,
            height: rs.height,
            committedLines: rs.committedLines,
          };
        }
        return { ...o, x: rs.x, y: rs.y, width: rs.width, height: rs.height };
      }),
    };
  }

  undo(doc: EditorDocument): EditorDocument {
    if (!this.prevObjects) return doc;
    const prev = this.prevObjects;
    return {
      ...doc,
      objects: doc.objects.map((o) => (prev.has(o.id) ? cloneObjectItem(prev.get(o.id)!) : o)),
    };
  }
}

export class RotateObjectsCommand implements Command {
  readonly label = 'Rotate object';
  private readonly objectIds: string[];
  private readonly deltaDeg: number;

  constructor(objectIds: string[], deltaDeg: number) {
    this.objectIds = [...objectIds];
    this.deltaDeg = deltaDeg;
  }

  do(doc: EditorDocument): EditorDocument {
    const set = new Set(this.objectIds);
    return {
      ...doc,
      objects: doc.objects.map((o) =>
        set.has(o.id) ? { ...o, rotation: ((o.rotation + this.deltaDeg) % 360 + 360) % 360 } : o
      ),
    };
  }

  undo(doc: EditorDocument): EditorDocument {
    const set = new Set(this.objectIds);
    return {
      ...doc,
      objects: doc.objects.map((o) =>
        set.has(o.id) ? { ...o, rotation: ((o.rotation - this.deltaDeg) % 360 + 360) % 360 } : o
      ),
    };
  }
}

export class DeleteObjectsCommand implements Command {
  readonly label: string;
  private readonly objectIds: string[];
  private prevObjects: ObjectItem[] | null = null;

  constructor(objectIds: string[]) {
    this.objectIds = [...objectIds];
    this.label = objectIds.length > 1 ? `Delete ${objectIds.length} objects` : 'Delete object';
  }

  do(doc: EditorDocument): EditorDocument {
    this.prevObjects = doc.objects;
    const removeSet = new Set(this.objectIds);
    return {
      ...doc,
      objects: doc.objects.filter((o) => !removeSet.has(o.id)),
    };
  }

  undo(doc: EditorDocument): EditorDocument {
    if (!this.prevObjects) return doc;
    return { ...doc, objects: this.prevObjects };
  }
}

export class PasteObjectsCommand implements Command {
  readonly label = 'Paste objects';
  private readonly copies: ObjectItem[];

  constructor(sourceObjects: ObjectItem[], targetPageId: string, offsetPt = 16) {
    this.copies = sourceObjects.map((src) => {
      const cloned = cloneObjectItem(src, targetPageId, createObjectId(src.type));
      cloned.x += offsetPt;
      cloned.y += offsetPt;
      if (cloned.type === 'line') {
        cloned.x1 += offsetPt;
        cloned.y1 += offsetPt;
        cloned.x2 += offsetPt;
        cloned.y2 += offsetPt;
      }
      return cloned;
    });
  }

  getPastedIds(): string[] {
    return this.copies.map((c) => c.id);
  }

  do(doc: EditorDocument): EditorDocument {
    const targetPageId = this.copies[0]?.pageId;
    let z = targetPageId ? getNextZIndex(doc, targetPageId) : 1;
    const stamped = this.copies.map((c) => ({ ...c, zIndex: z++ }));
    return {
      ...doc,
      objects: [...doc.objects, ...stamped],
    };
  }

  undo(doc: EditorDocument): EditorDocument {
    const ids = new Set(this.copies.map((c) => c.id));
    return {
      ...doc,
      objects: doc.objects.filter((o) => !ids.has(o.id)),
    };
  }
}

export class InsertImageCommand implements Command {
  readonly label = 'Insert picture';
  private readonly imageObj: ImageObject;
  private readonly assetMeta: ImageAssetMeta;
  private prevAssets: Record<string, ImageAssetMeta> | null = null;

  constructor(imageObj: Omit<ImageObject, 'zIndex'>, assetMeta: ImageAssetMeta) {
    this.imageObj = { ...imageObj, zIndex: 1 };
    this.assetMeta = { ...assetMeta };
  }

  do(doc: EditorDocument): EditorDocument {
    if (!this.prevAssets) {
      this.prevAssets = { ...doc.assets };
    }
    const zIndex = getNextZIndex(doc, this.imageObj.pageId);
    const created: ImageObject = { ...this.imageObj, zIndex };
    return {
      ...doc,
      assets: { ...doc.assets, [this.assetMeta.id]: this.assetMeta },
      objects: [...doc.objects, created],
    };
  }

  undo(doc: EditorDocument): EditorDocument {
    return {
      ...doc,
      assets: this.prevAssets ?? doc.assets,
      objects: doc.objects.filter((o) => o.id !== this.imageObj.id),
    };
  }
}

export class CropImageCommand implements Command {
  readonly label = 'Crop picture';
  private readonly objectId: string;
  private readonly nextCrop: CropRect;
  private prevCrop: CropRect | undefined;

  constructor(objectId: string, nextCrop: CropRect) {
    this.objectId = objectId;
    this.nextCrop = { ...nextCrop };
  }

  do(doc: EditorDocument): EditorDocument {
    const obj = doc.objects.find((o) => o.id === this.objectId && o.type === 'image') as
      | ImageObject
      | undefined;
    if (!obj) return doc;
    if (!this.prevCrop && obj.crop) {
      this.prevCrop = { ...obj.crop };
    }
    return {
      ...doc,
      objects: doc.objects.map((o) =>
        o.id === this.objectId && o.type === 'image' ? { ...o, crop: { ...this.nextCrop } } : o
      ),
    };
  }

  undo(doc: EditorDocument): EditorDocument {
    return {
      ...doc,
      objects: doc.objects.map((o) => {
        if (o.id !== this.objectId || o.type !== 'image') return o;
        const copy: ImageObject = { ...o };
        if (this.prevCrop) copy.crop = { ...this.prevCrop };
        else delete copy.crop;
        return copy;
      }),
    };
  }
}

export class ReplaceImageCommand implements Command {
  readonly label = 'Replace picture';
  private readonly objectId: string;
  private readonly nextAsset: ImageAssetMeta;
  private prevAssetId: string | null = null;
  private prevAssets: Record<string, ImageAssetMeta> | null = null;

  constructor(objectId: string, nextAsset: ImageAssetMeta) {
    this.objectId = objectId;
    this.nextAsset = { ...nextAsset };
  }

  do(doc: EditorDocument): EditorDocument {
    const obj = doc.objects.find((o) => o.id === this.objectId && o.type === 'image') as
      | ImageObject
      | undefined;
    if (!obj) return doc;
    if (!this.prevAssetId) this.prevAssetId = obj.assetId;
    if (!this.prevAssets) this.prevAssets = { ...doc.assets };
    return {
      ...doc,
      assets: { ...doc.assets, [this.nextAsset.id]: this.nextAsset },
      objects: doc.objects.map((o) =>
        o.id === this.objectId && o.type === 'image' ? { ...o, assetId: this.nextAsset.id } : o
      ),
    };
  }

  undo(doc: EditorDocument): EditorDocument {
    if (!this.prevAssetId || !this.prevAssets) return doc;
    const prevId = this.prevAssetId;
    return {
      ...doc,
      assets: this.prevAssets,
      objects: doc.objects.map((o) =>
        o.id === this.objectId && o.type === 'image' ? { ...o, assetId: prevId } : o
      ),
    };
  }
}

export class InsertShapeCommand implements Command {
  readonly label: string;
  private readonly item: ShapeObject | LineObject;

  constructor(item: Omit<ShapeObject, 'zIndex'> | Omit<LineObject, 'zIndex'>) {
    this.item = { ...item, zIndex: 1 } as ShapeObject | LineObject;
    this.label = item.type === 'line' ? 'Insert line' : `Insert ${item.shapeKind}`;
  }

  do(doc: EditorDocument): EditorDocument {
    const zIndex = getNextZIndex(doc, this.item.pageId);
    const created = { ...this.item, zIndex } as ShapeObject | LineObject;
    return {
      ...doc,
      objects: [...doc.objects, created],
    };
  }

  undo(doc: EditorDocument): EditorDocument {
    return {
      ...doc,
      objects: doc.objects.filter((o) => o.id !== this.item.id),
    };
  }
}

export class EditShapeStyleCommand implements Command {
  readonly label = 'Format shape';
  private readonly objectId: string;
  private readonly patch: Partial<ShapeObject> & Partial<LineObject>;
  private prevObj: ObjectItem | null = null;

  constructor(objectId: string, patch: Partial<ShapeObject> & Partial<LineObject>) {
    this.objectId = objectId;
    this.patch = { ...patch };
  }

  do(doc: EditorDocument): EditorDocument {
    const target = doc.objects.find((o) => o.id === this.objectId);
    if (!target || (target.type !== 'shape' && target.type !== 'line')) return doc;
    if (!this.prevObj) this.prevObj = cloneObjectItem(target);
    return {
      ...doc,
      objects: doc.objects.map((o) =>
        o.id === this.objectId ? ({ ...o, ...this.patch } as ObjectItem) : o
      ),
    };
  }

  undo(doc: EditorDocument): EditorDocument {
    if (!this.prevObj) return doc;
    const prev = this.prevObj;
    return {
      ...doc,
      objects: doc.objects.map((o) => (o.id === this.objectId ? cloneObjectItem(prev) : o)),
    };
  }
}

export class InsertTableCommand implements Command {
  readonly label = 'Insert table';
  private readonly table: TableObject;

  constructor(table: Omit<TableObject, 'zIndex'>) {
    this.table = { ...table, zIndex: 1 };
  }

  do(doc: EditorDocument): EditorDocument {
    const zIndex = getNextZIndex(doc, this.table.pageId);
    const created: TableObject = {
      ...(cloneObjectItem(this.table) as TableObject),
      zIndex,
    };
    return {
      ...doc,
      objects: [...doc.objects, created],
    };
  }

  undo(doc: EditorDocument): EditorDocument {
    return {
      ...doc,
      objects: doc.objects.filter((o) => o.id !== this.table.id),
    };
  }
}

export class EditTableCommand implements Command {
  readonly label: string;
  private readonly tableId: string;
  private readonly mutator: (table: TableObject) => TableObject;
  private prevTable: TableObject | null = null;
  private nextTableSnapshot: TableObject | null = null;

  constructor(tableId: string, label: string, mutator: (table: TableObject) => TableObject) {
    this.tableId = tableId;
    this.label = label;
    this.mutator = mutator;
  }

  do(doc: EditorDocument): EditorDocument {
    const target = doc.objects.find((o) => o.id === this.tableId && o.type === 'table') as
      | TableObject
      | undefined;
    if (!target) return doc;
    if (!this.prevTable) this.prevTable = cloneObjectItem(target) as TableObject;
    if (!this.nextTableSnapshot) {
      this.nextTableSnapshot = cloneObjectItem(
        this.mutator(cloneObjectItem(target) as TableObject)
      ) as TableObject;
    }
    const next = cloneObjectItem(this.nextTableSnapshot) as TableObject;
    return {
      ...doc,
      objects: doc.objects.map((o) => (o.id === this.tableId ? next : o)),
    };
  }

  undo(doc: EditorDocument): EditorDocument {
    if (!this.prevTable) return doc;
    const prev = cloneObjectItem(this.prevTable) as TableObject;
    return {
      ...doc,
      objects: doc.objects.map((o) => (o.id === this.tableId ? prev : o)),
    };
  }
}

export type ArrangeOp =
  | 'bringToFront'
  | 'sendToBack'
  | 'bringForward'
  | 'sendBackward'
  | 'alignLeft'
  | 'alignCenter'
  | 'alignRight'
  | 'alignTop'
  | 'alignMiddle'
  | 'alignBottom'
  | 'distributeHorizontally'
  | 'distributeVertically';

export class ArrangeObjectsCommand implements Command {
  readonly label = 'Arrange objects';
  private readonly objectIds: string[];
  private readonly op: ArrangeOp;
  private prevObjects: ObjectItem[] | null = null;

  constructor(objectIds: string[], op: ArrangeOp) {
    this.objectIds = [...objectIds];
    this.op = op;
  }

  do(doc: EditorDocument): EditorDocument {
    if (this.objectIds.length === 0) return doc;
    if (!this.prevObjects) {
      this.prevObjects = doc.objects.map((o) => cloneObjectItem(o));
    }
    const selSet = new Set(this.objectIds);
    const selected = doc.objects.filter((o) => selSet.has(o.id));
    if (selected.length === 0) return doc;

    const pageId = selected[0].pageId;
    const pageObjs = doc.objects
      .filter((o) => o.pageId === pageId)
      .sort((a, b) => a.zIndex - b.zIndex);

    const updated = new Map<string, ObjectItem>();

    if (this.op === 'bringToFront' || this.op === 'sendToBack' || this.op === 'bringForward' || this.op === 'sendBackward') {
      let ordered = [...pageObjs];
      if (this.op === 'bringToFront') {
        ordered = [...ordered.filter((o) => !selSet.has(o.id)), ...ordered.filter((o) => selSet.has(o.id))];
      } else if (this.op === 'sendToBack') {
        ordered = [...ordered.filter((o) => selSet.has(o.id)), ...ordered.filter((o) => !selSet.has(o.id))];
      } else if (this.op === 'bringForward') {
        for (let i = ordered.length - 2; i >= 0; i--) {
          if (selSet.has(ordered[i].id) && !selSet.has(ordered[i + 1].id)) {
            [ordered[i], ordered[i + 1]] = [ordered[i + 1], ordered[i]];
          }
        }
      } else if (this.op === 'sendBackward') {
        for (let i = 1; i < ordered.length; i++) {
          if (selSet.has(ordered[i].id) && !selSet.has(ordered[i - 1].id)) {
            [ordered[i], ordered[i - 1]] = [ordered[i - 1], ordered[i]];
          }
        }
      }
      ordered.forEach((o, idx) => updated.set(o.id, { ...o, zIndex: idx + 1 }));
    } else if (selected.length >= 2) {
      const minX = Math.min(...selected.map((o) => o.x));
      const maxX = Math.max(...selected.map((o) => o.x + o.width));
      const minY = Math.min(...selected.map((o) => o.y));
      const maxY = Math.max(...selected.map((o) => o.y + o.height));

      if (this.op === 'alignLeft') selected.forEach((o) => updated.set(o.id, { ...o, x: minX }));
      else if (this.op === 'alignRight') selected.forEach((o) => updated.set(o.id, { ...o, x: maxX - o.width }));
      else if (this.op === 'alignCenter') {
        const cx = (minX + maxX) / 2;
        selected.forEach((o) => updated.set(o.id, { ...o, x: cx - o.width / 2 }));
      } else if (this.op === 'alignTop') selected.forEach((o) => updated.set(o.id, { ...o, y: minY }));
      else if (this.op === 'alignBottom') selected.forEach((o) => updated.set(o.id, { ...o, y: maxY - o.height }));
      else if (this.op === 'alignMiddle') {
        const cy = (minY + maxY) / 2;
        selected.forEach((o) => updated.set(o.id, { ...o, y: cy - o.height / 2 }));
      } else if (this.op === 'distributeHorizontally' && selected.length >= 3) {
        const sorted = [...selected].sort((a, b) => a.x - b.x);
        const totalW = sorted.reduce((acc, o) => acc + o.width, 0);
        const gap = (maxX - minX - totalW) / (sorted.length - 1);
        let cx = minX;
        for (const o of sorted) {
          updated.set(o.id, { ...o, x: cx });
          cx += o.width + gap;
        }
      } else if (this.op === 'distributeVertically' && selected.length >= 3) {
        const sorted = [...selected].sort((a, b) => a.y - b.y);
        const totalH = sorted.reduce((acc, o) => acc + o.height, 0);
        const gap = (maxY - minY - totalH) / (sorted.length - 1);
        let cy = minY;
        for (const o of sorted) {
          updated.set(o.id, { ...o, y: cy });
          cy += o.height + gap;
        }
      }
    }

    return {
      ...doc,
      objects: doc.objects.map((o) => updated.get(o.id) ?? o),
    };
  }

  undo(doc: EditorDocument): EditorDocument {
    if (!this.prevObjects) return doc;
    return {
      ...doc,
      objects: this.prevObjects.map((o) => cloneObjectItem(o)),
    };
  }
}

export class SetDefaultTextStyleCommand implements Command {
  readonly label = 'Set default text style';
  private readonly nextStyle: TextRunStyle;
  private prevStyle: TextRunStyle | null = null;

  constructor(nextStyle: TextRunStyle) {
    this.nextStyle = { ...nextStyle };
  }

  do(doc: EditorDocument): EditorDocument {
    if (!this.prevStyle) this.prevStyle = { ...doc.defaultTextStyle };
    return { ...doc, defaultTextStyle: { ...this.nextStyle } };
  }

  undo(doc: EditorDocument): EditorDocument {
    if (!this.prevStyle) return doc;
    return { ...doc, defaultTextStyle: { ...this.prevStyle } };
  }
}
