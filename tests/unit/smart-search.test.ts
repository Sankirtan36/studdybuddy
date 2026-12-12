import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import {
  recordResourceView,
  getRecentlyViewedResources,
  searchResources,
  readLocalRecentViews,
  readLocalResources,
  writeLocalRecentViews,
  writeLocalResources,
} from '../../src/server/repositories/resourceRepository';
import type { RecentlyViewedResource, Resource } from '../../src/types';

describe('Department-Based Smart Search & Recently Viewed Resources', () => {
  const deptA = 'engineering-technology';
  const deptB = 'it-computer-science';
  const studentA = 'usr-student-test-a';
  const studentB = 'usr-student-test-b';

  let originalResources: Resource[] = [];
  let originalViews: RecentlyViewedResource[] = [];

  beforeAll(() => {
    originalResources = readLocalResources();
    originalViews = readLocalRecentViews();
  });

  beforeEach(() => {
    writeLocalRecentViews([]);
  });

  afterAll(() => {
    writeLocalResources(originalResources);
    writeLocalRecentViews(originalViews);
  });

  it('records resource views and updates viewedAt on repeated visits (de-duplication)', async () => {
    const resA: Resource = {
      _id: 'res-test-dsa-1',
      title: 'Data Structures Notes',
      departmentId: deptA,
      facultyId: deptA,
      programId: 'prog-btech-cse',
      academicTermId: 'term-3',
      subjectId: 'subj-dsa',
      category: 'Notes',
      contributorId: studentA,
      contributorName: 'Test Student',
      originalFilename: 'dsa.pdf',
      storageKey: 'dsa.pdf',
      fileExtension: 'pdf',
      mimeType: 'application/pdf',
      fileSizeBytes: 2048,
      status: 'approved',
      viewCount: 0,
      downloadCount: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    writeLocalResources([resA]);

    await recordResourceView(studentA, 'res-test-dsa-1', deptA);
    let recent = await getRecentlyViewedResources(studentA, 5, deptA);
    expect(recent.length).toBe(1);
    expect(recent[0]._id).toBe('res-test-dsa-1');
    const firstTimestamp = recent[0].viewedAt.getTime();

    await new Promise((resolve) => setTimeout(resolve, 20));

    await recordResourceView(studentA, 'res-test-dsa-1', deptA);
    recent = await getRecentlyViewedResources(studentA, 5, deptA);

    expect(recent.length).toBe(1);
    expect(recent[0].viewedAt.getTime()).toBeGreaterThanOrEqual(firstTimestamp);
  });

  it('searches approved documents across departments and filters by departmentId', async () => {
    const resA: Resource = {
      _id: 'res-test-dept-a',
      title: 'Engineering Physics Unit 1 Notes',
      departmentId: deptA,
      facultyId: deptA,
      programId: 'prog-btech-cse',
      academicTermId: 'term-1',
      subjectId: 'subj-physics',
      category: 'Notes',
      contributorId: studentA,
      contributorName: 'Student A',
      originalFilename: 'physics.pdf',
      storageKey: 'physics.pdf',
      fileExtension: 'pdf',
      mimeType: 'application/pdf',
      fileSizeBytes: 1024,
      status: 'approved',
      viewCount: 0,
      downloadCount: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const resB: Resource = {
      _id: 'res-test-dept-b',
      title: 'BCA Database Management Question Paper',
      departmentId: deptB,
      facultyId: deptB,
      programId: 'prog-bca',
      academicTermId: 'term-2',
      subjectId: 'subj-dbms',
      category: 'Previous Year Question Paper',
      contributorId: studentB,
      contributorName: 'Student B',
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

    writeLocalResources([resA, resB]);

    const deptARes = await searchResources({ departmentId: deptA, status: 'approved' });
    expect(deptARes.resources.every((r) => (r.departmentId || r.facultyId) === deptA)).toBe(true);

    const keywordRes = await searchResources({ search: 'Database', status: 'approved' });
    expect(keywordRes.resources.some((r) => r._id === 'res-test-dept-b')).toBe(true);
    expect(keywordRes.resources.some((r) => r._id === 'res-test-dept-a')).toBe(false);
  });

  it('guarantees exact navigation identity matching resource _id', async () => {
    const targetRes: Resource = {
      _id: 'res-unique-exact-target',
      title: 'Database Management Systems Lab Viva Questions',
      departmentId: deptA,
      facultyId: deptA,
      programId: 'prog-btech-cse',
      academicTermId: 'term-4',
      subjectId: 'subj-dbms',
      category: 'Practical & Lab Material',
      contributorId: studentA,
      contributorName: 'Student A',
      originalFilename: 'viva.pdf',
      storageKey: 'viva.pdf',
      fileExtension: 'pdf',
      mimeType: 'application/pdf',
      fileSizeBytes: 4096,
      status: 'approved',
      viewCount: 1,
      downloadCount: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    writeLocalResources([targetRes]);

    await recordResourceView(studentA, 'res-unique-exact-target', deptA);
    const recent = await getRecentlyViewedResources(studentA, 5, deptA);

    expect(recent.length).toBe(1);
    expect(recent[0]._id).toBe('res-unique-exact-target');
    expect(recent[0].title).toBe('Database Management Systems Lab Viva Questions');
  });
});
