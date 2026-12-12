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

export type EditorFontFamily =
  | 'Helvetica'
  | 'Times-Roman'
  | 'Courier'
  | 'Inter'
  | 'Liberation Serif'
  | 'JetBrains Mono';

export interface TextRunStyle {
  fontFamily: EditorFontFamily | string;
  fontSize: number; // pt
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  color: string; // hex e.g. '#1E293B'
}

export interface TextRun extends TextRunStyle {
  text: string;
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
  startAt: number;              // number shown on the first page of this section
  continueFromPrevious: boolean; // if true, ignore startAt and continue the previous section
  hideOnFirstPage: boolean;
  textTemplate: string;         // default "{page}", e.g. "Page {page} of {sectionPages}"
}

export interface Section {
  id: string;
  startPageId: string; // first page of the section; section runs until the next section's start
  pageSize?: PageSizePreset;
  orientation?: PageOrientation;
  margins?: PageMargins;
  header: HeaderFooterConfig;
  footer: HeaderFooterConfig;
  numbering: NumberingConfig;
}

export interface ObjectItem {
  id: string;
  pageId: string;
  type: string;
}

export interface EditorDocument {
  version: number; // Phase 2 = 2; Phase 1 had no version (treated as 1)
  id: string;
  title: string;
  sourceFiles: SourceFileMeta[];
  assets: Record<string, ImageAssetMeta>;
  defaultMargins: PageMargins;
  pages: Page[];
  sections: Section[];
  objects: ObjectItem[];
}

export interface SerializedEditorSession {
  version: number;
  doc: EditorDocument;
  savedAt: number;
}
