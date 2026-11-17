import type { FastifyInstance } from 'fastify';
import { clerkEnabled, identify, identifyReadOnly } from '../auth/clerk.js';
import { getUserById, getUserStats, listPointAwards } from '../db/queries.js';
import { rankFor } from '../ranks.js';

/**
 * Account endpoints.
 *
 * DESIGN CONSTRAINTS (mirror auth/clerk.ts):
 *
 *  1. Accounts are OPTIONAL. Every response here is valid for a guest:
 *     `{ authenticated: false }`. No route 401s, because the client calls this
 *     on boot to decide whether to show an account menu — a 401 there would be
 *     an error for the normal guest case.
 *
 *  2. `POST /api/me` is the one place a `users` row is created. It is a write
 *     endpoint called deliberately after sign-in, so the lazy upsert belongs
 *     here rather than on every request.
 *
 *  3. `GET /api/me` is READ-ONLY: it never creates a row, so a page load can
 *     never write to the database (see `identifyReadOnly`).
 */
export async function meRoutes(app: FastifyInstance) {
  /**
   * Read the caller's identity without writing.
   *
   * `enabled` tells the client whether sign-in is even possible, so it can hide
   * the account UI entirely when Clerk is unconfigured (fresh clone / dev env)
   * instead of rendering a sign-in button that cannot work.
   */
  app.get('/api/me', async (req) => {
    const enabled = clerkEnabled();
    if (!enabled) {
      return { enabled: false, authenticated: false, user: null };
    }
    const id = await identifyReadOnly(req.headers.authorization);
    if (!id.clerkUserId) {
      return { enabled: true, authenticated: false, user: null };
    }
    return {
      enabled: true,
      authenticated: true,
      user: {
        id: id.userId,
        clerkUserId: id.clerkUserId,
        name: id.name,
        email: id.email,
        imageUrl: id.imageUrl,
      },
    };
  });

  /**
   * Confirm a signed-in session and materialise the local `users` row.
   *
   * Called by the client right after Clerk reports a session, so that a room
   * created moments later can be linked to the account. Returns
   * `{ authenticated: false }` rather than an error when no valid token is
   * presented — the client treats that as "still a guest", which is not a
   * failure.
   */
  app.post('/api/me', async (req) => {
    const enabled = clerkEnabled();
    if (!enabled) {
      return { enabled: false, authenticated: false, user: null };
    }
    const id = await identify(req.headers.authorization, req.log);
    if (!id.clerkUserId) {
      return { enabled: true, authenticated: false, user: null };
    }
    return {
      enabled: true,
      authenticated: true,
      user: {
        id: id.userId,
        clerkUserId: id.clerkUserId,
        name: id.name,
        email: id.email,
        imageUrl: id.imageUrl,
      },
    };
  });

  /**
   * Profile + progression for the signed-in caller.
   *
   * Read-only like GET /api/me: it never creates a row, so merely opening the
   * profile page cannot write. The rank is DERIVED from `points` on every
   * request rather than stored, so changing the tier table in ranks.ts
   * re-ranks every existing account at once — no backfill migration, and no
   * chance of a stored tier drifting from the points that produced it.
   */
  app.get('/api/me/profile', async (req) => {
    if (!clerkEnabled()) return { enabled: false, authenticated: false, profile: null };
    const id = await identifyReadOnly(req.headers.authorization);
    if (!id.userId) return { enabled: true, authenticated: false, profile: null };

    const [user, stats, awards] = await Promise.all([
      getUserById(id.userId),
      getUserStats(id.userId),
      listPointAwards(id.userId, 25),
    ]);
    // Rank comes from the LEDGER sum (getUserStats), not from the cached
    // users.points column. The cache is a fast path that can be stale or
    // missing; the ledger is the source of truth, so the badge and the
    // "points earned" stat on the same page can never disagree.
    const rank = rankFor(stats.pointsEarned);

    return {
      enabled: true,
      authenticated: true,
      profile: {
        id: id.userId,
        name: user?.name ?? id.name,
        email: user?.email ?? id.email,
        imageUrl: user?.image_url ?? id.imageUrl,
        createdAt: user?.created_at ?? null,
        rank,
        stats,
        // Newest first, already capped. `roomName` is null once the room was
        // cleaned up; the award itself is kept so history never shrinks.
        history: awards.map((a) => ({
          id: a.id,
          roomName: a.room_name ?? null,
          points: a.points,
          place: a.place,
          players: a.players,
          roundsPlayed: a.rounds_played,
          createdAt: a.created_at,
        })),
      },
    };
  });
}
