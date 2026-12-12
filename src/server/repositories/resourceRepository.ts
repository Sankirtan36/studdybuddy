import { getDb } from '../db/mongo';
import type { Resource, ResourceCategory, ResourceStatus, SupportedFileExtension, RecentlyViewedResource } from '../../types';
import { ObjectId } from 'mongodb';
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { deleteObjectFromStorage } from '../storage/storage';
import { normalizeProgramAndBranch, getSubjectsByCurriculum } from './catalogRepository';

import os from 'node:os';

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

  const p1 = path.resolve(process.cwd(), '.data');
  if (fs.existsSync(p1)) return p1;
  const p2 = path.resolve(process.cwd(), 'studdybuddy', '.data');
  if (fs.existsSync(p2)) return p2;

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

function ensureDataDir(): string {
  const dir = getDataDir();
  try {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  } catch {}
  return dir;
}

export function readLocalResources(): Resource[] {
  const file = path.join(ensureDataDir(), 'resources.json');
  if (!fs.existsSync(file)) {
    // Check bundled seed
    const bundled = path.resolve(process.cwd(), '.data', 'resources.json');
    if (fs.existsSync(bundled)) {
      try { return JSON.parse(fs.readFileSync(bundled, 'utf8')); } catch {}
    }
    return [];
  }
  try {
    const raw = fs.readFileSync(file, 'utf8');
    return JSON.parse(raw);
  } catch {
    return [];
  }
}

export function writeLocalResources(resources: Resource[]) {
  try {
    const file = path.join(ensureDataDir(), 'resources.json');
    fs.writeFileSync(file, JSON.stringify(resources, null, 2), 'utf8');
  } catch (err: any) {
    console.warn('[ResourceRepo] Could not write resources to disk:', err?.message);
  }
}

export function readLocalRecentViews(): RecentlyViewedResource[] {
  const file = path.join(ensureDataDir(), 'recent-views.json');
  if (!fs.existsSync(file)) return [];
  try {
    const raw = fs.readFileSync(file, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed.map((item: any) => ({
      ...item,
      viewedAt: new Date(item.viewedAt),
    }));
  } catch {
    return [];
  }
}

export function writeLocalRecentViews(views: RecentlyViewedResource[]) {
  try {
    const file = path.join(ensureDataDir(), 'recent-views.json');
    fs.writeFileSync(file, JSON.stringify(views, null, 2), 'utf8');
  } catch (err: any) {
    console.warn('[ResourceRepo] Could not write recent views to disk:', err?.message);
  }
}

export interface ResourceFilterOptions {
  search?: string;
  departmentId?: string;
  programId?: string;
  branchId?: string;
  academicTermId?: string;
  subjectId?: string;
  category?: ResourceCategory;
  examYear?: number;
  fileExtension?: SupportedFileExtension;
  status?: ResourceStatus;
  contributorId?: string;
  sortBy?: 'newest' | 'downloads' | 'views' | 'relevance';
  page?: number;
  limit?: number;
}

export interface ResourcePaginatedResult {
  resources: Resource[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

// Empty fallback - no dummy data
const FALLBACK_RESOURCES: Resource[] = [];

export async function searchResources(options: ResourceFilterOptions = {}): Promise<ResourcePaginatedResult> {
  const page = Math.max(1, options.page || 1);
  const limit = Math.min(50, Math.max(1, options.limit || 12));
  const skip = (page - 1) * limit;

  try {
    const db = await getDb();
    const query: any = {};

    // By default, public search only returns approved resources unless explicitly specified
    query.status = options.status || 'approved';

    const andConditions: any[] = [];

    if (options.departmentId) {
      const cleanDept = options.departmentId.trim().replace(/^(dept-|fac-)/, '');
      andConditions.push({
        $or: [
          { departmentId: cleanDept },
          { departmentId: `dept-${cleanDept}` },
          { facultyId: cleanDept },
          { facultyId: `fac-${cleanDept}` },
        ],
      });
    }
    if (options.programId || options.branchId) {
      const { programSlug, branchSlug } = normalizeProgramAndBranch(options.programId, options.branchId);
      const termNum = options.academicTermId ? parseInt(options.academicTermId.replace(/\D/g, ''), 10) : undefined;
      const sharedSubjs = programSlug
        ? await getSubjectsByCurriculum(programSlug, !isNaN(termNum || NaN) ? termNum : undefined, branchSlug)
        : [];
      const sharedSubjSlugs = sharedSubjs.flatMap((s) => [s.slug, `subj-${s.slug}`]);

      const matchOr: any[] = [];
      if (programSlug) {
        matchOr.push({ programId: programSlug });
        if (branchSlug === 'cse') {
          const cseAliases = ['cse', 'cse-aiml', 'cse-ds', 'cse-cyber'];
          matchOr.push({ programId: 'prog-btech-cse' });
          matchOr.push({ programId: 'prog-btech-aids' });
          matchOr.push({ branchId: { $in: cseAliases } });
          matchOr.push({ sharedWith: { $elemMatch: { programId: programSlug, branchId: { $in: cseAliases } } } });
        } else if (branchSlug) {
          matchOr.push({ programId: `prog-${programSlug}-${branchSlug}` });
          matchOr.push({ sharedWith: { $elemMatch: { programId: programSlug, branchId: branchSlug } } });
        } else {
          matchOr.push({ programId: `prog-${programSlug}` });
          matchOr.push({ sharedWith: { $elemMatch: { programId: programSlug } } });
        }
      }
      if (sharedSubjSlugs.length > 0) {
        matchOr.push({ subjectId: { $in: sharedSubjSlugs } });
      }
      if (matchOr.length > 0) {
        andConditions.push({ $or: matchOr });
      }
    }
    if (options.academicTermId) {
      const tNum = options.academicTermId.replace(/\D/g, '');
      andConditions.push({
        $or: [
          { academicTermId: options.academicTermId },
          ...(tNum ? [{ academicTermId: `term-${tNum}` }, { academicTermId: `semester-${tNum}` }] : []),
        ],
      });
    }
    if (options.subjectId) {
      const sId = options.subjectId.trim();
      const rawId = sId.replace(/^subj-/, '');
      andConditions.push({
        $or: [
          { subjectId: sId },
          { subjectId: rawId },
          { subjectId: `subj-${rawId}` },
          { subjectId: { $regex: new RegExp(`^${rawId}$`, 'i') } },
        ],
      });
    }
    if (options.category) query.category = options.category;
    if (options.examYear) query.examYear = options.examYear;
    if (options.fileExtension) query.fileExtension = options.fileExtension;
    if (options.contributorId) query.contributorId = options.contributorId;

    if (options.search && options.search.trim()) {
      const term = options.search.trim();
      andConditions.push({
        $or: [
          { title: { $regex: term, $options: 'i' } },
          { description: { $regex: term, $options: 'i' } },
          { originalFilename: { $regex: term, $options: 'i' } },
          { subjectId: { $regex: term, $options: 'i' } },
          { category: { $regex: term, $options: 'i' } },
          { departmentId: { $regex: term, $options: 'i' } },
          { academicTermId: { $regex: term, $options: 'i' } },
        ],
      });
    }

    if (andConditions.length > 0) {
      query.$and = andConditions;
    }

    const sortObj: any = {};
    if (options.sortBy === 'downloads') {
      sortObj.downloadCount = -1;
    } else if (options.sortBy === 'views') {
      sortObj.viewCount = -1;
    } else {
      sortObj.createdAt = -1;
    }

    const total = await db.collection<Resource>('resources').countDocuments(query);
    const resources = await db.collection<Resource>('resources').find(query).sort(sortObj).skip(skip).limit(limit).toArray();

    return {
      resources,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit) || 1,
    };
  } catch (err) {
    // Return local stored resources and fallback sample data filtered in memory
    const combinedPool = [...readLocalResources(), ...FALLBACK_RESOURCES];
    const { programSlug: targetProg, branchSlug: targetBranch } = normalizeProgramAndBranch(
      options.programId,
      options.branchId
    );
    const termNum = options.academicTermId ? parseInt(options.academicTermId.replace(/\D/g, ''), 10) : undefined;
    const sharedSubjs = targetProg
      ? await getSubjectsByCurriculum(targetProg, !isNaN(termNum || NaN) ? termNum : undefined, targetBranch)
      : [];
    const sharedSubjSet = new Set(sharedSubjs.map((s) => s.slug));

    let items = combinedPool.filter((r) => {
      if (options.status && r.status !== options.status) return false;
      if (options.departmentId) {
        const targetDept = options.departmentId.trim().toLowerCase().replace(/^(dept-|fac-)/, '');
        const rDept = (r.departmentId || r.facultyId || '').trim().toLowerCase().replace(/^(dept-|fac-)/, '');
        if (rDept !== targetDept) return false;
      }
      if (options.category && r.category !== options.category) return false;
      if (options.fileExtension && r.fileExtension !== options.fileExtension) return false;
      if (targetProg || targetBranch) {
        const rNorm = normalizeProgramAndBranch(r.programId, r.branchId, r.departmentId || r.facultyId);
        const rSubjClean = (r.subjectId || '').toLowerCase().replace(/^subj-/, '');
        const directMatch =
          (!targetProg || rNorm.programSlug === targetProg) &&
          (!targetBranch || !rNorm.branchSlug || rNorm.branchSlug === targetBranch);
        const sharedMatch =
          Array.isArray(r.sharedWith) &&
          r.sharedWith.some((sw) => sw.programId === targetProg && (!targetBranch || !sw.branchId || sw.branchId === targetBranch));
        const sharedSubjMatch = sharedSubjSet.has(rSubjClean);
        if (!directMatch && !sharedMatch && !sharedSubjMatch) return false;
      }
      if (options.academicTermId && termNum && !isNaN(termNum)) {
        const rTermNum = parseInt((r.academicTermId || '').replace(/\D/g, ''), 10);
        if (!isNaN(rTermNum) && rTermNum !== termNum) return false;
      }
      if (options.subjectId) {
        const sId = options.subjectId.trim().toLowerCase().replace(/^subj-/, '');
        const rSubj = (r.subjectId || '').trim().toLowerCase().replace(/^subj-/, '');
        if (rSubj !== sId && !r.title.toLowerCase().includes(sId)) return false;
      }
      if (options.contributorId && r.contributorId !== options.contributorId) return false;
      if (options.search) {
        const q = options.search.toLowerCase().trim();
        const haystack = [
          r.title,
          r.description || '',
          r.originalFilename || '',
          r.subjectId || '',
          r.category || '',
          r.departmentId || r.facultyId || '',
          r.academicTermId || '',
        ]
          .join(' ')
          .toLowerCase();
        return haystack.includes(q);
      }
      return true;
    });

    if (options.sortBy === 'downloads') {
      items.sort((a, b) => (b.downloadCount || 0) - (a.downloadCount || 0));
    } else if (options.sortBy === 'views') {
      items.sort((a, b) => (b.viewCount || 0) - (a.viewCount || 0));
    } else {
      items.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    }

    return {
      resources: items.slice(skip, skip + limit),
      total: items.length,
      page,
      limit,
      totalPages: Math.ceil(items.length / limit) || 1,
    };
  }
}

export async function getResourceById(id: string): Promise<Resource | null> {
  // 1. Fast local cache lookup (sub-millisecond)
  const localItem = readLocalResources().find((r) => r._id === id || r._id?.toString() === id);
  if (localItem) return localItem;

  const fallbackItem = FALLBACK_RESOURCES.find((r) => r._id === id || r._id?.toString() === id);
  if (fallbackItem) return fallbackItem;

  // 2. Query MongoDB if not found in local cache
  try {
    const db = await getDb();
    let query: any = { _id: id };
    if (ObjectId.isValid(id)) {
      query = { $or: [{ _id: new ObjectId(id) }, { _id: id }] };
    }
    const item = await db.collection<Resource>('resources').findOne(query);
    if (item) return item;
  } catch (err) {
    // fallback
  }

  return null;
}

export async function incrementResourceView(id: string): Promise<void> {
  try {
    const db = await getDb();
    let query: any = { _id: id };
    if (ObjectId.isValid(id)) {
      query = { $or: [{ _id: new ObjectId(id) }, { _id: id }] };
    }
    await db.collection('resources').updateOne(query, { $inc: { viewCount: 1 } });
  } catch (err) {
    // silently ignore if DB not ready
  }
}

export async function incrementResourceDownload(id: string): Promise<void> {
  try {
    const db = await getDb();
    let query: any = { _id: id };
    if (ObjectId.isValid(id)) {
      query = { $or: [{ _id: new ObjectId(id) }, { _id: id }] };
    }
    await db.collection('resources').updateOne(query, { $inc: { downloadCount: 1 } });
  } catch (err) {
    // silently ignore
  }
}

export async function createResource(resourceData: Omit<Resource, '_id' | 'createdAt' | 'updatedAt' | 'viewCount' | 'downloadCount'>): Promise<Resource> {
  const now = new Date();
  const generatedId = `res-${Date.now()}-${randomBytes(4).toString('hex')}`;
  const newResource: Resource = {
    ...resourceData,
    _id: generatedId,
    viewCount: 0,
    downloadCount: 0,
    createdAt: now,
    updatedAt: now,
  };

  try {
    const db = await getDb();
    const res = await db.collection('resources').insertOne(newResource as any);
    if (res?.insertedId) {
      newResource._id = res.insertedId.toString();
    }
  } catch (err: any) {
    console.warn('[ResourceRepository] MongoDB write skipped/failed, using local fallback:', err?.message);
  }

  // Always keep local store in sync
  try {
    const local = readLocalResources();
    local.unshift(newResource);
    writeLocalResources(local);
  } catch (err: any) {
    console.warn('[ResourceRepository] Local write failed:', err?.message);
  }

  return newResource;
}

export async function updateResource(id: string, updates: Partial<Resource>): Promise<boolean> {
  let updated = false;
  try {
    const db = await getDb();
    let query: any = { _id: id };
    if (ObjectId.isValid(id)) {
      query = { $or: [{ _id: new ObjectId(id) }, { _id: id }] };
    }
    const res = await db.collection('resources').updateOne(query, {
      $set: {
        ...updates,
        updatedAt: new Date(),
      },
    });
    updated = res.matchedCount > 0;
  } catch (err) {}

  try {
    const local = readLocalResources();
    const item = local.find((r) => r._id === id || r._id?.toString() === id);
    if (item) {
      Object.assign(item, updates, { updatedAt: new Date() });
      writeLocalResources(local);
      updated = true;
    }
  } catch (err) {}

  return updated;
}

export async function deleteResource(id: string): Promise<boolean> {
  let deleted = false;
  try {
    const db = await getDb();
    let query: any = { _id: id };
    if (ObjectId.isValid(id)) {
      query = { $or: [{ _id: new ObjectId(id) }, { _id: id }] };
    }
    const res = await db.collection('resources').deleteOne(query);
    deleted = res.deletedCount > 0;
  } catch (err) {}

  try {
    const local = readLocalResources();
    const filtered = local.filter((r) => r._id !== id && r._id?.toString() !== id);
    if (filtered.length !== local.length) {
      writeLocalResources(filtered);
      deleted = true;
    }
  } catch (err) {}

  return deleted;
}

export async function deleteUserResource(
  id: string,
  userId: string,
  isAdmin: boolean = false
): Promise<{ success: boolean; error?: string }> {
  try {
    const resource = await getResourceById(id);
    if (!resource) {
      return { success: false, error: 'Resource not found' };
    }

    // Strict security check: only the contributor who uploaded it (or admin/owner) can delete
    if (!isAdmin && resource.contributorId !== userId) {
      return { success: false, error: 'Unauthorized: You can only delete your own contributions.' };
    }

    // 1. Delete from MongoDB
    try {
      const db = await getDb();
      let query: any = { _id: id };
      if (ObjectId.isValid(id)) {
        query = { $or: [{ _id: new ObjectId(id) }, { _id: id }] };
      }
      await db.collection('resources').deleteOne(query);
    } catch {}

    // 2. Delete from local resources.json
    try {
      const local = readLocalResources();
      const filtered = local.filter((r) => r._id !== id && r._id?.toString() !== id);
      writeLocalResources(filtered);
    } catch {}

    // 3. Delete physical/cloud file from storage
    if (resource.storageKey) {
      await deleteObjectFromStorage(resource.storageKey);
    }

    return { success: true };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Database error deleting resource' };
  }
}

/**
 * Record a student viewing a resource. Updates viewedAt if already viewed, shifting to front.
 */
export async function recordResourceView(
  userId: string,
  resourceId: string,
  departmentId?: string
): Promise<void> {
  if (!userId || !resourceId) return;
  const now = new Date();

  // 1. Maintain local fallback store immediately (<1ms)
  try {
    const views = readLocalRecentViews();
    const filtered = views.filter((v) => !(v.userId === userId && v.resourceId === resourceId));
    filtered.unshift({
      userId,
      departmentId,
      resourceId,
      viewedAt: now,
    });
    // Keep reasonable limit per student
    writeLocalRecentViews(filtered.slice(0, 100));
  } catch (err: any) {
    console.warn('[ResourceRepository] Local recent views write error:', err?.message);
  }

  // 2. Persist to MongoDB in background (non-blocking)
  (async () => {
    try {
      const db = await getDb();
      await db.collection('recentlyViewedResources').updateOne(
        { userId, resourceId },
        {
          $set: {
            departmentId,
            viewedAt: now,
          },
        },
        { upsert: true }
      );
    } catch {}
  })();
}

/**
 * Get recently viewed approved resources for a student (optionally filtered by department).
 */
export async function getRecentlyViewedResources(
  userId: string,
  limit: number = 6,
  departmentId?: string
): Promise<Array<Resource & { viewedAt: Date }>> {
  if (!userId) return [];

  let recentEntries: Array<{ resourceId: string; viewedAt: Date }> = [];
  const cleanDept = departmentId?.replace(/^(dept-|fac-)/, '');

  // 1. Check local store first (sub-millisecond)
  const localViews = readLocalRecentViews();
  const localMatching = localViews
    .filter((v) => {
      if (v.userId !== userId) return false;
      if (cleanDept) {
        const vDept = (v.departmentId || '').replace(/^(dept-|fac-)/, '');
        if (vDept && vDept !== cleanDept) return false;
      }
      return true;
    })
    .sort((a, b) => b.viewedAt.getTime() - a.viewedAt.getTime())
    .slice(0, limit * 2)
    .map((d) => ({ resourceId: d.resourceId, viewedAt: d.viewedAt }));

  if (localMatching.length > 0) {
    recentEntries = localMatching;
  } else {
    // 2. Fallback to MongoDB
    try {
      const db = await getDb();
      const query: any = { userId };
      if (cleanDept) query.departmentId = cleanDept;
      const docs = await db
        .collection<RecentlyViewedResource>('recentlyViewedResources')
        .find(query)
        .sort({ viewedAt: -1 })
        .limit(limit * 2)
        .toArray();

      if (docs.length > 0) {
        recentEntries = docs.map((d) => ({
          resourceId: d.resourceId,
          viewedAt: new Date(d.viewedAt),
        }));
      }
    } catch {
      // fallback
    }
  }

  // 3. Resolve exact resources and re-verify access & existence
  const result: Array<Resource & { viewedAt: Date }> = [];
  const seenIds = new Set<string>();

  for (const entry of recentEntries) {
    if (seenIds.has(entry.resourceId)) continue;
    seenIds.add(entry.resourceId);

    const resource = await getResourceById(entry.resourceId);
    if (!resource) continue;

    // Strict access validation: must be approved
    if (resource.status !== 'approved' && (resource.status as string) !== 'published') continue;
    if (cleanDept) {
      const rDept = (resource.departmentId || resource.facultyId || '').replace(/^(dept-|fac-)/, '');
      if (rDept !== cleanDept) continue;
    }

    result.push({
      ...resource,
      viewedAt: entry.viewedAt,
    });

    if (result.length >= limit) break;
  }

  return result;
}

