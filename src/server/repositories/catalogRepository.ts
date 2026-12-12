import { getDb } from '../db/mongo';
import { SEED_PROGRAMS, SEED_BRANCHES, SEED_SUBJECTS } from '../db/catalogData';
import type { Program, Branch, AcademicTerm, Subject, SubjectOffering, Department } from '../../types';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

interface CustomCatalogStore {
  programs: Program[];
  branches: Branch[];
  subjects: Subject[];
}

function getCustomCatalogPath(): string {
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
  return path.join(dir, 'catalog-custom.json');
}

export function readCustomCatalog(): CustomCatalogStore {
  try {
    const file = getCustomCatalogPath();
    if (fs.existsSync(file)) {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      return {
        programs: Array.isArray(parsed.programs) ? parsed.programs : [],
        branches: Array.isArray(parsed.branches) ? parsed.branches : [],
        subjects: Array.isArray(parsed.subjects) ? parsed.subjects : [],
      };
    }
  } catch {}
  return { programs: [], branches: [], subjects: [] };
}

export function writeCustomCatalog(store: CustomCatalogStore) {
  try {
    fs.writeFileSync(getCustomCatalogPath(), JSON.stringify(store, null, 2), 'utf8');
  } catch {}
}

/**
 * Normalize legacy program/department IDs to canonical program & branch slugs.
 */
const CONSOLIDATED_CSE_SLUGS = new Set(['cse-aiml', 'cse-ds', 'cse-cyber', 'cse-core']);

export function normalizeProgramAndBranch(
  programId?: string,
  branchId?: string,
  departmentId?: string
): { programSlug?: string; branchSlug?: string } {
  const p = (programId || '').toLowerCase().replace(/^prog-/, '');
  const rawB = (branchId || '').toLowerCase();
  const b = CONSOLIDATED_CSE_SLUGS.has(rawB) ? 'cse' : rawB;
  const d = (departmentId || '').toLowerCase().replace(/^(dept-|fac-)/, '');

  if (p === 'btech-cse') return { programSlug: 'btech', branchSlug: b || 'cse' };
  if (p === 'btech-aids') return { programSlug: 'btech', branchSlug: 'cse' };
  if (p === 'btech-mech') return { programSlug: 'btech', branchSlug: b || 'mech' };
  if (p === 'btech') return { programSlug: 'btech', branchSlug: b || 'cse' };
  if (p === 'mba') return { programSlug: 'mba', branchSlug: undefined };
  if (p === 'bcom-hons') return { programSlug: 'bcom', branchSlug: undefined };
  if (p === 'bsc-biotech' || p === 'bsc-nursing' || p === 'bsc-agriculture') return { programSlug: 'bsc', branchSlug: undefined };
  if (p === 'ba-psychology') return { programSlug: 'ba', branchSlug: undefined };
  if (p) return { programSlug: p, branchSlug: b || undefined };

  // Fallback from legacy departmentId
  if (d === 'engineering-technology') return { programSlug: 'btech', branchSlug: b || 'cse' };
  if (d === 'it-computer-science') return { programSlug: 'bca', branchSlug: undefined };
  if (d === 'management-studies') return { programSlug: 'bba', branchSlug: undefined };
  if (d === 'commerce') return { programSlug: 'bcom', branchSlug: undefined };
  if (d === 'applied-sciences') return { programSlug: 'bsc', branchSlug: undefined };
  if (d === 'pharmacy') return { programSlug: 'bpharm', branchSlug: undefined };
  if (d === 'law') return { programSlug: 'ba-llb', branchSlug: undefined };
  if (d === 'design-pid') return { programSlug: 'bdes', branchSlug: undefined };
  if (d === 'architecture-planning') return { programSlug: 'barch', branchSlug: undefined };
  if (d === 'arts-liberal-arts') return { programSlug: 'ba', branchSlug: undefined };
  if (d === 'medicine') return { programSlug: 'mbbs', branchSlug: undefined };

  return { programSlug: undefined, branchSlug: b || undefined };
}

// ============================================================================
// MAIN PROGRAMS
// ============================================================================

export async function getPrograms(): Promise<Program[]> {
  const map = new Map<string, Program>();
  for (const p of SEED_PROGRAMS) {
    map.set(p.slug, p);
  }

  for (const cp of readCustomCatalog().programs) {
    if (cp.isActive !== false) map.set(cp.slug, cp);
  }

  try {
    const db = await getDb();
    const items = await db.collection<Program>('programs').find({ isActive: true }).toArray();
    for (const item of items) {
      if (item.slug && typeof item.hasBranches === 'boolean') {
        map.set(item.slug, item);
      }
    }
  } catch {}

  return Array.from(map.values());
}

export async function getProgramBySlug(programSlug: string): Promise<Program | null> {
  const clean = programSlug.toLowerCase().replace(/^prog-/, '');
  const normalized = normalizeProgramAndBranch(clean).programSlug || clean;
  const all = await getPrograms();
  return all.find((p) => p.slug === normalized || p._id?.toString() === programSlug) || null;
}

// ============================================================================
// BRANCHES / SPECIALIZATIONS (ONLY FOR PROGRAMS WITH hasBranches = true)
// ============================================================================

export async function getBranchesByProgram(programSlug: string): Promise<Branch[]> {
  const prog = await getProgramBySlug(programSlug);
  if (!prog || !prog.hasBranches) return [];

  const map = new Map<string, Branch>();
  for (const b of SEED_BRANCHES) {
    if (b.programId === prog.slug) map.set(b.slug, b);
  }

  for (const cb of readCustomCatalog().branches) {
    if (cb.programId === prog.slug && cb.isActive !== false && !CONSOLIDATED_CSE_SLUGS.has(cb.slug)) {
      map.set(cb.slug, cb);
    }
  }

  try {
    const db = await getDb();
    const items = await db
      .collection<Branch>('branches')
      .find({ programId: prog.slug, isActive: true })
      .toArray();
    for (const item of items) {
      if (!CONSOLIDATED_CSE_SLUGS.has(item.slug)) {
        map.set(item.slug, item);
      }
    }
  } catch {}

  return Array.from(map.values());
}

export async function getBranchBySlug(programSlug: string, branchSlug: string): Promise<Branch | null> {
  const branches = await getBranchesByProgram(programSlug);
  return branches.find((b) => b.slug === branchSlug || b._id?.toString() === branchSlug) || null;
}

// ============================================================================
// ACADEMIC TERMS / SEMESTERS (CONFIGURABLE PER PROGRAM / BRANCH)
// ============================================================================

export async function getAcademicTermsByProgram(
  programSlug: string,
  branchSlug?: string
): Promise<AcademicTerm[]> {
  const prog = await getProgramBySlug(programSlug);
  if (!prog) return [];

  const branch = branchSlug ? await getBranchBySlug(prog.slug, branchSlug) : null;
  const total = branch?.totalTerms || prog.totalTerms || 6;
  const struct = branch?.structureType || prog.structureType || 'semester';
  const label = struct === 'year' ? 'Year' : struct === 'trimester' ? 'Trimester' : 'Semester';
  const slugPrefix = struct === 'year' ? 'year' : struct === 'trimester' ? 'trimester' : 'semester';

  try {
    const db = await getDb();
    const query: any = { programId: prog.slug, isActive: true };
    if (branch) query.branchId = branch.slug;
    const dbTerms = await db.collection<AcademicTerm>('academicTerms').find(query).sort({ orderIndex: 1 }).toArray();
    if (dbTerms.length > 0) return dbTerms;
  } catch {}

  const terms: AcademicTerm[] = [];
  for (let i = 1; i <= total; i++) {
    terms.push({
      _id: `term-${i}`,
      programId: prog.slug,
      branchId: branch?.slug,
      name: `${label} ${i}`,
      slug: `${slugPrefix}-${i}`,
      orderIndex: i,
      isActive: true,
      createdAt: new Date('2024-01-01'),
      updatedAt: new Date('2024-01-01'),
    });
  }
  return terms;
}

export async function getAcademicTermBySlug(
  programSlug: string,
  termSlug: string,
  branchSlug?: string
): Promise<AcademicTerm | null> {
  const terms = await getAcademicTermsByProgram(programSlug, branchSlug);
  const parsedNum = parseInt(termSlug.replace(/\D/g, ''), 10);
  return (
    terms.find(
      (t) =>
        t.slug === termSlug ||
        `semester-${t.orderIndex}` === termSlug ||
        `term-${t.orderIndex}` === termSlug ||
        (!isNaN(parsedNum) && t.orderIndex === parsedNum)
    ) || null
  );
}

// ============================================================================
// SUBJECTS & SHARED CURRICULUM MAPPINGS
// ============================================================================

export async function getAllSubjects(): Promise<Subject[]> {
  const map = new Map<string, Subject>();
  for (const s of SEED_SUBJECTS) {
    map.set(s.slug, s);
  }
  for (const cs of readCustomCatalog().subjects) {
    if (cs.isActive !== false) map.set(cs.slug, cs);
  }
  try {
    const db = await getDb();
    const items = await db.collection<Subject>('subjects').find({ isActive: true }).toArray();
    for (const item of items) {
      map.set(item.slug, item);
    }
  } catch {}
  return Array.from(map.values());
}

export async function getSubjectsByCurriculum(
  programSlug: string,
  termNumber?: number,
  branchSlug?: string
): Promise<Subject[]> {
  const prog = await getProgramBySlug(programSlug);
  if (!prog) return [];

  const allSubjects = await getAllSubjects();
  const matched = allSubjects.filter((subj) => {
    if (subj.offerings && subj.offerings.length > 0) {
      return subj.offerings.some((off) => {
        if (off.programId !== prog.slug) return false;
        if (prog.hasBranches && branchSlug && off.branchId && off.branchId !== branchSlug) return false;
        if (termNumber !== undefined && off.termNumber !== termNumber) return false;
        return true;
      });
    }
    if (subj.programId !== prog.slug) return false;
    if (prog.hasBranches && branchSlug && subj.branchId && subj.branchId !== branchSlug) return false;
    if (termNumber !== undefined) {
      const sTerm = parseInt((subj.academicTermId || '').replace(/\D/g, ''), 10);
      if (!isNaN(sTerm) && sTerm !== termNumber) return false;
    }
    return true;
  });

  return matched;
}

export async function getSubjectBySlug(subjectSlug: string): Promise<Subject | null> {
  const clean = subjectSlug.replace(/^subj-/, '');
  const all = await getAllSubjects();
  return all.find((s) => s.slug === clean || s._id?.toString() === subjectSlug) || null;
}

// ============================================================================
// ADMIN CATALOG CRUD HELPERS (NO DUPLICATES)
// ============================================================================

export function slugifyCatalog(text: string): string {
  return text
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

export async function upsertCustomProgram(input: {
  name: string;
  shortName?: string;
  code?: string;
  hasBranches: boolean;
  totalTerms: number;
  structureType?: 'semester' | 'year' | 'trimester';
  description?: string;
}): Promise<{ ok: boolean; program?: Program; error?: string }> {
  const slug = slugifyCatalog(input.shortName || input.name);
  if (!slug) return { ok: false, error: 'Invalid program name' };

  const existing = await getProgramBySlug(slug);
  if (existing) {
    return { ok: false, error: `Program "${existing.name}" already exists.` };
  }

  const now = new Date();
  const prog: Program = {
    _id: slug,
    name: input.name.trim(),
    shortName: (input.shortName || input.name).trim(),
    slug,
    code: input.code?.trim().toUpperCase(),
    hasBranches: input.hasBranches,
    structureType: input.structureType || 'semester',
    totalTerms: Math.max(1, Math.min(12, input.totalTerms || 6)),
    description: input.description?.trim(),
    isActive: true,
    createdAt: now,
    updatedAt: now,
  };

  const store = readCustomCatalog();
  store.programs.push(prog);
  writeCustomCatalog(store);

  try {
    const db = await getDb();
    await db.collection('programs').updateOne({ slug }, { $set: prog }, { upsert: true });
  } catch {}

  return { ok: true, program: prog };
}

export async function upsertCustomBranch(input: {
  programId: string;
  name: string;
  shortName?: string;
  code?: string;
}): Promise<{ ok: boolean; branch?: Branch; error?: string }> {
  const prog = await getProgramBySlug(input.programId);
  if (!prog) return { ok: false, error: 'Parent program not found' };

  const slug = slugifyCatalog(input.shortName || input.name);
  if (!slug) return { ok: false, error: 'Invalid branch name' };

  const existing = await getBranchBySlug(prog.slug, slug);
  if (existing) {
    return { ok: false, error: `Branch "${existing.name}" already exists under ${prog.shortName || prog.name}.` };
  }

  const now = new Date();
  const branch: Branch = {
    _id: `${prog.slug}-${slug}`,
    programId: prog.slug,
    name: input.name.trim(),
    shortName: (input.shortName || input.name).trim(),
    slug,
    code: input.code?.trim().toUpperCase(),
    isActive: true,
    createdAt: now,
    updatedAt: now,
  };

  const store = readCustomCatalog();
  store.branches.push(branch);
  writeCustomCatalog(store);

  try {
    const db = await getDb();
    await db.collection('branches').updateOne({ programId: prog.slug, slug }, { $set: branch }, { upsert: true });
  } catch {}

  return { ok: true, branch };
}

export async function upsertCustomSubject(input: {
  name: string;
  code?: string;
  offerings: SubjectOffering[];
}): Promise<{ ok: boolean; subject?: Subject; error?: string }> {
  const slug = slugifyCatalog(input.name);
  if (!slug || input.offerings.length === 0) {
    return { ok: false, error: 'Subject name and at least one program/semester mapping are required.' };
  }

  const now = new Date();
  const existing = await getSubjectBySlug(slug);
  const store = readCustomCatalog();

  if (existing) {
    // Merge new offerings into existing subject without creating duplicates
    const mergedOfferings = [...(existing.offerings || [])];
    for (const off of input.offerings) {
      const dup = mergedOfferings.some(
        (m) => m.programId === off.programId && (m.branchId || '') === (off.branchId || '') && m.termNumber === off.termNumber
      );
      if (!dup) mergedOfferings.push(off);
    }
    const updated: Subject = {
      ...existing,
      offerings: mergedOfferings,
      updatedAt: now,
    };
    store.subjects = store.subjects.filter((s) => s.slug !== slug);
    store.subjects.push(updated);
    writeCustomCatalog(store);
    try {
      const db = await getDb();
      await db.collection('subjects').updateOne({ slug }, { $set: updated }, { upsert: true });
    } catch {}
    return { ok: true, subject: updated };
  }

  const primary = input.offerings[0];
  const subj: Subject = {
    _id: `subj-${slug}`,
    programId: primary.programId,
    branchId: primary.branchId,
    academicTermId: `term-${primary.termNumber}`,
    offerings: input.offerings,
    name: input.name.trim(),
    slug,
    code: input.code?.trim().toUpperCase(),
    isActive: true,
    createdAt: now,
    updatedAt: now,
  };

  store.subjects.push(subj);
  writeCustomCatalog(store);
  try {
    const db = await getDb();
    await db.collection('subjects').updateOne({ slug }, { $set: subj }, { upsert: true });
  } catch {}

  return { ok: true, subject: subj };
}

// ============================================================================
// LEGACY COMPATIBILITY SHIMS (FOR REDIRECTS ONLY)
// ============================================================================

export async function getDepartments(): Promise<Department[]> {
  return SEED_PROGRAMS.map((p) => ({
    _id: p._id,
    name: p.name,
    slug: p.slug,
    description: p.description,
    isActive: p.isActive,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
  }));
}

export async function getDepartmentBySlug(slug: string): Promise<Department | null> {
  const { programSlug } = normalizeProgramAndBranch(undefined, undefined, slug);
  const prog = await getProgramBySlug(programSlug || slug);
  if (!prog) return null;
  return {
    _id: prog._id,
    name: prog.name,
    slug: prog.slug,
    description: prog.description,
    isActive: prog.isActive,
    createdAt: prog.createdAt,
    updatedAt: prog.updatedAt,
  };
}

export const getProgramsByFaculty = getPrograms;
export const getSubjectsByProgram = (programSlug: string) => getSubjectsByCurriculum(programSlug);
export const getSubjectsByProgramAndTerm = (programSlug: string, termSlugOrIndex: string | number, branchSlug?: string) => {
  const num = typeof termSlugOrIndex === 'number' ? termSlugOrIndex : parseInt(termSlugOrIndex.replace(/\D/g, ''), 10) || 1;
  return getSubjectsByCurriculum(programSlug, num, branchSlug);
};
