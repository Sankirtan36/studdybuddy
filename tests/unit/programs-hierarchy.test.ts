import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import {
  getPrograms,
  getProgramBySlug,
  getBranchesByProgram,
  getAcademicTermsByProgram,
  getSubjectsByCurriculum,
  normalizeProgramAndBranch,
} from '../../src/server/repositories/catalogRepository';
import {
  searchResources,
  readLocalResources,
  writeLocalResources,
} from '../../src/server/repositories/resourceRepository';
import type { Resource } from '../../src/types';

describe('Program -> Branch (Optional) -> Semester -> Subject Hierarchy', () => {
  let originalResources: Resource[] = [];

  beforeAll(() => {
    originalResources = readLocalResources();
  });

  beforeEach(() => {
    writeLocalResources([]);
  });

  afterAll(() => {
    writeLocalResources(originalResources);
  });

  it('keeps B.Tech with branches and B.Sc./BBA/B.Com. without branches', async () => {
    const programs = await getPrograms();
    expect(programs.length).toBeGreaterThanOrEqual(16);

    const btech = await getProgramBySlug('btech');
    expect(btech?.hasBranches).toBe(true);
    const btechBranches = await getBranchesByProgram('btech');
    const btechSlugs = btechBranches.map((b) => b.slug);
    expect(btechSlugs).toContain('cse');
    expect(btechSlugs).not.toContain('cse-aiml');
    expect(btechSlugs).not.toContain('cse-ds');
    expect(btechSlugs).not.toContain('cse-cyber');

    const cseSem5Subjects = await getSubjectsByCurriculum('btech', 5, 'cse');
    expect(cseSem5Subjects.map((s) => s.slug)).toEqual(
      expect.arrayContaining(['intro-ai-ml', 'data-science-fund', 'cyber-security-fund'])
    );

    const mba = await getProgramBySlug('mba');
    expect(mba?.hasBranches).toBe(false);
    expect(await getBranchesByProgram('mba')).toEqual([]);

    const bsc = await getProgramBySlug('bsc');
    expect(bsc?.hasBranches).toBe(false);
    expect(await getBranchesByProgram('bsc')).toEqual([]);
    const bscTerms = await getAcademicTermsByProgram('bsc');
    expect(bscTerms.length).toBe(6);

    const bscSem1Subjects = await getSubjectsByCurriculum('bsc', 1);
    expect(bscSem1Subjects.map((s) => s.name)).toEqual(
      expect.arrayContaining(['Physics', 'Chemistry', 'Mathematics', 'Biology', 'Computer Science'])
    );
  });

  it('discovers shared subjects & documents across related branches without duplication', async () => {
    const dbmsDoc: Resource = {
      _id: 'res-shared-dbms-1',
      title: 'DBMS Complete Unit 1-4 Notes',
      programId: 'btech',
      branchId: 'cse',
      academicTermId: 'term-3',
      subjectId: 'dbms',
      sharedWith: [{ programId: 'btech', branchId: 'cse-aiml', academicTermId: 'term-3' }],
      category: 'Notes',
      contributorId: 'usr-1',
      contributorName: 'Student',
      originalFilename: 'dbms.pdf',
      storageKey: 'dbms.pdf',
      fileExtension: 'pdf',
      mimeType: 'application/pdf',
      fileSizeBytes: 2048,
      status: 'approved',
      viewCount: 0,
      downloadCount: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    writeLocalResources([dbmsDoc]);

    // Visible in CSE Sem 3
    const cseRes = await searchResources({ programId: 'btech', branchId: 'cse', academicTermId: 'term-3', status: 'approved' });
    expect(cseRes.resources.length).toBe(1);
    expect(cseRes.resources[0]._id).toBe('res-shared-dbms-1');

    // Also preserved when searching legacy cse-aiml resources under unified CSE
    const legacyDoc: Resource = {
      ...dbmsDoc,
      _id: 'res-legacy-aiml-1',
      branchId: 'cse-aiml',
      sharedWith: undefined,
    };
    writeLocalResources([dbmsDoc, legacyDoc]);
    const unifiedCseRes = await searchResources({ programId: 'btech', branchId: 'cse', academicTermId: 'term-3', status: 'approved' });
    expect(unifiedCseRes.resources.length).toBe(2);
  });

  it('normalizes legacy department/program identifiers safely', () => {
    expect(normalizeProgramAndBranch('prog-btech-cse')).toEqual({ programSlug: 'btech', branchSlug: 'cse' });
    expect(normalizeProgramAndBranch('btech', 'cse-aiml')).toEqual({ programSlug: 'btech', branchSlug: 'cse' });
    expect(normalizeProgramAndBranch('prog-btech-aids')).toEqual({ programSlug: 'btech', branchSlug: 'cse' });
    expect(normalizeProgramAndBranch(undefined, undefined, 'commerce')).toEqual({ programSlug: 'bcom', branchSlug: undefined });
  });
});
