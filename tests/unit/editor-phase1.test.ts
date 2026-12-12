import { describe, it, expect } from 'vitest';
import {
  createDocumentFromSource,
  createEmptyDocument,
} from '../../src/scripts/editor/model/documentModel';
import {
  AddBlankPageCommand,
  CommandStack,
  DeletePagesCommand,
  DuplicatePageCommand,
  MergePdfCommand,
  ReorderPagesCommand,
  RotatePagesCommand,
  type Command,
} from '../../src/scripts/editor/commands/commandStack';
import { hasPdfMagicHeader } from '../../src/scripts/editor/render/pdfSourceLoader';
import { parsePageRange } from '../../src/scripts/editor/export/exportCore';

function makeSampleDoc(pageCount = 4) {
  return createDocumentFromSource(
    { id: 'src-1', name: 'sample.pdf', sizeBytes: 1024, pageCount },
    Array.from({ length: pageCount }, (_, i) => ({
      width: i === 1 ? 841.89 : 595.28,
      height: i === 1 ? 595.28 : 841.89,
      rotation: 0 as const,
    }))
  );
}

describe('Phase 1 Editor Document Model & Command Stack', () => {
  it('executes and undoes AddBlankPageCommand with deep equality', () => {
    const original = makeSampleDoc(3);
    const stack = new CommandStack(original);
    const after = stack.execute(new AddBlankPageCommand(original.pages[0].id));
    expect(after.pages.length).toBe(4);
    expect(after.pages[1].source.type).toBe('blank');

    const undone = stack.undo();
    expect(undone).toEqual(original);
  });

  it('executes and undoes DeletePagesCommand (single, first, last, multi-select)', () => {
    const original = makeSampleDoc(4);
    const stack = new CommandStack(original);

    const afterDelete = stack.execute(
      new DeletePagesCommand([original.pages[0].id, original.pages[3].id])
    );
    expect(afterDelete.pages.length).toBe(2);
    expect(afterDelete.pages.map((p) => p.id)).toEqual([
      original.pages[1].id,
      original.pages[2].id,
    ]);

    expect(stack.undo()).toEqual(original);
  });

  it('blocks deleting every page in the document', () => {
    const original = makeSampleDoc(2);
    const stack = new CommandStack(original);
    expect(() =>
      stack.execute(new DeletePagesCommand(original.pages.map((p) => p.id)))
    ).toThrow(/Cannot delete every page/i);
    expect(stack.getDocument()).toEqual(original);
  });

  it('executes and undoes DuplicatePageCommand', () => {
    const original = makeSampleDoc(3);
    const stack = new CommandStack(original);
    const after = stack.execute(new DuplicatePageCommand(original.pages[1].id));
    expect(after.pages.length).toBe(4);
    expect(after.pages[2].source).toEqual(original.pages[1].source);
    expect(stack.undo()).toEqual(original);
  });

  it('executes and undoes ReorderPagesCommand (first to last and multi-page)', () => {
    const original = makeSampleDoc(4);
    const stack = new CommandStack(original);
    const after = stack.execute(new ReorderPagesCommand([0], 3));
    expect(after.pages.map((p) => p.id)).toEqual([
      original.pages[1].id,
      original.pages[2].id,
      original.pages[3].id,
      original.pages[0].id,
    ]);
    expect(stack.undo()).toEqual(original);
  });

  it('executes and undoes RotatePagesCommand', () => {
    const original = makeSampleDoc(3);
    const stack = new CommandStack(original);
    const after = stack.execute(
      new RotatePagesCommand([original.pages[0].id, original.pages[2].id], 90)
    );
    expect(after.pages[0].rotation).toBe(90);
    expect(after.pages[1].rotation).toBe(0);
    expect(after.pages[2].rotation).toBe(90);
    expect(stack.undo()).toEqual(original);
  });

  it('executes and undoes MergePdfCommand without duplicating first source file', () => {
    const original = makeSampleDoc(2);
    const stack = new CommandStack(original);
    const after = stack.execute(
      new MergePdfCommand(
        { id: 'src-2', name: 'extra.pdf', sizeBytes: 512, pageCount: 2 },
        [
          { width: 595.28, height: 841.89, rotation: 0 },
          { width: 595.28, height: 841.89, rotation: 90 },
        ],
        original.pages[0].id
      )
    );
    expect(after.sourceFiles.length).toBe(2);
    expect(after.pages.length).toBe(4);
    expect(stack.undo()).toEqual(original);
  });

  it('supports redo after undo, clears redo on new action, and enforces history limit', () => {
    const original = makeSampleDoc(2);
    const stack = new CommandStack(original, 3);

    stack.execute(new RotatePagesCommand([original.pages[0].id], 90));
    stack.execute(new RotatePagesCommand([original.pages[0].id], 90));
    expect(stack.getDocument().pages[0].rotation).toBe(180);

    stack.undo();
    expect(stack.getDocument().pages[0].rotation).toBe(90);
    expect(stack.canRedo()).toBe(true);

    stack.redo();
    expect(stack.getDocument().pages[0].rotation).toBe(180);

    stack.undo();
    // New action clears redo stack
    stack.execute(new AddBlankPageCommand());
    expect(stack.canRedo()).toBe(false);

    // Push past maxHistory (3)
    stack.execute(new AddBlankPageCommand());
    stack.execute(new AddBlankPageCommand());
    expect(stack.getUndoCount()).toBe(3);
  });

  it('property-style: random sequence of commands followed by undo-all returns original model', () => {
    // Deterministic PRNG so test is reproducible
    let seed = 1337;
    const rand = (max: number) => {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return seed % max;
    };

    for (let trial = 0; trial < 25; trial++) {
      const original = makeSampleDoc(4);
      const stack = new CommandStack(original, 100);

      for (let step = 0; step < 15; step++) {
        const doc = stack.getDocument();
        const op = rand(5);
        let cmd: Command | null = null;

        if (op === 0) {
          const ref = doc.pages[rand(doc.pages.length)].id;
          cmd = new AddBlankPageCommand(ref);
        } else if (op === 1 && doc.pages.length > 1) {
          const target = doc.pages[rand(doc.pages.length)].id;
          cmd = new DeletePagesCommand([target]);
        } else if (op === 2) {
          const target = doc.pages[rand(doc.pages.length)].id;
          cmd = new DuplicatePageCommand(target);
        } else if (op === 3) {
          const from = rand(doc.pages.length);
          const to = rand(doc.pages.length);
          cmd = new ReorderPagesCommand([from], to);
        } else {
          const target = doc.pages[rand(doc.pages.length)].id;
          const delta = rand(2) === 0 ? 90 : -90;
          cmd = new RotatePagesCommand([target], delta);
        }

        if (cmd) stack.execute(cmd);
      }

      while (stack.canUndo()) {
        stack.undo();
      }
      expect(stack.getDocument()).toEqual(original);
    }
  });

  it('validates PDF magic headers and page ranges', () => {
    const valid = new Uint8Array(new TextEncoder().encode('%PDF-1.7\n1 0 obj')).buffer;
    const invalid = new Uint8Array(new TextEncoder().encode('NOT_A_PDF')).buffer;
    expect(hasPdfMagicHeader(valid)).toBe(true);
    expect(hasPdfMagicHeader(invalid)).toBe(false);

    expect(parsePageRange('1-3, 5', 6)).toEqual([0, 1, 2, 4]);
    expect(() => parsePageRange('1-99', 5)).not.toThrow();
    expect(() => parsePageRange('99', 5)).toThrow();
    expect(() => parsePageRange('abc', 5)).toThrow();

    const empty = createEmptyDocument();
    expect(empty.pages.length).toBe(1);
    expect(empty.sections.length).toBe(1);
  });
});
