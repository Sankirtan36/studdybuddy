import type { APIRoute } from 'astro';
import { createCommunityThread } from '../../../server/repositories/communityRepository';
import type { CommunityThread } from '../../../types';

export const POST: APIRoute = async ({ request, locals }) => {
  try {
    const body = await request.json();
    const content = body.content?.toString().trim();
    const rawTitle = body.title?.toString().trim();
    const title = rawTitle || (content ? content.split('\n')[0].slice(0, 80) : '');
    const authorName = body.authorName?.toString().trim() || 'Anonymous Student';
    const isGuest = !locals.user;

    if (!content) {
      return new Response(JSON.stringify({ error: 'Message content is required.' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (content.length > 2000) {
      return new Response(JSON.stringify({ error: 'Message cannot exceed 2000 characters.' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (locals.user?.restrictions?.communityBlocked) {
      return new Response(JSON.stringify({ error: 'Your account has been restricted from posting in community discussions.' }), {
        status: 403,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    const departmentId = body.departmentId?.toString().trim() || locals.user?.departmentId || undefined;
    const now = new Date();

    // Guest Chat 8-hour expiry rule
    let expiresAt: Date | null = null;
    if (isGuest) {
      expiresAt = new Date(now.getTime() + 8 * 60 * 60 * 1000); // exactly 8 hours from now
    }

    const newThread: CommunityThread = {
      title,
      content,
      authorId: locals.user?.id || undefined,
      authorName: locals.user?.displayName || authorName,
      isGuest,
      departmentId,
      expiresAt,
      replyCount: 0,
      createdAt: now,
      updatedAt: now,
    };

    const saved = await createCommunityThread(newThread);

    return new Response(
      JSON.stringify({
        ok: true,
        threadId: saved._id?.toString(),
        isGuest,
        expiresAt: expiresAt?.toISOString() || null,
      }),
      { status: 201, headers: { 'Content-Type': 'application/json' } }
    );
  } catch (err: any) {
    return new Response(JSON.stringify({ error: err?.message || 'Server error' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
};
