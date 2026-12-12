import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { EditorDocument, SerializedEditorSession } from '../model/types';
import { CURRENT_DOC_VERSION, migrateDocument } from '../model/documentModel';

interface EditorDbSchema extends DBSchema {
  sessions: {
    key: string;
    value: SerializedEditorSession;
  };
  sourceBlobs: {
    key: string;
    value: {
      id: string;
      blob: Blob;
      savedAt: number;
    };
  };
  imageAssets: {
    key: string;
    value: {
      id: string;
      blob: Blob;
      savedAt: number;
    };
  };
}

const DB_NAME = 'studdybuddy-pdf-editor';
const DB_VERSION = 2;
const ACTIVE_SESSION_KEY = 'active-session';

let dbPromise: Promise<IDBPDatabase<EditorDbSchema>> | null = null;

function getEditorDb(): Promise<IDBPDatabase<EditorDbSchema>> {
  if (!dbPromise) {
    dbPromise = openDB<EditorDbSchema>(DB_NAME, DB_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('sessions')) {
          db.createObjectStore('sessions');
        }
        if (!db.objectStoreNames.contains('sourceBlobs')) {
          db.createObjectStore('sourceBlobs');
        }
        if (!db.objectStoreNames.contains('imageAssets')) {
          db.createObjectStore('imageAssets');
        }
      },
    });
  }
  return dbPromise;
}

export async function saveSourceBlobIfMissing(fileId: string, bytes: ArrayBuffer): Promise<void> {
  const db = await getEditorDb();
  const existing = await db.get('sourceBlobs', fileId);
  if (existing) return;
  await db.put(
    'sourceBlobs',
    {
      id: fileId,
      blob: new Blob([bytes], { type: 'application/pdf' }),
      savedAt: Date.now(),
    },
    fileId
  );
}

export async function loadSourceBlobs(fileIds: string[]): Promise<Map<string, ArrayBuffer>> {
  const db = await getEditorDb();
  const result = new Map<string, ArrayBuffer>();
  for (const id of fileIds) {
    const entry = await db.get('sourceBlobs', id);
    if (entry?.blob) {
      result.set(id, await entry.blob.arrayBuffer());
    }
  }
  return result;
}

export async function saveImageAssetIfMissing(
  assetId: string,
  bytes: ArrayBuffer,
  mimeType: string
): Promise<void> {
  const db = await getEditorDb();
  const existing = await db.get('imageAssets', assetId);
  if (existing) return;
  await db.put(
    'imageAssets',
    {
      id: assetId,
      blob: new Blob([bytes], { type: mimeType }),
      savedAt: Date.now(),
    },
    assetId
  );
}

export async function loadImageAssetBlobs(assetIds: string[]): Promise<Map<string, ArrayBuffer>> {
  const db = await getEditorDb();
  const result = new Map<string, ArrayBuffer>();
  for (const id of assetIds) {
    const entry = await db.get('imageAssets', id);
    if (entry?.blob) {
      result.set(id, await entry.blob.arrayBuffer());
    }
  }
  return result;
}

export async function saveEditorSession(
  doc: EditorDocument,
  sourceBuffers: Map<string, ArrayBuffer>,
  imageBuffers: Map<string, ArrayBuffer> = new Map()
): Promise<void> {
  const db = await getEditorDb();

  // Save only missing source blobs so we never duplicate file bytes
  for (const sf of doc.sourceFiles) {
    const buf = sourceBuffers.get(sf.id);
    if (buf) {
      await saveSourceBlobIfMissing(sf.id, buf);
    }
  }

  // Save only missing image asset blobs
  const activeAssetIds = new Set(Object.keys(doc.assets ?? {}));
  for (const assetId of activeAssetIds) {
    const buf = imageBuffers.get(assetId);
    const meta = doc.assets[assetId];
    if (buf && meta) {
      await saveImageAssetIfMissing(assetId, buf, meta.mimeType);
    }
  }

  // Prune orphaned blobs not referenced by the active session
  const activeFileIds = new Set(doc.sourceFiles.map((s) => s.id));
  const allKeys = await db.getAllKeys('sourceBlobs');
  for (const key of allKeys) {
    if (!activeFileIds.has(key)) {
      await db.delete('sourceBlobs', key);
    }
  }

  const allImgKeys = await db.getAllKeys('imageAssets');
  for (const key of allImgKeys) {
    if (!activeAssetIds.has(key)) {
      await db.delete('imageAssets', key);
    }
  }

  await db.put(
    'sessions',
    {
      version: CURRENT_DOC_VERSION,
      doc,
      savedAt: Date.now(),
    },
    ACTIVE_SESSION_KEY
  );
}

export async function getSavedEditorSession(): Promise<SerializedEditorSession | null> {
  try {
    const db = await getEditorDb();
    const session = await db.get('sessions', ACTIVE_SESSION_KEY);
    if (!session?.doc || !Array.isArray(session.doc.pages) || session.doc.pages.length === 0) {
      return null;
    }
    const migratedDoc =
      !session.version || session.version < CURRENT_DOC_VERSION || !session.doc.version
        ? migrateDocument(session.doc)
        : session.doc;
    return {
      version: CURRENT_DOC_VERSION,
      doc: migratedDoc,
      savedAt: session.savedAt,
    };
  } catch {
    return null;
  }
}

export async function discardSavedEditorSession(): Promise<void> {
  try {
    const db = await getEditorDb();
    await db.delete('sessions', ACTIVE_SESSION_KEY);
    await db.clear('sourceBlobs');
    await db.clear('imageAssets');
  } catch {
    // IndexedDB unavailable or blocked
  }
}

export function createDebouncedAutosave(
  getDoc: () => EditorDocument,
  getBuffers: () => Map<string, ArrayBuffer>,
  onStatus: (status: 'saving' | 'saved' | 'error') => void,
  delayMs = 1500,
  getImageBuffers?: () => Map<string, ArrayBuffer>
): { schedule: () => void; cancel: () => void } {
  let timer: ReturnType<typeof setTimeout> | null = null;

  const cancel = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const schedule = () => {
    cancel();
    timer = setTimeout(async () => {
      timer = null;
      onStatus('saving');
      try {
        await saveEditorSession(getDoc(), getBuffers(), getImageBuffers ? getImageBuffers() : new Map());
        onStatus('saved');
      } catch {
        onStatus('error');
      }
    }, delayMs);
  };

  return { schedule, cancel };
}
