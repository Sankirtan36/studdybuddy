import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  createDocumentFromSource,
  createEmptyDocument,
  DEFAULT_DOCUMENT_TEXT_STYLE,
  migrateDocument,
} from '../../src/scripts/editor/model/documentModel';
import {
  applyStyleToRange,
  changeCaseInRange,
  changeParagraphIndent,
  clearFormattingInRange,
  computeListMarkers,
  createParagraph,
  detectSelectionFormatState,
  getPlainText,
} from '../../src/scripts/editor/richText/richTextModel';
import { layoutParagraphs } from '../../src/scripts/editor/richText/layoutEngine';
import {
  WORD_FONT_MAPPINGS,
  detectScriptFallbackFont,
  getSelfHostedFontFiles,
  resolveFontFamilyName,
} from '../../src/scripts/editor/fonts/wordFontMap';
import { filterFonts, GOOGLE_FONTS_MANIFEST } from '../../src/scripts/editor/fonts/fontManager';
import {
  computeCropRectUpdate,
  computeSnapGuides,
  resizeWithAspectLock,
  resolveCrossPageDrop,
} from '../../src/scripts/editor/model/geometry';
import {
  CommandStack,
  DeletePagesCommand,
  DuplicatePageCommand,
} from '../../src/scripts/editor/commands/commandStack';
import {
  ArrangeObjectsCommand,
  CreateTextBoxCommand,
  DeleteObjectsCommand,
  EditTextCommand,
  InsertImageCommand,
  InsertShapeCommand,
  InsertTableCommand,
  MoveObjectsCommand,
  ResizeObjectsCommand,
} from '../../src/scripts/editor/commands/objectCommands';
import type { EditorDocument, PageMargins } from '../../src/scripts/editor/model/types';

function makeDoc(pageCount = 2): EditorDocument {
  return createDocumentFromSource(
    { id: 'src-1', name: 'doc.pdf', sizeBytes: 500, pageCount },
    Array.from({ length: pageCount }, () => ({
      width: 595.28,
      height: 841.89,
      rotation: 0 as const,
    }))
  );
}

describe('Phase 3 Rich Text Model', () => {
  it('applies bold/italic/size/color to ranges, splits/merges runs, clears formatting, changes case, and handles sub/sup', () => {
    const base = { ...DEFAULT_DOCUMENT_TEXT_STYLE };
    let paras = [createParagraph('Hello World', base)];

    paras = applyStyleToRange(paras, 6, 11, { bold: true, color: '#4F46E5', fontSize: 16 });
    expect(paras[0].runs).toHaveLength(2);
    expect(paras[0].runs[0].text).toBe('Hello ');
    expect(paras[0].runs[1]).toMatchObject({
      text: 'World',
      bold: true,
      color: '#4F46E5',
      fontSize: 16,
    });

    // Subscript and superscript are mutually exclusive
    paras = applyStyleToRange(paras, 0, 5, { subscript: true });
    expect(paras[0].runs[0].subscript).toBe(true);
    paras = applyStyleToRange(paras, 0, 5, { superscript: true });
    expect(paras[0].runs[0].superscript).toBe(true);
    expect(paras[0].runs[0].subscript).toBe(false);

    // Mixed-format detection across the whole range
    const state = detectSelectionFormatState(paras, 0, 11, base);
    expect(state.mixed.bold).toBe(true);
    expect(state.mixed.color).toBe(true);
    expect(state.mixed.fontSize).toBe(true);

    // Change case
    const upper = changeCaseInRange(paras, 0, 5, 'upper');
    expect(getPlainText(upper)).toBe('HELLO World');

    // Clear formatting merges adjacent identical runs back into 1 run
    const cleared = clearFormattingInRange(upper, 0, 11, base);
    expect(cleared[0].runs).toHaveLength(1);
    expect(cleared[0].runs[0].bold).toBe(false);
  });

  it('computes list numbering (1. a. i.), nested levels, restart after break, and indent changes', () => {
    const s = { ...DEFAULT_DOCUMENT_TEXT_STYLE };
    const paras = [
      createParagraph('Item 1', s, { list: { type: 'number', style: 'decimal', level: 0 } }),
      createParagraph('Sub A', s, { list: { type: 'number', style: 'lowerAlpha', level: 1 } }),
      createParagraph('Sub B', s, { list: { type: 'number', style: 'lowerAlpha', level: 1 } }),
      createParagraph('Item 2', s, { list: { type: 'number', style: 'decimal', level: 0 } }),
      createParagraph('Break paragraph', s),
      createParagraph('Restarted', s, { list: { type: 'number', style: 'lowerRoman', level: 0 } }),
    ];

    const markers = computeListMarkers(paras);
    expect(markers.get(paras[0].id)).toBe('1.');
    expect(markers.get(paras[1].id)).toBe('a.');
    expect(markers.get(paras[2].id)).toBe('b.');
    expect(markers.get(paras[3].id)).toBe('2.');
    expect(markers.get(paras[4].id)).toBeUndefined();
    expect(markers.get(paras[5].id)).toBe('i.');

    const indented = changeParagraphIndent(paras, 18, new Set([paras[0].id]));
    expect(indented[0].list?.level).toBe(1);
  });
});

describe('Phase 3 Line Breaking Engine', () => {
  it('breaks lines deterministically across 10+ fonts, long words, multiple spaces, and right-margin clamping', () => {
    const fonts = [
      'Carlito',
      'Liberation Serif',
      'Tinos',
      'Arimo',
      'Caladea',
      'Cousine',
      'Gelasio',
      'Inconsolata',
      'Comic Neue',
      'Noto Sans Devanagari',
      'Noto Sans Gujarati',
    ];

    for (const fam of fonts) {
      const style = { ...DEFAULT_DOCUMENT_TEXT_STYLE, fontFamily: fam, fontSize: 12 };
      const paras = [
        createParagraph(
          'Supercalifragilisticexpialidocious   with   multiple   spaces   and normal wrapping words.',
          style,
          { align: 'justify', rightIndent: 10 }
        ),
      ];
      const res1 = layoutParagraphs(paras, 180);
      const res2 = layoutParagraphs(paras, 180);
      expect(res1.lines).toEqual(res2.lines);
      expect(res1.lines.length).toBeGreaterThan(2);
      for (const line of res1.lines) {
        const w = line.runs.reduce((acc, r) => acc + r.width, 0);
        expect(w).toBeLessThanOrEqual(170.5);
      }
    }
  });
});

describe('Phase 3 Font Manifest & Word Equivalents', () => {
  it('maps every Word font to an existing open equivalent and verifies bundled files', () => {
    expect(GOOGLE_FONTS_MANIFEST.length).toBeGreaterThan(1500);
    for (const mapping of WORD_FONT_MAPPINGS) {
      const resolved = resolveFontFamilyName(mapping.wordName);
      expect(resolved.actualFamily).toBe(mapping.openEquivalent);
      if (mapping.regularFile) {
        const filePath = path.resolve(process.cwd(), 'public/fonts/editor', mapping.regularFile);
        expect(fs.existsSync(filePath)).toBe(true);
      }
    }
    expect(getSelfHostedFontFiles('Calibri')?.regular).toBe('Carlito-Regular.ttf');
    expect(detectScriptFallbackFont('क')).toBe('Noto Sans Devanagari');
    expect(detectScriptFallbackFont('ક')).toBe('Noto Sans Gujarati');
    expect(detectScriptFallbackFont('Ω')).toBe('Noto Sans Symbols 2');
    expect(filterFonts('Roboto', 'all', 'latin').length).toBeGreaterThan(0);
  });
});

describe('Phase 3 Geometry, Snapping, and Commands', () => {
  it('locks aspect ratio on resize, computes crop rect, snaps to margins/center, and resolves cross-page drop', () => {
    const resized = resizeWithAspectLock({ x: 50, y: 50, width: 200, height: 100 }, 'se', 100, 10, true);
    expect(resized.width).toBe(300);
    expect(resized.height).toBe(150);

    const cropped = computeCropRectUpdate({ x: 0, y: 0, width: 1, height: 1 }, 'nw', 0.2, 0.25);
    expect(cropped.x).toBeCloseTo(0.2);
    expect(cropped.y).toBeCloseTo(0.25);
    expect(cropped.width).toBeCloseTo(0.8);
    expect(cropped.height).toBeCloseTo(0.75);

    const doc = makeDoc(2);
    const margins: PageMargins = { top: 54, bottom: 54, left: 54, right: 54 };
    const snap = computeSnapGuides(
      { x: 56, y: 52, width: 100, height: 40 },
      doc.pages[0],
      margins,
      []
    );
    expect(snap.x).toBe(54);
    expect(snap.y).toBe(54);
    expect(snap.guides.length).toBe(2);

    const drop = resolveCrossPageDrop(150, 950, [
      { pageId: doc.pages[0].id, left: 50, top: 20, width: 595, height: 842, scale: 1 },
      { pageId: doc.pages[1].id, left: 50, top: 890, width: 595, height: 842, scale: 1 },
    ]);
    expect(drop?.pageId).toBe(doc.pages[1].id);
  });

  it('coalesces EditTextCommand, preserves objects on page duplicate/delete, and passes property-style undo-all', () => {
    const initial = makeDoc(2);
    const stack = new CommandStack(initial);
    const p0 = initial.pages[0].id;
    const p1 = initial.pages[1].id;

    stack.execute(
      new CreateTextBoxCommand({
        id: 'tb-1',
        type: 'textbox',
        pageId: p0,
        x: 60,
        y: 100,
        width: 240,
        height: 24,
        rotation: 0,
        autoHeight: true,
        paragraphs: [createParagraph('', DEFAULT_DOCUMENT_TEXT_STYLE)],
      })
    );

    // Coalesced typing
    stack.execute(
      new EditTextCommand('tb-1', [createParagraph('H', DEFAULT_DOCUMENT_TEXT_STYLE)], undefined, 24, 's1')
    );
    stack.execute(
      new EditTextCommand('tb-1', [createParagraph('Hi', DEFAULT_DOCUMENT_TEXT_STYLE)], undefined, 24, 's1')
    );
    expect(stack.getUndoCount()).toBe(2);
    stack.sealCoalesce();

    // Duplicate page duplicates objects; deleting page removes its objects
    stack.execute(new DuplicatePageCommand(p0));
    expect(stack.getDocument().objects.length).toBe(2);
    stack.execute(new DeletePagesCommand([p1]));

    // Shape, image, table, move, resize, arrange, delete
    stack.execute(
      new InsertShapeCommand({
        id: 'shp-1',
        type: 'shape',
        pageId: p0,
        x: 100,
        y: 200,
        width: 80,
        height: 60,
        rotation: 0,
        shapeKind: 'rectangle',
        fillColor: '#EEF2FF',
        strokeColor: '#4F46E5',
        strokeWidth: 1.5,
        dashStyle: 'solid',
      })
    );
    stack.execute(
      new InsertImageCommand(
        { id: 'img-obj-1', type: 'image', assetId: 'asset-1', pageId: p0, x: 120, y: 260, width: 100, height: 80, rotation: 0, aspectLocked: true },
        { id: 'asset-1', name: 'pic.png', mimeType: 'image/png', width: 200, height: 160, sizeBytes: 1000 }
      )
    );
    stack.execute(
      new InsertTableCommand({
        id: 'tbl-1',
        type: 'table',
        pageId: p0,
        x: 60,
        y: 360,
        width: 160,
        height: 52,
        rotation: 0,
        colWidths: [80, 80],
        rowHeights: [26, 26],
        rows: [
          { id: 'r1', cells: [{ id: 'c1', paragraphs: [] }, { id: 'c2', paragraphs: [] }] },
          { id: 'r2', cells: [{ id: 'c3', paragraphs: [] }, { id: 'c4', paragraphs: [] }] },
        ],
      })
    );
    stack.execute(new MoveObjectsCommand([{ id: 'tb-1', pageId: p0, x: 80, y: 120 }]));
    stack.execute(new ResizeObjectsCommand([{ id: 'shp-1', x: 100, y: 200, width: 120, height: 90 }]));
    stack.execute(new ArrangeObjectsCommand(['tb-1', 'shp-1'], 'alignLeft'));
    stack.execute(new DeleteObjectsCommand(['tbl-1']));

    while (stack.canUndo()) {
      stack.undo();
    }
    expect(stack.getDocument()).toEqual(initial);
  });

  it('migrates Phase 1/2 autosave documents to Phase 3 v3 schema', () => {
    const legacy = {
      ...createEmptyDocument('Old'),
      version: 2,
    } as unknown as EditorDocument;
    delete (legacy as unknown as Record<string, unknown>).defaultTextStyle;
    delete (legacy as unknown as Record<string, unknown>).uploadedFonts;

    const migrated = migrateDocument(legacy);
    expect(migrated.version).toBe(3);
    expect(migrated.defaultTextStyle.fontFamily).toBe('Times New Roman');
    expect(migrated.defaultTextStyle.fontSize).toBe(12);
    expect(migrated.uploadedFonts).toEqual({});
  });
});
