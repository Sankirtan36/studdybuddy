import type { APIRoute } from 'astro';
import { getDb } from '../../../../server/db/mongo';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

export interface HighlightRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PdfHighlight {
  id: string;
  pageNumber: number;
  color: 'yellow' | 'green' | 'blue' | 'pink' | 'orange';
  text: string;
  rects: HighlightRect[];
  createdAt: number;
}

function getHighlightsFile(): string {
  const isServerless = Boolean(
    process.env.VERCEL ||
      process.env.AWS_LAMBDA_FUNCTION_NAME ||
      (typeof process.cwd === 'function' && process.cwd().startsWith('/var/task'))
  );
  const dir = isServerless
    ? path.join(os.tmpdir(), 'studdybuddy-data')
    : fs.existsSync(path.resolve(process.cwd(), 'studdybuddy', '.data'))
    ? path.resolve(process.cwd(), 'studdybuddy', '.data')
    : path.resolve(process.cwd(), '.data');
  try {
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  } catch {}
  return path.join(dir, 'pdf-highlights.json');
}

function readLocalHighlights(): Record<string, PdfHighlight[]> {
  try {
    const file = getHighlightsFile();
    if (fs.existsSync(file)) {
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    }
  } catch {}
  return {};
}

function writeLocalHighlights(data: Record<string, PdfHighlight[]>) {
  try {
    fs.writeFileSync(getHighlightsFile(), JSON.stringify(data, null, 2), 'utf8');
  } catch {}
}

export const GET: APIRoute = async ({ params, locals }) => {
  const { id } = params;
  const user = locals.user;
  if (!id || !user) {
    return new Response(JSON.stringify({ ok: true, highlights: [] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const key = `${user.id}:${id}`;
  try {
    const db = await getDb();
    const doc = await db.collection('resourceHighlights').findOne({ userId: user.id, resourceId: id });
    if (doc && Array.isArray(doc.highlights)) {
      return new Response(JSON.stringify({ ok: true, highlights: doc.highlights }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
  } catch {}

  const local = readLocalHighlights();
  return new Response(JSON.stringify({ ok: true, highlights: local[key] || [] }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
};

export const POST: APIRoute = async ({ params, request, locals }) => {
  const { id } = params;
  const user = locals.user;
  if (!id || !user) {
    return new Response(JSON.stringify({ ok: false, error: 'Authentication required' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  try {
    const body = await request.json();
    const highlights = Array.isArray(body.highlights) ? (body.highlights as PdfHighlight[]).slice(0, 300) : [];
    const key = `${user.id}:${id}`;

    const local = readLocalHighlights();
    local[key] = highlights;
    writeLocalHighlights(local);

    try {
      const db = await getDb();
      await db.collection('resourceHighlights').updateOne(
        { userId: user.id, resourceId: id },
        { $set: { highlights, updatedAt: new Date() } },
        { upsert: true }
      );
    } catch {}

    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (err: any) {
    return new Response(JSON.stringify({ ok: false, error: err?.message || 'Invalid payload' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }
};
