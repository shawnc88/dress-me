import { PrismaClient } from '@prisma/client';

const globalForPrisma = globalThis as unknown as { prisma: PrismaClient };

/**
 * Append connection-pool + timeout params to DATABASE_URL so a burst of users
 * can't exhaust the database's connections and leave requests hanging forever
 * (the failure mode behind the "loads indefinitely" spinner under load):
 *  - connection_limit: cap connections THIS instance opens, so the DB's max is
 *    never blown (keep instances * limit < DB max_connections).
 *  - pool_timeout: how long a query waits for a free pooled connection before it
 *    ERRORS instead of hanging.
 *  - connect_timeout: cap the initial connect so a cold/unreachable DB fails fast.
 * Existing params in the URL are respected (e.g. a real pooler / pgbouncer).
 */
function poolTunedUrl(): string | undefined {
  const base = process.env.DATABASE_URL;
  if (!base) return undefined;
  const add: string[] = [];
  if (!/[?&]connection_limit=/.test(base)) add.push('connection_limit=10');
  if (!/[?&]pool_timeout=/.test(base)) add.push('pool_timeout=10');
  if (!/[?&]connect_timeout=/.test(base)) add.push('connect_timeout=10');
  if (add.length === 0) return base;
  return base + (base.includes('?') ? '&' : '?') + add.join('&');
}

const tunedUrl = poolTunedUrl();

/** Where the browser can reach this API (Render sets RENDER_EXTERNAL_URL). */
function apiBase(): string {
  const fromEnv = process.env.RENDER_EXTERNAL_URL || process.env.API_URL;
  if (fromEnv) return fromEnv.replace(/\/$/, '');
  return process.env.NODE_ENV === 'production'
    ? 'https://dress-me-api.onrender.com'
    : `http://localhost:${process.env.PORT || 3001}`;
}

const AVATAR_PATH = /\/api\/users\/[^/]+\/avatar(\?|$)/;

/** True when a value is a link this API handed out for a stored photo. */
export function isServedAvatarUrl(value: unknown): boolean {
  return typeof value === 'string' && AVATAR_PATH.test(value);
}

/**
 * Profile photos are stored as base64 text on the user row (often over 1 MB).
 * Sending that text inside every feed, search and chat response made single
 * requests weigh megabytes. Responses carry a short link instead; the photo
 * itself is served, cacheable, by GET /api/users/:id/avatar.
 */
function servedAvatarUrl(id: string, stored: string | null): string | null {
  if (!stored || !stored.startsWith('data:')) return stored;
  const version = `${stored.length}${stored.slice(-10).replace(/[^A-Za-z0-9]/g, '')}`;
  return `${apiBase()}/api/users/${id}/avatar?v=${version}`;
}

/** The plain client: use it only where the stored photo text itself is needed. */
export const rawPrisma =
  globalForPrisma.prisma ||
  new PrismaClient(tunedUrl ? { datasources: { db: { url: tunedUrl } } } : undefined);

if (process.env.NODE_ENV !== 'production') globalForPrisma.prisma = rawPrisma;

/** Same idea for photo posts: the picture is served by GET /api/posts/:id/image. */
function servedPostImageUrl(id: string, stored: string): string {
  if (!stored.startsWith('data:')) return stored;
  return `${apiBase()}/api/posts/${id}/image`;
}

export const prisma = rawPrisma.$extends({
  result: {
    post: {
      imageUrl: {
        needs: { id: true, imageUrl: true },
        compute(post) {
          return servedPostImageUrl(post.id, post.imageUrl);
        },
      },
    },
    user: {
      avatarUrl: {
        needs: { id: true, avatarUrl: true },
        compute(user) {
          return servedAvatarUrl(user.id, user.avatarUrl);
        },
      },
    },
  },
});
