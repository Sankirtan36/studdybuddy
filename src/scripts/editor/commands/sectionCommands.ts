import type {
  EditorDocument,
  HFContent,
  HFVariant,
  HFZoneName,
  HeaderFooterConfig,
  ImageAssetMeta,
  NumberingConfig,
  PageMargins,
  Section,
} from '../model/types';
import {
  cloneHFContent,
  cloneHeaderFooterConfig,
  createEmptyHFContent,
  insertSectionBreakAtPage,
  removeSectionBreakById,
} from '../model/sections';
import { getEffectiveHFConfig, type HFKind } from '../model/headerFooter';
import type { Command } from './commandStack';

export class InsertSectionBreakCommand implements Command {
  readonly label = 'Insert section break';
  private readonly pageId: string;
  private readonly newSectionId?: string;
  private prevSections: Section[] | null = null;

  constructor(pageId: string, newSectionId?: string) {
    this.pageId = pageId;
    this.newSectionId = newSectionId;
  }

  do(doc: EditorDocument): EditorDocument {
    this.prevSections = doc.sections;
    return insertSectionBreakAtPage(doc, this.pageId, this.newSectionId);
  }

  undo(doc: EditorDocument): EditorDocument {
    if (!this.prevSections) return doc;
    return { ...doc, sections: this.prevSections };
  }
}

export class RemoveSectionBreakCommand implements Command {
  readonly label = 'Remove section break';
  private readonly sectionId: string;
  private prevSections: Section[] | null = null;

  constructor(sectionId: string) {
    this.sectionId = sectionId;
  }

  do(doc: EditorDocument): EditorDocument {
    this.prevSections = doc.sections;
    return removeSectionBreakById(doc, this.sectionId);
  }

  undo(doc: EditorDocument): EditorDocument {
    if (!this.prevSections) return doc;
    return { ...doc, sections: this.prevSections };
  }
}

export class SetHeaderFooterContentCommand implements Command {
  readonly label: string;
  readonly coalesceKey?: string;
  private readonly sectionId: string;
  private readonly kind: HFKind;
  private readonly variant: HFVariant;
  private readonly nextContent: HFContent;
  private prevConfig: HeaderFooterConfig | null = null;

  constructor(
    sectionId: string,
    kind: HFKind,
    variant: HFVariant,
    nextContent: HFContent,
    coalesceKey?: string
  ) {
    this.sectionId = sectionId;
    this.kind = kind;
    this.variant = variant;
    this.nextContent = cloneHFContent(nextContent);
    this.coalesceKey = coalesceKey;
    this.label = `Edit ${kind}`;
  }

  do(doc: EditorDocument): EditorDocument {
    const idx = doc.sections.findIndex((s) => s.id === this.sectionId);
    if (idx === -1) return doc;
    const targetSec = doc.sections[idx];
    if (!this.prevConfig) {
      this.prevConfig = cloneHeaderFooterConfig(targetSec[this.kind]);
    }

    const updatedCfg: HeaderFooterConfig = {
      ...targetSec[this.kind],
      content: {
        ...targetSec[this.kind].content,
        [this.variant]: cloneHFContent(this.nextContent),
      },
    };

    const nextSections = doc.sections.map((s, i) =>
      i === idx ? { ...s, [this.kind]: updatedCfg } : s
    );
    return { ...doc, sections: nextSections };
  }

  undo(doc: EditorDocument): EditorDocument {
    if (!this.prevConfig) return doc;
    const idx = doc.sections.findIndex((s) => s.id === this.sectionId);
    if (idx === -1) return doc;
    const prevCfg = this.prevConfig;
    const nextSections = doc.sections.map((s, i) =>
      i === idx ? { ...s, [this.kind]: cloneHeaderFooterConfig(prevCfg) } : s
    );
    return { ...doc, sections: nextSections };
  }

  mergeWith(next: Command): Command | null {
    if (!(next instanceof SetHeaderFooterContentCommand)) return null;
    if (
      next.sectionId !== this.sectionId ||
      next.kind !== this.kind ||
      next.variant !== this.variant
    ) {
      return null;
    }
    const merged = new SetHeaderFooterContentCommand(
      this.sectionId,
      this.kind,
      this.variant,
      next.nextContent,
      this.coalesceKey
    );
    merged.prevConfig = this.prevConfig;
    return merged;
  }
}

export interface HeaderFooterOptionsPatch {
  linkToPrevious?: boolean;
  differentFirstPage?: boolean;
  differentOddEven?: boolean;
  distanceFromEdge?: number;
}

export class SetHeaderFooterOptionsCommand implements Command {
  readonly label: string;
  private readonly sectionId: string;
  private readonly kind: HFKind;
  private readonly patch: HeaderFooterOptionsPatch;
  private prevConfig: HeaderFooterConfig | null = null;

  constructor(sectionId: string, kind: HFKind, patch: HeaderFooterOptionsPatch) {
    this.sectionId = sectionId;
    this.kind = kind;
    this.patch = { ...patch };
    this.label = `Update ${kind} options`;
  }

  do(doc: EditorDocument): EditorDocument {
    const idx = doc.sections.findIndex((s) => s.id === this.sectionId);
    if (idx === -1) return doc;
    const sec = doc.sections[idx];
    if (!this.prevConfig) {
      this.prevConfig = cloneHeaderFooterConfig(sec[this.kind]);
    }

    let nextCfg = cloneHeaderFooterConfig(sec[this.kind]);

    // Unlinking copies the currently inherited parent content into this section (Word behavior)
    if (this.patch.linkToPrevious === false && nextCfg.linkToPrevious && idx > 0) {
      const parent = getEffectiveHFConfig(doc.sections, idx - 1, this.kind);
      nextCfg = {
        ...cloneHeaderFooterConfig(parent.config),
        linkToPrevious: false,
      };
    } else if (this.patch.linkToPrevious !== undefined) {
      nextCfg.linkToPrevious = idx === 0 ? false : this.patch.linkToPrevious;
    }

    if (this.patch.differentFirstPage !== undefined) {
      nextCfg.differentFirstPage = this.patch.differentFirstPage;
      if (nextCfg.differentFirstPage && !nextCfg.content.first) {
        nextCfg.content.first = createEmptyHFContent();
      }
    }
    if (this.patch.differentOddEven !== undefined) {
      nextCfg.differentOddEven = this.patch.differentOddEven;
      if (nextCfg.differentOddEven) {
        if (!nextCfg.content.odd) nextCfg.content.odd = cloneHFContent(nextCfg.content.default);
        if (!nextCfg.content.even) nextCfg.content.even = createEmptyHFContent();
      }
    }
    if (this.patch.distanceFromEdge !== undefined) {
      nextCfg.distanceFromEdge = Math.max(8, Math.min(144, this.patch.distanceFromEdge));
    }

    const nextSections = doc.sections.map((s, i) =>
      i === idx ? { ...s, [this.kind]: nextCfg } : s
    );
    return { ...doc, sections: nextSections };
  }

  undo(doc: EditorDocument): EditorDocument {
    if (!this.prevConfig) return doc;
    const idx = doc.sections.findIndex((s) => s.id === this.sectionId);
    if (idx === -1) return doc;
    const prev = this.prevConfig;
    const nextSections = doc.sections.map((s, i) =>
      i === idx ? { ...s, [this.kind]: cloneHeaderFooterConfig(prev) } : s
    );
    return { ...doc, sections: nextSections };
  }
}

export class SetNumberingConfigCommand implements Command {
  readonly label = 'Update page numbering';
  private readonly sectionId: string;
  private readonly nextConfig: NumberingConfig;
  private prevConfig: NumberingConfig | null = null;

  constructor(sectionId: string, nextConfig: NumberingConfig) {
    this.sectionId = sectionId;
    this.nextConfig = { ...nextConfig };
  }

  do(doc: EditorDocument): EditorDocument {
    const idx = doc.sections.findIndex((s) => s.id === this.sectionId);
    if (idx === -1) return doc;
    if (!this.prevConfig) {
      this.prevConfig = { ...doc.sections[idx].numbering };
    }
    const nextSections = doc.sections.map((s, i) =>
      i === idx ? { ...s, numbering: { ...this.nextConfig } } : s
    );
    return { ...doc, sections: nextSections };
  }

  undo(doc: EditorDocument): EditorDocument {
    if (!this.prevConfig) return doc;
    const idx = doc.sections.findIndex((s) => s.id === this.sectionId);
    if (idx === -1) return doc;
    const prev = this.prevConfig;
    const nextSections = doc.sections.map((s, i) =>
      i === idx ? { ...s, numbering: { ...prev } } : s
    );
    return { ...doc, sections: nextSections };
  }
}

export class InsertHeaderFooterImageCommand implements Command {
  readonly label: string;
  private readonly sectionId: string;
  private readonly kind: HFKind;
  private readonly variant: HFVariant;
  private readonly zone: HFZoneName;
  private readonly asset: ImageAssetMeta;
  private readonly width: number;
  private readonly height: number;
  private prevConfig: HeaderFooterConfig | null = null;
  private prevAssets: Record<string, ImageAssetMeta> | null = null;

  constructor(
    sectionId: string,
    kind: HFKind,
    variant: HFVariant,
    zone: HFZoneName,
    asset: ImageAssetMeta,
    width: number,
    height: number
  ) {
    this.sectionId = sectionId;
    this.kind = kind;
    this.variant = variant;
    this.zone = zone;
    this.asset = { ...asset };
    this.width = width;
    this.height = height;
    this.label = `Insert ${kind} image`;
  }

  do(doc: EditorDocument): EditorDocument {
    const idx = doc.sections.findIndex((s) => s.id === this.sectionId);
    if (idx === -1) return doc;
    const sec = doc.sections[idx];
    if (!this.prevConfig) {
      this.prevConfig = cloneHeaderFooterConfig(sec[this.kind]);
    }
    if (!this.prevAssets) {
      this.prevAssets = { ...doc.assets };
    }

    const nextCfg = cloneHeaderFooterConfig(sec[this.kind]);
    const existingVariant = nextCfg.content[this.variant] ?? createEmptyHFContent();
    const updatedVariant: HFContent = {
      ...cloneHFContent(existingVariant),
      [this.zone]: [
        ...existingVariant[this.zone],
        {
          type: 'image' as const,
          assetId: this.asset.id,
          width: this.width,
          height: this.height,
        },
      ],
    };
    nextCfg.content[this.variant] = updatedVariant;

    const nextSections = doc.sections.map((s, i) =>
      i === idx ? { ...s, [this.kind]: nextCfg } : s
    );
    return {
      ...doc,
      assets: { ...doc.assets, [this.asset.id]: this.asset },
      sections: nextSections,
    };
  }

  undo(doc: EditorDocument): EditorDocument {
    if (!this.prevConfig || !this.prevAssets) return doc;
    const idx = doc.sections.findIndex((s) => s.id === this.sectionId);
    if (idx === -1) return doc;
    const prevCfg = this.prevConfig;
    const nextSections = doc.sections.map((s, i) =>
      i === idx ? { ...s, [this.kind]: cloneHeaderFooterConfig(prevCfg) } : s
    );
    return {
      ...doc,
      assets: this.prevAssets,
      sections: nextSections,
    };
  }
}

export class SetSectionMarginsCommand implements Command {
  readonly label = 'Update section margins';
  private readonly sectionId: string;
  private readonly nextMargins: PageMargins;
  private prevMargins: PageMargins | undefined;

  constructor(sectionId: string, nextMargins: PageMargins) {
    this.sectionId = sectionId;
    this.nextMargins = { ...nextMargins };
  }

  do(doc: EditorDocument): EditorDocument {
    const idx = doc.sections.findIndex((s) => s.id === this.sectionId);
    if (idx === -1) return doc;
    this.prevMargins = doc.sections[idx].margins ? { ...doc.sections[idx].margins } : undefined;
    const nextSections = doc.sections.map((s, i) =>
      i === idx ? { ...s, margins: { ...this.nextMargins } } : s
    );
    return { ...doc, sections: nextSections };
  }

  undo(doc: EditorDocument): EditorDocument {
    const idx = doc.sections.findIndex((s) => s.id === this.sectionId);
    if (idx === -1) return doc;
    const nextSections = doc.sections.map((s, i) => {
      if (i !== idx) return s;
      const copy = { ...s };
      if (this.prevMargins) {
        copy.margins = { ...this.prevMargins };
      } else {
        delete copy.margins;
      }
      return copy;
    });
    return { ...doc, sections: nextSections };
  }
}
