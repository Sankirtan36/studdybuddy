export interface WordFontMapping {
  wordName: string;
  openEquivalent: string;
  category: 'sans_serif' | 'serif' | 'monospace' | 'handwriting';
  license: string;
  regularFile?: string;
  boldFile?: string;
  italicFile?: string;
  cssFallback: string;
}

export const WORD_FONT_MAPPINGS: WordFontMapping[] = [
  {
    wordName: 'Times New Roman',
    openEquivalent: 'Tinos',
    category: 'serif',
    license: 'Apache 2.0',
    regularFile: 'Tinos-Regular.ttf',
    boldFile: 'Tinos-Bold.ttf',
    italicFile: 'Tinos-Italic.ttf',
    cssFallback: '"Tinos", "Times New Roman", Times, serif',
  },
  {
    wordName: 'Calibri',
    openEquivalent: 'Carlito',
    category: 'sans_serif',
    license: 'SIL OFL 1.1',
    regularFile: 'Carlito-Regular.ttf',
    boldFile: 'Carlito-Bold.ttf',
    italicFile: 'Carlito-Italic.ttf',
    cssFallback: '"Carlito", Arial, sans-serif',
  },
  {
    wordName: 'Arial',
    openEquivalent: 'Arimo',
    category: 'sans_serif',
    license: 'Apache 2.0',
    regularFile: 'Arimo-Regular.ttf',
    boldFile: 'Arimo-Bold.ttf',
    cssFallback: '"Arimo", Arial, Helvetica, sans-serif',
  },
  {
    wordName: 'Cambria',
    openEquivalent: 'Caladea',
    category: 'serif',
    license: 'SIL OFL 1.1',
    regularFile: 'Caladea-Regular.ttf',
    boldFile: 'Caladea-Bold.ttf',
    cssFallback: '"Caladea", Georgia, serif',
  },
  {
    wordName: 'Courier New',
    openEquivalent: 'Cousine',
    category: 'monospace',
    license: 'Apache 2.0',
    regularFile: 'Cousine-Regular.ttf',
    boldFile: 'Cousine-Bold.ttf',
    cssFallback: '"Cousine", "Courier New", monospace',
  },
  {
    wordName: 'Georgia',
    openEquivalent: 'Gelasio',
    category: 'serif',
    license: 'SIL OFL 1.1',
    regularFile: 'Gelasio-Regular.ttf',
    cssFallback: '"Gelasio", Georgia, serif',
  },
  {
    wordName: 'Consolas',
    openEquivalent: 'Inconsolata',
    category: 'monospace',
    license: 'SIL OFL 1.1',
    regularFile: 'Inconsolata-Regular.ttf',
    cssFallback: '"Inconsolata", monospace',
  },
  {
    wordName: 'Comic Sans MS',
    openEquivalent: 'Comic Neue',
    category: 'handwriting',
    license: 'SIL OFL 1.1',
    regularFile: 'ComicNeue-Regular.ttf',
    cssFallback: '"Comic Neue", cursive, sans-serif',
  },
  {
    wordName: 'Verdana',
    openEquivalent: 'Arimo',
    category: 'sans_serif',
    license: 'Apache 2.0',
    regularFile: 'Arimo-Regular.ttf',
    boldFile: 'Arimo-Bold.ttf',
    cssFallback: '"Arimo", Verdana, sans-serif',
  },
  {
    wordName: 'Tahoma',
    openEquivalent: 'Carlito',
    category: 'sans_serif',
    license: 'SIL OFL 1.1',
    regularFile: 'Carlito-Regular.ttf',
    boldFile: 'Carlito-Bold.ttf',
    cssFallback: '"Carlito", Tahoma, sans-serif',
  },
  {
    wordName: 'Garamond',
    openEquivalent: 'EB Garamond',
    category: 'serif',
    license: 'SIL OFL 1.1',
    cssFallback: '"EB Garamond", Garamond, serif',
  },
  {
    wordName: 'Trebuchet MS',
    openEquivalent: 'Fira Sans',
    category: 'sans_serif',
    license: 'SIL OFL 1.1',
    cssFallback: '"Fira Sans", "Trebuchet MS", sans-serif',
  },
];

export const WORD_FONT_MAP = new Map<string, WordFontMapping>(
  WORD_FONT_MAPPINGS.map((m) => [m.wordName.toLowerCase(), m])
);

export const SELF_HOSTED_FONTS: Record<
  string,
  { regular: string; bold?: string; italic?: string }
> = {
  Tinos: { regular: 'Tinos-Regular.ttf', bold: 'Tinos-Bold.ttf', italic: 'Tinos-Italic.ttf' },
  Carlito: {
    regular: 'Carlito-Regular.ttf',
    bold: 'Carlito-Bold.ttf',
    italic: 'Carlito-Italic.ttf',
  },
  Arimo: { regular: 'Arimo-Regular.ttf', bold: 'Arimo-Bold.ttf' },
  Caladea: { regular: 'Caladea-Regular.ttf', bold: 'Caladea-Bold.ttf' },
  Cousine: { regular: 'Cousine-Regular.ttf', bold: 'Cousine-Bold.ttf' },
  Gelasio: { regular: 'Gelasio-Regular.ttf' },
  Inconsolata: { regular: 'Inconsolata-Regular.ttf' },
  'Comic Neue': { regular: 'ComicNeue-Regular.ttf' },
  Inter: { regular: 'Inter-Regular.ttf' },
  'Noto Serif': { regular: 'NotoSerif-Regular.ttf' },
  'Liberation Serif': { regular: 'Tinos-Regular.ttf', bold: 'Tinos-Bold.ttf' },
  'JetBrains Mono': { regular: 'JetBrainsMono-Regular.ttf', bold: 'JetBrainsMono-Bold.ttf' },
  'Noto Sans Devanagari': { regular: 'NotoSansDevanagari-Regular.ttf' },
  'Noto Sans Gujarati': { regular: 'NotoSansGujarati-Regular.ttf' },
  'Noto Sans Symbols 2': { regular: 'NotoSansSymbols2-Regular.ttf' },
};

export function resolveFontFamilyName(family: string): {
  requested: string;
  actualFamily: string;
  wordMapping: WordFontMapping | null;
} {
  const mapping = WORD_FONT_MAP.get(family.trim().toLowerCase()) ?? null;
  if (mapping) {
    return {
      requested: family,
      actualFamily: mapping.openEquivalent,
      wordMapping: mapping,
    };
  }
  return {
    requested: family,
    actualFamily: family,
    wordMapping: null,
  };
}

export function getSelfHostedFontFiles(
  family: string
): { regular: string; bold?: string; italic?: string } | null {
  const { actualFamily } = resolveFontFamilyName(family);
  return SELF_HOSTED_FONTS[actualFamily] ?? SELF_HOSTED_FONTS[family] ?? null;
}

export function getCssFontFamily(family: string): string {
  const mapping = WORD_FONT_MAP.get(family.trim().toLowerCase());
  if (mapping) return mapping.cssFallback;
  const safe = family.replace(/"/g, '');
  if (safe === 'Times-Roman') return '"Tinos", "Times New Roman", serif';
  if (safe === 'Courier') return '"Cousine", "Courier New", monospace';
  if (safe === 'Helvetica') return '"Arimo", Arial, sans-serif';
  return `"${safe}", "Noto Sans Devanagari", "Noto Sans Gujarati", "Noto Sans Symbols 2", sans-serif`;
}

/**
 * Returns the script-fallback font family for characters outside basic Latin/WinAnsi
 * (Devanagari, Gujarati, Greek/Math/Arrows/Engineering symbols).
 */
export function detectScriptFallbackFont(ch: string): string | null {
  const cp = ch.codePointAt(0) ?? 0;
  if (cp >= 0x0900 && cp <= 0x097f) return 'Noto Sans Devanagari';
  if (cp >= 0x0a80 && cp <= 0x0aff) return 'Noto Sans Gujarati';
  // Greek, Math operators, Arrows, Box drawing, Misc technical/symbols
  if ((cp >= 0x0370 && cp <= 0x03ff) || (cp >= 0x2070 && cp <= 0x2bff)) {
    return 'Noto Sans Symbols 2';
  }
  return null;
}
