import type { APIRoute } from 'astro';
import { searchResources } from '../../../server/repositories/resourceRepository';
import { getPrograms, normalizeProgramAndBranch } from '../../../server/repositories/catalogRepository';
import type { ResourceCategory } from '../../../types';

export const GET: APIRoute = async ({ url }) => {
  try {
    const q = url.searchParams.get('q')?.trim() || '';
    const programId = url.searchParams.get('program')?.trim() || url.searchParams.get('programId')?.trim() || undefined;
    const branchId = url.searchParams.get('branch')?.trim() || url.searchParams.get('branchId')?.trim() || undefined;
    const academicTermId = url.searchParams.get('semester')?.trim() || url.searchParams.get('academicTermId')?.trim() || undefined;
    const subjectId = url.searchParams.get('subject')?.trim() || url.searchParams.get('subjectId')?.trim() || undefined;
    const category = (url.searchParams.get('category')?.trim() as ResourceCategory) || undefined;
    const limit = Math.min(20, Math.max(1, parseInt(url.searchParams.get('limit') || '8', 10) || 8));

    const [results, programs] = await Promise.all([
      searchResources({
        search: q || undefined,
        programId,
        branchId,
        academicTermId,
        subjectId,
        category,
        status: 'approved',
        limit,
      }),
      getPrograms(),
    ]);

    const progMap = new Map(programs.map((p) => [p.slug, p.shortName || p.name]));

    const seenIds = new Set<string>();
    const documents = [];
    for (const r of results.resources) {
      const id = r._id?.toString() || '';
      if (seenIds.has(id)) continue;
      seenIds.add(id);

      const norm = normalizeProgramAndBranch(r.programId, r.branchId, r.departmentId || r.facultyId);
      const progLabel = (norm.programSlug && progMap.get(norm.programSlug)) || norm.programSlug || 'General';
      const branchLabel = norm.branchSlug ? norm.branchSlug.toUpperCase() : '';

      documents.push({
        id,
        title: r.title,
        description: r.description || '',
        category: r.category,
        programId: norm.programSlug || '',
        programName: branchLabel ? `${progLabel} (${branchLabel})` : progLabel,
        branchId: norm.branchSlug || '',
        subjectId: (r.subjectId || '').replace(/^subj-/, '').replace(/-/g, ' '),
        academicTermId: (r.academicTermId || '').replace(/^term-/, 'Semester '),
        fileExtension: (r.fileExtension || 'pdf').toUpperCase(),
        fileSizeBytes: r.fileSizeBytes || 0,
        examYear: r.examYear || null,
        downloadCount: r.downloadCount || 0,
        url: `/resources/${id}`,
      });
    }

    return new Response(JSON.stringify({ ok: true, total: results.total, documents }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (err: any) {
    return new Response(JSON.stringify({ ok: false, error: err?.message || 'Search failed' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
};
