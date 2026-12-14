import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { adminStore } from '../db/adminStore.js';
import { getParticipantById } from '../db/queries.js';
import { resolvePerson } from '../usage/meter.js';
import { verifyRoomToken } from '../utils/jwt.js';
import { isUuid } from '../utils/ids.js';

export const FEEDBACK_ISSUES = ['audio', 'video', 'connection', 'hard_to_use', 'other'] as const;

const Body = z.object({
  rating: z.number().int().min(1).max(5),
  issues: z.array(z.enum(FEEDBACK_ISSUES)).max(FEEDBACK_ISSUES.length).default([]),
  comment: z.string().max(2000).default(''),
  source: z.enum(['in_call', 'exit']),
});

// A whole classroom can share one IP and be asked in the same minute, so this
// is far looser than the other write routes. Abuse is bounded anyway: a room
// token is required and each person can answer once per call.
const rateLimit = { max: 600, timeWindow: 60_000 };

/** Who is asking, proven by their room token. Replies and returns null if unproven. */
async function caller(req: FastifyRequest, reply: FastifyReply) {
  const { id } = req.params as { id: string };
  if (!isUuid(id)) {
    reply.code(400).send({ error: 'Invalid room id' });
    return null;
  }
  const token = verifyRoomToken((req.headers.authorization ?? '').replace(/^Bearer\s+/i, ''));
  if (!token || token.roomId !== id) {
    reply.code(401).send({ error: 'Invalid room token' });
    return null;
  }
  const p = await getParticipantById(token.participantId);
  if (p) {
    const person = await resolvePerson(p);
    return { roomId: id, ...person, name: p.name as string, isHost: Boolean(p.is_host) };
  }
  // The room may already be purged; the permanent record still knows them.
  const a = await adminStore.getAttendanceByParticipant(token.participantId);
  return {
    roomId: id,
    personKey: a?.person_key ?? `anon:${token.participantId}`,
    userId: a?.user_id ?? null,
    name: a?.display_name ?? token.participantName,
    isHost: a?.is_host ?? token.isHost,
  };
}

export async function feedbackRoutes(app: FastifyInstance) {
  app.get('/api/rooms/:id/feedback', { config: { rateLimit } }, async (req, reply) => {
    const who = await caller(req, reply);
    if (!who) return reply;
    return { submitted: await adminStore.hasFeedback(who.roomId, who.personKey) };
  });

  app.post('/api/rooms/:id/feedback', { config: { rateLimit } }, async (req, reply) => {
    const who = await caller(req, reply);
    if (!who) return reply;
    const body = Body.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'Invalid feedback' });
    const { rating, issues, comment, source } = body.data;
    const created = await adminStore.insertFeedback({
      room_id: who.roomId,
      person_key: who.personKey,
      user_id: who.userId,
      display_name: who.name,
      is_host: who.isHost,
      rating,
      issues: [...new Set(issues)],
      // Postgres text cannot hold NUL, which would turn this into a 500.
      comment: comment.replace(/\0/g, '').trim() || null,
      source,
    });
    // A repeat is not an error: a second tab or a retry should just see "thanks".
    return reply.code(created ? 201 : 200).send({ ok: true, alreadySubmitted: !created });
  });
}
