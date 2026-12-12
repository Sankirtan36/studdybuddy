import type { APIRoute } from 'astro';
import { getDb } from '../../../server/db/mongo';
import {
  getPrograms,
  getBranchesByProgram,
  getAllSubjects,
  upsertCustomProgram,
  upsertCustomBranch,
  upsertCustomSubject,
} from '../../../server/repositories/catalogRepository';
import { ObjectId } from 'mongodb';

export const GET: APIRoute = async ({ locals }) => {
  const adminUser = locals.user;
  if (!adminUser || (adminUser.role !== 'admin' && adminUser.role !== 'owner')) {
    return new Response(JSON.stringify({ error: '403 Forbidden' }), {
      status: 403,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const programs = await getPrograms();
  const branches = (
    await Promise.all(programs.filter((p) => p.hasBranches).map((p) => getBranchesByProgram(p.slug)))
  ).flat();
  const subjects = await getAllSubjects();

  return new Response(JSON.stringify({ ok: true, programs, branches, subjects }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
};

export const POST: APIRoute = async ({ request, locals }) => {
  const adminUser = locals.user;

  if (!adminUser || (adminUser.role !== 'admin' && adminUser.role !== 'owner')) {
    return new Response(JSON.stringify({ error: '403 Forbidden — Administrative privileges required' }), {
      status: 403,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  try {
    const body = await request.json();
    const { action } = body;

    if (action === 'create_program') {
      const res = await upsertCustomProgram({
        name: String(body.name || ''),
        shortName: body.shortName ? String(body.shortName) : undefined,
        code: body.code ? String(body.code) : undefined,
        hasBranches: Boolean(body.hasBranches),
        totalTerms: Number(body.totalTerms) || 6,
        structureType: body.structureType || 'semester',
        description: body.description ? String(body.description) : undefined,
      });
      if (!res.ok) {
        return new Response(JSON.stringify({ error: res.error }), { status: 400, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify({ ok: true, program: res.program }), { status: 201, headers: { 'Content-Type': 'application/json' } });
    }

    if (action === 'create_branch') {
      const res = await upsertCustomBranch({
        programId: String(body.programId || ''),
        name: String(body.name || ''),
        shortName: body.shortName ? String(body.shortName) : undefined,
        code: body.code ? String(body.code) : undefined,
      });
      if (!res.ok) {
        return new Response(JSON.stringify({ error: res.error }), { status: 400, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify({ ok: true, branch: res.branch }), { status: 201, headers: { 'Content-Type': 'application/json' } });
    }

    if (action === 'create_subject') {
      const offerings = Array.isArray(body.offerings) ? body.offerings : [];
      const res = await upsertCustomSubject({
        name: String(body.name || ''),
        code: body.code ? String(body.code) : undefined,
        offerings,
      });
      if (!res.ok) {
        return new Response(JSON.stringify({ error: res.error }), { status: 400, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify({ ok: true, subject: res.subject }), { status: 201, headers: { 'Content-Type': 'application/json' } });
    }

    const { suggestionId, reason } = body;
    if (!suggestionId || !action) {
      return new Response(JSON.stringify({ error: 'Missing suggestionId or action' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    const db = await getDb();
    let query: any = { _id: suggestionId };
    if (ObjectId.isValid(suggestionId)) {
      query = { $or: [{ _id: new ObjectId(suggestionId) }, { _id: suggestionId }] };
    }

    const now = new Date();
    const status = action === 'approve' ? 'approved' : 'rejected';

    const updateRes = await db.collection('catalogSuggestions').updateOne(query, {
      $set: {
        status,
        reviewedBy: adminUser.id,
        reviewDecisionReason: reason || undefined,
        reviewedAt: now,
        updatedAt: now,
      },
    });

    if (updateRes.matchedCount === 0) {
      return new Response(JSON.stringify({ error: 'Suggestion not found' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    await db.collection('auditLogs').insertOne({
      actorId: adminUser.id,
      actorEmail: adminUser.email,
      action: `catalog_suggestion_${status}`,
      targetType: 'catalogSuggestion',
      targetId: suggestionId,
      reason: reason || action,
      createdAt: now,
    });

    return new Response(JSON.stringify({ ok: true, suggestionId, status }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (err: any) {
    return new Response(JSON.stringify({ error: err?.message || 'Server error' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
};
