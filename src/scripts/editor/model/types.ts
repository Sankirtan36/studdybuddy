export type PageRotation = 0 | 90 | 180 | 270;

export type PageOrientation = 'portrait' | 'landscape';

export interface PageMargins {
  top: number;    // pt
  bottom: number; // pt
  left: number;   // pt
  right: number;  // pt
}

export interface PageSizePreset {
  name: 'A4' | 'Letter' | 'Legal' | 'Custom';
  width: number;  // pt
  height: number; // pt
}

export interface SourceFileMeta {
  id: string;
  name: string;
  sizeBytes: number;
  pageCount: number;
}

export interface ImageAssetMeta {
  id: string;
  name: string;
  mimeType: 'image/png' | 'image/jpeg';
  width: number;  // natural px
  height: number; // natural px
  sizeBytes: number;
  downscaledFrom?: { width: number; height: number };
}

export interface UploadedFontMeta {
  id: string;
  family: string;
  fileName: string;
  format: 'ttf' | 'otf' | 'woff' | 'woff2';
  sizeBytes: number;
}

export type PageSource =
  | {
      type: 'pdf';
      fileId: string;
      pageIndex: number; // 0-based index in source PDF
    }
  | {
      type: 'blank';
    };

export interface Page {
  id: string;
  source: PageSource;
  width: number;  // points (e.g. 595.28 for A4)
  height: number; // points (e.g. 841.89 for A4)
  rotation: PageRotation;
}

export type EditorFontFamily = string;

export interface TextRunStyle {
  fontFamily: EditorFontFamily;
  fontSize: number; // pt
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  color: string; // hex e.g. '#1E293B'
  subscript?: boolean;
  superscript?: boolean;
  highlightColor?: string | null;
}

export interface TextRun extends TextRunStyle {
  text: string;
}

export type ParagraphAlign = 'left' | 'center' | 'right' | 'justify';

export type ListBulletStyle = 'disc' | 'circle' | 'square';
export type ListNumberStyle = 'decimal' | 'lowerAlpha' | 'lowerRoman';

export interface ParagraphListConfig {
  type: 'bullet' | 'number';
  style: ListBulletStyle | ListNumberStyle;
  level: number; // 0..4
  startAt?: number;
}

export interface RichParagraph {
  id: string;
  runs: TextRun[];
  align: ParagraphAlign;
  lineSpacing: number;     // 1.0, 1.15, 1.5, 2.0
  spaceBefore: number;     // pt
  spaceAfter: number;      // pt
  leftIndent: number;      // pt
  rightIndent: number;     // pt
  firstLineIndent: number; // pt
  list?: ParagraphListConfig;
}

export interface MeasuredLineRun {
  text: string;
  style: TextRunStyle;
  width: number;
}

export interface MeasuredLine {
  paragraphId: string;
  align: ParagraphAlign;
  runs: MeasuredLineRun[];
  listMarker?: string;
  indentLeft: number;
  indentRight: number;
  lineHeight: number;
  fontSizeMax: number;
  spaceBefore: number;
  spaceAfter: number;
  isLastLineInParagraph: boolean;
}

export type HFFieldType = 'page' | 'pages' | 'sectionPages' | 'date';

export type HFBlock =
  | { type: 'text'; runs: TextRun[] }
  | { type: 'field'; field: HFFieldType; format?: string; style?: Partial<TextRunStyle> }
  | { type: 'image'; assetId: string; width: number; height: number };

export type HFZoneName = 'left' | 'center' | 'right';

export interface HFContent {
  left: HFBlock[];
  center: HFBlock[];
  right: HFBlock[];
}

export type HFVariant = 'default' | 'first' | 'odd' | 'even';

export interface HeaderFooterConfig {
  linkToPrevious: boolean; // ignored for the first section
  differentFirstPage: boolean;
  differentOddEven: boolean;
  distanceFromEdge: number; // pt, from page top (header) or bottom (footer)
  content: {
    default: HFContent;
    first?: HFContent;
    odd?: HFContent;
    even?: HFContent;
  };
}

export type NumberingFormat =
  | 'decimal'
  | 'lowerRoman'
  | 'upperRoman'
  | 'lowerAlpha'
  | 'upperAlpha';

export interface NumberingConfig {
  enabled: boolean;
  position: 'header' | 'footer';
  align: HFZoneName;
  format: NumberingFormat;
  startAt: number;
  continueFromPrevious: boolean;
  hideOnFirstPage: boolean;
  textTemplate: string;
}

export interface Section {
  id: string;
  startPageId: string;
  pageSize?: PageSizePreset;
  orientation?: PageOrientation;
  margins?: PageMargins;
  header: HeaderFooterConfig;
  footer: HeaderFooterConfig;
  numbering: NumberingConfig;
}

export interface BaseObjectItem {
  id: string;
  pageId: string;
  x: number;        // pt from visual left
  y: number;        // pt from visual top
  width: number;    // pt
  height: number;   // pt
  rotation: number; // degrees clockwise
  zIndex: number;
}

export interface TextBoxStyle {
  fillColor?: string | null;
  borderColor?: string | null;
  borderWidth?: number;
}

export interface TextBoxObject extends BaseObjectItem {
  type: 'textbox';
  paragraphs: RichParagraph[];
  committedLines?: MeasuredLine[];
  style?: TextBoxStyle;
  autoHeight: boolean;
}

export interface CropRect {
  x: number;      // normalized 0..1
  y: number;      // normalized 0..1
  width: number;  // normalized 0..1
  height: number; // normalized 0..1
}

export interface ImageObject extends BaseObjectItem {
  type: 'image';
  assetId: string;
  aspectLocked: boolean;
  crop?: CropRect;
  opacity?: number;
}

export type ShapeKind =
  | 'rectangle'
  | 'roundedRect'
  | 'ellipse'
  | 'triangle'
  | 'diamond'
  | 'rightArrow';

export type DashStyle = 'solid' | 'dashed' | 'dotted';

export interface ShapeObject extends BaseObjectItem {
  type: 'shape';
  shapeKind: ShapeKind;
  fillColor: string | null;
  strokeColor: string;
  strokeWidth: number;
  dashStyle: DashStyle;
  opacity?: number;
}

export interface LineObject extends BaseObjectItem {
  type: 'line';
  x1: number; // pt from visual left
  y1: number; // pt from visual top
  x2: number; // pt from visual left
  y2: number; // pt from visual top
  strokeColor: string;
  strokeWidth: number;
  dashStyle: DashStyle;
  startArrow: boolean;
  endArrow: boolean;
}

export interface CellBorderSide {
  enabled: boolean;
  color: string;
  width: number;
}

export interface CellBorders {
  top: CellBorderSide;
  right: CellBorderSide;
  bottom: CellBorderSide;
  left: CellBorderSide;
}

export type CellVAlign = 'top' | 'middle' | 'bottom';

export interface TableCell {
  id: string;
  paragraphs: RichParagraph[];
  colSpan?: number;
  rowSpan?: number;
  mergedInto?: string;
  shading?: string | null;
  vAlign?: CellVAlign;
  borders?: CellBorders;
}

export interface TableRow {
  id: string;
  cells: TableCell[];
}

export interface TableObject extends BaseObjectItem {
  type: 'table';
  colWidths: number[];
  rowHeights: number[];
  rows: TableRow[];
  boldHeaderRow?: boolean;
}

export type ObjectItem =
  | TextBoxObject
  | ImageObject
  | ShapeObject
  | LineObject
  | TableObject;

export interface EditorDocument {
  version: number; // Phase 3 = 3
  id: string;
  title: string;
  sourceFiles: SourceFileMeta[];
  assets: Record<string, ImageAssetMeta>;
  uploadedFonts: Record<string, UploadedFontMeta>;
  defaultMargins: PageMargins;
  defaultTextStyle: TextRunStyle;
  pages: Page[];
  sections: Section[];
  objects: ObjectItem[];
}

export interface SerializedEditorSession {
  version: number;
  doc: EditorDocument;
  savedAt: number;
}
