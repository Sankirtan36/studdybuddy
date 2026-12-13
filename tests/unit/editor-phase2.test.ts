import { describe, expect, it } from 'vitest';
import {
  CURRENT_DOC_VERSION,
  createDocumentFromSource,
  createEmptyDocument,
  migrateDocument,
} from '../../src/scripts/editor/model/documentModel';
import {
  DEFAULT_TEXT_STYLE,
  createEmptyHFContent,
  getPageSectionMap,
} from '../../src/scripts/editor/model/sections';
import { formatPageNumber, resolveNumbering } from '../../src/scripts/editor/model/numbering';
import {
  buildEffectiveZoneContent,
  resolveHeaderFooter,
} from '../../src/scripts/editor/model/headerFooter';
import {
  AddBlankPageCommand,
  CommandStack,
  DeletePagesCommand,
  DuplicatePageCommand,
  ReorderPagesCommand,
  RotatePagesCommand,
} from '../../src/scripts/editor/commands/commandStack';
import {
  InsertHeaderFooterImageCommand,
  InsertSectionBreakCommand,
  RemoveSectionBreakCommand,
  SetHeaderFooterContentCommand,
  SetHeaderFooterOptionsCommand,
  SetNumberingConfigCommand,
  SetSectionMarginsCommand,
} from '../../src/scripts/editor/commands/sectionCommands';
import type { EditorDocument, HFContent } from '../../src/scripts/editor/model/types';

function makeDocWithPages(count: number): EditorDocument {
  const dims = Array.from({ length: count }, () => ({
    width: 595.28,
    height: 841.89,
    rotation: 0 as const,
  }));
  return createDocumentFromSource(
    { id: 'src-1', name: 'lab-manual.pdf', sizeBytes: 1024, pageCount: count },
    dims
  );
}

function makeTextContent(leftText: string, centerText = '', rightText = ''): HFContent {
  return {
    left: leftText ? [{ type: 'text', runs: [{ ...DEFAULT_TEXT_STYLE, text: leftText }] }] : [],
    center: centerText
      ? [{ type: 'text', runs: [{ ...DEFAULT_TEXT_STYLE, text: centerText }] }]
      : [],
    right: rightText ? [{ type: 'text', runs: [{ ...DEFAULT_TEXT_STYLE, text: rightText }] }] : [],
  };
}

describe('Phase 2 Numbering Engine', () => {
  it('formats decimal, roman (4, 9, 14, 40, 90, 400, 1994, 3999), alpha (a..z, aa), and safe <= 0 fallbacks', () => {
    expect(formatPageNumber(1, 'decimal')).toBe('1');
    expect(formatPageNumber(4, 'lowerRoman')).toBe('iv');
    expect(formatPageNumber(9, 'lowerRoman')).toBe('ix');
    expect(formatPageNumber(14, 'upperRoman')).toBe('XIV');
    expect(formatPageNumber(40, 'upperRoman')).toBe('XL');
    expect(formatPageNumber(90, 'upperRoman')).toBe('XC');
    expect(formatPageNumber(400, 'upperRoman')).toBe('CD');
    expect(formatPageNumber(1994, 'upperRoman')).toBe('MCMXCIV');
    expect(formatPageNumber(3999, 'upperRoman')).toBe('MMMCMXCIX');
    expect(formatPageNumber(4000, 'upperRoman')).toBe('4000');

    expect(formatPageNumber(1, 'lowerAlpha')).toBe('a');
    expect(formatPageNumber(26, 'lowerAlpha')).toBe('z');
    expect(formatPageNumber(27, 'lowerAlpha')).toBe('aa');
    expect(formatPageNumber(28, 'upperAlpha')).toBe('AB');

    // <= 0 never crashes and falls back to decimal
    expect(formatPageNumber(0, 'lowerRoman')).toBe('0');
    expect(formatPageNumber(-3, 'upperAlpha')).toBe('-3');
  });

  it('computes the exact lab-manual scenario and updates after delete and reorder', () => {
    // 9 pages: 3 Front (Cover, Cert, Ack), 3 Index, 3 Experiments
    const stack = new CommandStack(makeDocWithPages(9));
    const pages = stack.getDocument().pages;

    // Insert section breaks at page 4 (index 3) and page 7 (index 6)
    stack.execute(new InsertSectionBreakCommand(pages[3].id, 'sec-index'));
    stack.execute(new InsertSectionBreakCommand(pages[6].id, 'sec-exp'));

    // Section 1: numbering off
    stack.execute(
      new SetNumberingConfigCommand('sec-default', {
        ...stack.getDocument().sections[0].numbering,
        enabled: false,
      })
    );
    // Section 2 (Index): lowerRoman startAt 1
    stack.execute(
      new SetNumberingConfigCommand('sec-index', {
        enabled: true,
        position: 'footer',
        align: 'center',
        format: 'lowerRoman',
        startAt: 1,
        continueFromPrevious: false,
        hideOnFirstPage: false,
        textTemplate: '{page}',
      })
    );
    // Section 3 (Experiments): decimal startAt 1
    stack.execute(
      new SetNumberingConfigCommand('sec-exp', {
        enabled: true,
        position: 'footer',
        align: 'right',
        format: 'decimal',
        startAt: 1,
        continueFromPrevious: false,
        hideOnFirstPage: false,
        textTemplate: '{page}',
      })
    );

    const nums = resolveNumbering(stack.getDocument());
    const result = stack.getDocument().pages.map((p) => nums.get(p.id)?.displayNumber ?? null);
    expect(result).toEqual([null, null, null, 'i', 'ii', 'iii', '1', '2', '3']);

    // Delete 1 Index page (pages[4]) -> i, ii only, Experiments still 1, 2, 3
    stack.execute(new DeletePagesCommand([pages[4].id]));
    const afterDelete = resolveNumbering(stack.getDocument());
    expect(
      stack.getDocument().pages.map((p) => afterDelete.get(p.id)?.displayNumber ?? null)
    ).toEqual([null, null, null, 'i', 'ii', '1', '2', '3']);

    // Reorder an Experiment page (move last page to index 6) -> numbers recompute in new order
    stack.execute(new ReorderPagesCommand([7], 6));
    const afterReorder = resolveNumbering(stack.getDocument());
    expect(
      stack.getDocument().pages.map((p) => afterReorder.get(p.id)?.displayNumber ?? null)
    ).toEqual([null, null, null, 'i', 'ii', '1', '2', '3']);
  });

  it('supports hideOnFirstPage, continueFromPrevious, and non-consuming disabled sections', () => {
    const stack = new CommandStack(makeDocWithPages(6));
    const p = stack.getDocument().pages;

    stack.execute(new InsertSectionBreakCommand(p[2].id, 'sec-2'));
    stack.execute(new InsertSectionBreakCommand(p[4].id, 'sec-3'));

    // Sec 1 (2 pages): 1, 2 with hideOnFirstPage -> null, '2'
    stack.execute(
      new SetNumberingConfigCommand('sec-default', {
        enabled: true,
        position: 'footer',
        align: 'center',
        format: 'decimal',
        startAt: 1,
        continueFromPrevious: false,
        hideOnFirstPage: true,
        textTemplate: '{page}',
      })
    );
    // Sec 2 (2 pages): disabled -> consumes NO numbers
    stack.execute(
      new SetNumberingConfigCommand('sec-2', {
        enabled: false,
        position: 'footer',
        align: 'center',
        format: 'decimal',
        startAt: 1,
        continueFromPrevious: false,
        hideOnFirstPage: false,
        textTemplate: '{page}',
      })
    );
    // Sec 3 (2 pages): continueFromPrevious -> continues from 2 -> 3, 4
    stack.execute(
      new SetNumberingConfigCommand('sec-3', {
        enabled: true,
        position: 'footer',
        align: 'center',
        format: 'decimal',
        startAt: 1,
        continueFromPrevious: true,
        hideOnFirstPage: false,
        textTemplate: '{page}',
      })
    );

    const nums = resolveNumbering(stack.getDocument());
    expect(stack.getDocument().pages.map((pg) => nums.get(pg.id)?.displayNumber ?? null)).toEqual([
      null,
      '2',
      null,
      null,
      '3',
      '4',
    ]);
  });
});

describe('Phase 2 Header/Footer Resolver & Section Integrity', () => {
  it('resolves 3-level linkToPrevious chains, unlinking, differentFirstPage (empty = null), and section-based odd/even', () => {
    const stack = new CommandStack(makeDocWithPages(6));
    const p = stack.getDocument().pages;

    stack.execute(new InsertSectionBreakCommand(p[2].id, 'sec-2'));
    stack.execute(new InsertSectionBreakCommand(p[4].id, 'sec-3'));

    // Set header on Sec 1; Sec 2 and Sec 3 both have linkToPrevious=true
    stack.execute(
      new SetHeaderFooterContentCommand(
        'sec-default',
        'header',
        'default',
        makeTextContent('OS Lab Manual')
      )
    );
    expect(resolveHeaderFooter(stack.getDocument(), p[5].id, 'header')?.left[0]).toMatchObject({
      type: 'text',
    });

    // Unlink Sec 2 -> copies Sec 1 content, then modifying Sec 2 does not affect Sec 1
    stack.execute(
      new SetHeaderFooterOptionsCommand('sec-2', 'header', { linkToPrevious: false })
    );
    stack.execute(
      new SetHeaderFooterContentCommand(
        'sec-2',
        'header',
        'default',
        makeTextContent('Section 2 Custom')
      )
    );
    const sec1Text = resolveHeaderFooter(stack.getDocument(), p[0].id, 'header')?.left[0];
    const sec3Text = resolveHeaderFooter(stack.getDocument(), p[4].id, 'header')?.left[0];
    expect(sec1Text?.type === 'text' && sec1Text.runs[0].text).toBe('OS Lab Manual');
    expect(sec3Text?.type === 'text' && sec3Text.runs[0].text).toBe('Section 2 Custom');

    // differentFirstPage with empty first-page variant returns null (no fallback to default)
    stack.execute(
      new SetHeaderFooterOptionsCommand('sec-default', 'header', { differentFirstPage: true })
    );
    expect(resolveHeaderFooter(stack.getDocument(), p[0].id, 'header')).toBeNull();
    expect(resolveHeaderFooter(stack.getDocument(), p[1].id, 'header')).not.toBeNull();

    // section-based differentOddEven on Sec 2 (p[2] = odd 1, p[3] = even 2)
    stack.execute(
      new SetHeaderFooterOptionsCommand('sec-2', 'header', { differentOddEven: true })
    );
    stack.execute(
      new SetHeaderFooterContentCommand('sec-2', 'header', 'odd', makeTextContent('Odd Header'))
    );
    stack.execute(
      new SetHeaderFooterContentCommand('sec-2', 'header', 'even', makeTextContent('Even Header'))
    );
    const oddH = resolveHeaderFooter(stack.getDocument(), p[2].id, 'header')?.left[0];
    const evenH = resolveHeaderFooter(stack.getDocument(), p[3].id, 'header')?.left[0];
    expect(oddH?.type === 'text' && oddH.runs[0].text).toBe('Odd Header');
    expect(evenH?.type === 'text' && evenH.runs[0].text).toBe('Even Header');
  });

  it('merges section when its start page is deleted and keeps copy without marker on duplicate', () => {
    const stack = new CommandStack(makeDocWithPages(4));
    const p = stack.getDocument().pages;
    stack.execute(new InsertSectionBreakCommand(p[2].id, 'sec-2'));
    expect(stack.getDocument().sections.length).toBe(2);

    // Duplicate p[2] (startPageId of sec-2): copy must NOT carry a section marker
    stack.execute(new DuplicatePageCommand(p[2].id));
    expect(stack.getDocument().sections.length).toBe(2);
    expect(stack.getDocument().sections[1].startPageId).toBe(p[2].id);

    // Delete p[2] -> sec-2 merges into sec-default
    stack.execute(new DeletePagesCommand([p[2].id]));
    expect(stack.getDocument().sections.length).toBe(1);
    expect(getPageSectionMap(stack.getDocument()).get(p[3].id)?.sectionIndex).toBe(0);

    // Undo restores sec-2 exactly
    stack.undo();
    expect(stack.getDocument().sections.length).toBe(2);
    expect(stack.getDocument().sections[1].startPageId).toBe(p[2].id);
  });

  it('stacks page number and header text when targeting the same zone without overlapping', () => {
    const stack = new CommandStack(makeDocWithPages(2));
    const p = stack.getDocument().pages;
    stack.execute(
      new SetHeaderFooterContentCommand(
        'sec-default',
        'footer',
        'default',
        makeTextContent('', 'Dept')
      )
    );
    stack.execute(
      new SetNumberingConfigCommand('sec-default', {
        enabled: true,
        position: 'footer',
        align: 'center',
        format: 'decimal',
        startAt: 1,
        continueFromPrevious: false,
        hideOnFirstPage: false,
        textTemplate: '{page}',
      })
    );

    const eff = buildEffectiveZoneContent(stack.getDocument(), p[0].id, 'footer');
    expect(eff.hasZoneCollision).toBe(true);
    expect(eff.zones.center.lines.length).toBe(2);
  });

  it('coalesces header/footer typing into one undo step and restores exact model on random undo-all', () => {
    const initial = makeDocWithPages(5);
    const stack = new CommandStack(initial);
    const p = initial.pages;

    // Coalesced typing session
    stack.execute(
      new SetHeaderFooterContentCommand(
        'sec-default',
        'header',
        'default',
        makeTextContent('C'),
        'session-1'
      )
    );
    stack.execute(
      new SetHeaderFooterContentCommand(
        'sec-default',
        'header',
        'default',
        makeTextContent('CS'),
        'session-1'
      )
    );
    stack.execute(
      new SetHeaderFooterContentCommand(
        'sec-default',
        'header',
        'default',
        makeTextContent('CSE'),
        'session-1'
      )
    );
    expect(stack.getUndoCount()).toBe(1);
    stack.sealCoalesce();

    // Random sequence of Phase 1 + Phase 2 commands
    stack.execute(new InsertSectionBreakCommand(p[2].id, 'sec-rand'));
    stack.execute(new AddBlankPageCommand(p[1].id));
    stack.execute(new RotatePagesCommand([p[0].id], 90));
    stack.execute(new SetSectionMarginsCommand('sec-rand', { top: 36, bottom: 36, left: 36, right: 36 }));
    stack.execute(
      new InsertHeaderFooterImageCommand(
        'sec-default',
        'header',
        'default',
        'right',
        { id: 'img-1', name: 'logo.png', mimeType: 'image/png', width: 100, height: 50, sizeBytes: 500 },
        40,
        20
      )
    );
    stack.execute(new RemoveSectionBreakCommand('sec-rand'));

    while (stack.canUndo()) {
      stack.undo();
    }
    expect(stack.getDocument()).toEqual(initial);
  });

  it('migrates Phase 1 autosave documents without sections/version to Phase 2 v2 schema', () => {
    const p1 = createEmptyDocument('Old Session.pdf');
    const legacyRaw = {
      id: p1.id,
      title: p1.title,
      sourceFiles: [],
      pages: p1.pages,
      sections: [{ id: 'sec-default', startPageId: p1.pages[0].id }],
      objects: [],
    };
    const migrated = migrateDocument(legacyRaw as unknown as EditorDocument);
    expect(migrated.version).toBe(CURRENT_DOC_VERSION);
    expect(migrated.sections.length).toBe(1);
    expect(migrated.sections[0].header.distanceFromEdge).toBe(24);
    expect(migrated.sections[0].numbering.enabled).toBe(false);
    expect(migrated.assets).toEqual({});
  });
});
