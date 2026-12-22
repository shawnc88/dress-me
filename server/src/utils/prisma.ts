import { stripDataUrlMetadata } from './imagePrivacy';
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
 * Photo bytes are kept in the StoredImage table. The User / Post row holds only
 * a short marker ("stored:<version>"), and responses carry a link to
 * GET /api/users/:id/avatar or GET /api/posts/:id/image. Older rows that still
 * hold the full data: text are handled the same way until they are moved.
 */
const STORED = 'stored:';

function versionOf(dataUrl: string): string {
  return `${dataUrl.length}${dataUrl.slice(-10).replace(/[^A-Za-z0-9]/g, '')}`;
}

function servedAvatarUrl(id: string, stored: string | null): string | null {
  if (!stored) return stored;
  if (stored.startsWith(STORED)) return `${apiBase()}/api/users/${id}/avatar?v=${stored.slice(STORED.length)}`;
  if (stored.startsWith('data:')) return `${apiBase()}/api/users/${id}/avatar?v=${versionOf(stored)}`;
  return stored;
}

/** The plain client: use it only where the stored photo text itself is needed. */
export const rawPrisma =
  globalForPrisma.prisma ||
  new PrismaClient(tunedUrl ? { datasources: { db: { url: tunedUrl } } } : undefined);

if (process.env.NODE_ENV !== 'production') globalForPrisma.prisma = rawPrisma;

function servedPostImageUrl(id: string, stored: string): string {
  if (stored.startsWith(STORED) || stored.startsWith('data:')) return `${apiBase()}/api/posts/${id}/image`;
  return stored;
}

/**
 * What to write in User.avatarUrl for an incoming value. A data: URL is saved
 * to StoredImage and replaced by its marker; null removes the saved photo;
 * a link this API handed out means "unchanged" (undefined); anything else
 * (a plain http link) is kept as is.
 */
export async function avatarColumnFor(
  userId: string,
  value: string | null | undefined,
): Promise<string | null | undefined> {
  if (value === undefined || isServedAvatarUrl(value)) return undefined;
  const id = `avatar:${userId}`;
  if (value === null) {
    await rawPrisma.storedImage.deleteMany({ where: { id } });
    return null;
  }
  if (!value.startsWith('data:')) return value;
  const clean = stripDataUrlMetadata(value);
  await rawPrisma.storedImage.upsert({ where: { id }, create: { id, data: clean }, update: { data: clean } });
  return STORED + versionOf(clean);
}

/** Save a new photo post's picture; returns what to write in Post.imageUrl. */
export async function savePostImage(postId: string, dataUrl: string): Promise<string> {
  const id = `post:${postId}`;
  const clean = stripDataUrlMetadata(dataUrl);
  await rawPrisma.storedImage.upsert({ where: { id }, create: { id, data: clean }, update: { data: clean } });
  return STORED;
}

export async function deletePostImage(postId: string): Promise<void> {
  await rawPrisma.storedImage.deleteMany({ where: { id: `post:${postId}` } });
}

/**
 * The picture behind a row's column value: the full data: URL, a plain link,
 * or null. `key` is "avatar:<userId>" or "post:<postId>".
 */
export async function loadStoredImage(key: string, column: string | null | undefined): Promise<string | null> {
  if (!column) return null;
  if (!column.startsWith(STORED)) return column;
  const row = await rawPrisma.storedImage.findUnique({ where: { id: key }, select: { data: true } });
  // Pictures saved before uploads were cleaned still carry where they were taken.
  return row?.data ? stripDataUrlMetadata(row.data) : null;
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
