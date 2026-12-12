import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomBytes } from 'node:crypto';
import { getDb } from '../db/mongo';
import type { CommunityThread } from '../../types';

function getDataDir(): string {
  const isServerless = Boolean(
    process.env.VERCEL ||
      process.env.AWS_LAMBDA_FUNCTION_NAME ||
      (typeof process.cwd === 'function' && process.cwd().startsWith('/var/task'))
  );

  if (isServerless) {
    const tmp = path.join(os.tmpdir(), 'studdybuddy-data');
    try {
      if (!fs.existsSync(tmp)) fs.mkdirSync(tmp, { recursive: true });
    } catch {}
    return tmp;
  }

  const p2 = path.resolve(process.cwd(), 'studdybuddy', '.data');
  if (fs.existsSync(p2)) return p2;

  const p1 = path.resolve(process.cwd(), '.data');
  try {
    if (!fs.existsSync(p1)) fs.mkdirSync(p1, { recursive: true });
    return p1;
  } catch {
    const tmp = path.join(os.tmpdir(), 'studdybuddy-data');
    try {
      if (!fs.existsSync(tmp)) fs.mkdirSync(tmp, { recursive: true });
    } catch {}
    return tmp;
  }
}

function getThreadsFile(): string {
  return path.join(getDataDir(), 'community-threads.json');
}

export function readLocalThreads(): CommunityThread[] {
  const file = getThreadsFile();
  if (!fs.existsSync(file)) return [];
  try {
    const raw = fs.readFileSync(file, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function writeLocalThreads(threads: CommunityThread[]): void {
  try {
    fs.writeFileSync(getThreadsFile(), JSON.stringify(threads, null, 2), 'utf8');
  } catch (err: any) {
    console.warn('[CommunityRepo] Could not write threads to disk:', err?.message);
  }
}

export async function createCommunityThread(threadData: CommunityThread): Promise<CommunityThread> {
  const generatedId = `thr-${Date.now()}-${randomBytes(4).toString('hex')}`;
  const saved: CommunityThread = {
    ...threadData,
    _id: generatedId,
  };

  // 1. Persist locally immediately so refreshes always show the new post
  const local = readLocalThreads();
  local.unshift(saved);
  writeLocalThreads(local);

  // 2. Sync to MongoDB if reachable
  try {
    const db = await getDb();
    const res = await db.collection('communityThreads').insertOne({ ...saved } as any);
    if (res?.insertedId) {
      saved._id = res.insertedId.toString();
    }
  } catch {
    // Local fallback is active
  }

  return saved;
}

export async function listCommunityThreads(departmentSlug: string = 'all'): Promise<CommunityThread[]> {
  const now = new Date();
  const nowMs = now.getTime();

  try {
    const db = await getDb();
    const query: any = {
      $or: [{ expiresAt: null }, { expiresAt: { $gt: now } }],
    };

    if (departmentSlug !== 'all') {
      query.$and = [
        { $or: [{ expiresAt: null }, { expiresAt: { $gt: now } }] },
        {
          $or: [
            { departmentId: departmentSlug },
            { departmentId: null },
            { departmentId: { $exists: false } },
          ],
        },
      ];
      delete query.$or;
    }

    const remote = await db
      .collection<CommunityThread>('communityThreads')
      .find(query)
      .sort({ createdAt: -1 })
      .limit(40)
      .toArray();

    if (remote.length > 0) return remote;
  } catch {
    // MongoDB offline -> read local threads below
  }

  const local = readLocalThreads().filter((t) => {
    if (t.expiresAt && new Date(t.expiresAt).getTime() <= nowMs) return false;
    if (departmentSlug !== 'all' && t.departmentId && t.departmentId !== departmentSlug) return false;
    return true;
  });

  return local.slice(0, 40);
}
