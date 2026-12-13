import manifestData from './googleFontsManifest.json';
import {
  WORD_FONT_MAPPINGS,
  getSelfHostedFontFiles,
  resolveFontFamilyName,
} from './wordFontMap';
import type { UploadedFontMeta } from '../model/types';

export interface GoogleFontEntry {
  family: string;
  category: string;
  subsets: string[];
  weights: string[];
}

export const GOOGLE_FONTS_MANIFEST: GoogleFontEntry[] = manifestData as GoogleFontEntry[];

const fontBufferCache = new Map<string, ArrayBuffer>();
const loadedCssFaces = new Set<string>();
const inFlightLoads = new Map<string, Promise<ArrayBuffer | null>>();

export function getGoogleFontSlug(family: string): string {
  return family.trim().toLowerCase().replace(/\s+/g, '-');
}

export function filterFonts(
  query: string,
  category: string = 'all',
  script: string = 'all'
): GoogleFontEntry[] {
  const q = query.trim().toLowerCase();
  return GOOGLE_FONTS_MANIFEST.filter((entry) => {
    if (q && !entry.family.toLowerCase().includes(q)) return false;
    if (category !== 'all' && entry.category !== category) return false;
    if (script !== 'all' && !entry.subsets.includes(script)) return false;
    return true;
  });
}

export function getWordCompatibleEntries(): Array<{
  wordName: string;
  openEquivalent: string;
  category: string;
  license: string;
}> {
  return WORD_FONT_MAPPINGS.map((m) => ({
    wordName: m.wordName,
    openEquivalent: m.openEquivalent,
    category: m.category,
    license: m.license,
  }));
}

async function fetchFontFromSelfHosted(fileName: string): Promise<ArrayBuffer | null> {
  if (typeof fetch !== 'function') return null;
  try {
    const res = await fetch(`/fonts/editor/${fileName}`);
    if (!res.ok) return null;
    return await res.arrayBuffer();
  } catch {
    return null;
  }
}

async function fetchGoogleFontFromCdn(family: string, weight = '400'): Promise<ArrayBuffer | null> {
  if (typeof fetch !== 'function') return null;
  const slug = getGoogleFontSlug(family);
  const candidates = [
    `https://cdn.jsdelivr.net/fontsource/fonts/${slug}@latest/latin-${weight}-normal.ttf`,
    `https://cdn.jsdelivr.net/fontsource/fonts/${slug}@latest/latin-400-normal.ttf`,
  ];
  for (const url of candidates) {
    try {
      const res = await fetch(url, { mode: 'cors' });
      if (res.ok) {
        return await res.arrayBuffer();
      }
    } catch {
      // try next candidate
    }
  }
  return null;
}

export function setCachedFontBuffer(key: string, bytes: ArrayBuffer): void {
  fontBufferCache.set(key, bytes);
}

export function getCachedFontBuffer(key: string): ArrayBuffer | undefined {
  return fontBufferCache.get(key);
}

/**
 * Lazily loads static TTF bytes for a font family + style (self-hosted first, then CDN).
 * Caches in memory and optionally persists via provided IndexedDB hooks.
 */
export async function loadFontBytes(
  family: string,
  bold = false,
  italic = false,
  idbGet?: (key: string) => Promise<ArrayBuffer | undefined>,
  idbPut?: (key: string, bytes: ArrayBuffer) => Promise<void>
): Promise<{ key: string; bytes: ArrayBuffer } | null> {
  const { actualFamily } = resolveFontFamilyName(family);
  const selfFiles = getSelfHostedFontFiles(actualFamily);

  const variantKey = bold ? '700' : italic ? '400i' : '400';
  const cacheKey = selfFiles
    ? bold && selfFiles.bold
      ? selfFiles.bold
      : italic && selfFiles.italic
        ? selfFiles.italic
        : selfFiles.regular
    : `${actualFamily}:${variantKey}`;

  const mem = fontBufferCache.get(cacheKey);
  if (mem) return { key: cacheKey, bytes: mem };

  const existingPromise = inFlightLoads.get(cacheKey);
  if (existingPromise) {
    const res = await existingPromise;
    return res ? { key: cacheKey, bytes: res } : null;
  }

  const loadPromise = (async (): Promise<ArrayBuffer | null> => {
    if (idbGet) {
      try {
        const cached = await idbGet(cacheKey);
        if (cached) {
          fontBufferCache.set(cacheKey, cached);
          return cached;
        }
      } catch {
        // ignore IDB read failure
      }
    }

    let bytes: ArrayBuffer | null = null;
    if (selfFiles) {
      const fileToLoad =
        bold && selfFiles.bold
          ? selfFiles.bold
          : italic && selfFiles.italic
            ? selfFiles.italic
            : selfFiles.regular;
      bytes = await fetchFontFromSelfHosted(fileToLoad);
    } else {
      bytes = await fetchGoogleFontFromCdn(actualFamily, bold ? '700' : '400');
    }

    if (bytes) {
      fontBufferCache.set(cacheKey, bytes);
      if (idbPut) {
        try {
          await idbPut(cacheKey, bytes);
        } catch {
          // ignore IDB write failure
        }
      }
    }
    return bytes;
  })();

  inFlightLoads.set(cacheKey, loadPromise);
  try {
    const res = await loadPromise;
    return res ? { key: cacheKey, bytes: res } : null;
  } finally {
    inFlightLoads.delete(cacheKey);
  }
}

/**
 * Registers a font face in `document.fonts` so preview and font picker rows render in their real font.
 */
export async function ensureBrowserFontLoaded(
  family: string,
  bold = false,
  italic = false
): Promise<boolean> {
  if (typeof document === 'undefined' || !('fonts' in document)) return false;
  const { actualFamily } = resolveFontFamilyName(family);
  const faceKey = `${actualFamily}:${bold ? '700' : '400'}:${italic ? 'italic' : 'normal'}`;
  if (loadedCssFaces.has(faceKey)) return true;

  const loaded = await loadFontBytes(family, bold, italic);
  if (!loaded) return false;

  try {
    const fontFace = new FontFace(actualFamily, loaded.bytes.slice(0), {
      weight: bold ? '700' : '400',
      style: italic ? 'italic' : 'normal',
    });
    await fontFace.load();
    document.fonts.add(fontFace);
    loadedCssFaces.add(faceKey);
    return true;
  } catch {
    return false;
  }
}

export async function registerUploadedFontInBrowser(
  meta: UploadedFontMeta,
  bytes: ArrayBuffer
): Promise<boolean> {
  fontBufferCache.set(`uploaded:${meta.family}`, bytes);
  if (typeof document === 'undefined' || !('fonts' in document)) return false;
  try {
    const face = new FontFace(meta.family, bytes.slice(0));
    await face.load();
    document.fonts.add(face);
    loadedCssFaces.add(`${meta.family}:400:normal`);
    return true;
  } catch {
    return false;
  }
}

export async function queryLocalSystemFonts(): Promise<string[]> {
  const win = window as unknown as {
    queryLocalFonts?: () => Promise<Array<{ family: string }>>;
  };
  if (typeof win.queryLocalFonts !== 'function') {
    throw new Error('Local Font Access API is only supported in Chromium desktop browsers.');
  }
  const fonts = await win.queryLocalFonts();
  const unique = new Set<string>();
  for (const f of fonts) {
    if (f.family) unique.add(f.family);
  }
  return Array.from(unique).sort((a, b) => a.localeCompare(b));
}
