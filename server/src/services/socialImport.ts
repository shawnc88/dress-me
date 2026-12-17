import { prisma } from '../utils/prisma';
import { logger } from '../utils/logger';

/**
 * Pulls a creator's newest YouTube uploads onto their Be With Me profile,
 * using YouTube's public channel feed (no API key, no sign-in). We keep the
 * title, thumbnail and link only; the video itself stays on YouTube.
 */

const UA = 'Mozilla/5.0 (compatible; BeWithMeBot/1.0; +https://bewithme.live)';
const KEEP_PER_CREATOR = 12;

async function fetchText(url: string): Promise<string | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 10_000);
  try {
    const res = await fetch(url, { headers: { 'User-Agent': UA, 'Accept-Language': 'en' }, signal: ctrl.signal });
    return res.ok ? await res.text() : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** "@chefdana" handle -> "UC…" channel id, read off the public channel page. */
async function resolveYouTubeChannelId(handle: string): Promise<string | null> {
  if (/^UC[A-Za-z0-9_-]{22}$/.test(handle)) return handle;
  const html = await fetchText(`https://www.youtube.com/@${encodeURIComponent(handle)}`);
  return html?.match(/channel_id=(UC[A-Za-z0-9_-]{22})/)?.[1] ?? null;
}

function decodeXml(s: string): string {
  return s
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, '&');
}

interface FeedVideo { id: string; title: string; publishedAt: Date }

function parseFeed(xml: string): FeedVideo[] {
  const out: FeedVideo[] = [];
  for (const entry of xml.split('<entry>').slice(1)) {
    const id = entry.match(/<yt:videoId>([A-Za-z0-9_-]{6,20})<\/yt:videoId>/)?.[1];
    const title = entry.match(/<title>([\s\S]*?)<\/title>/)?.[1];
    const published = entry.match(/<published>([^<]+)<\/published>/)?.[1];
    const at = published ? new Date(published) : null;
    if (id && title && at && !Number.isNaN(at.getTime())) {
      out.push({ id, title: decodeXml(title).slice(0, 200), publishedAt: at });
    }
  }
  return out;
}

/** Import one creator's latest uploads. Returns how many videos are now stored for them. */
export async function importYouTubeFor(creatorId: string, handle: string): Promise<number> {
  const channelId = await resolveYouTubeChannelId(handle);
  if (!channelId) {
    logger.info(`socialImport: no YouTube channel found for @${handle}`);
    return 0;
  }
  const xml = await fetchText(`https://www.youtube.com/feeds/videos.xml?channel_id=${channelId}`);
  if (!xml) return 0;
  const videos = parseFeed(xml).slice(0, KEEP_PER_CREATOR);

  for (const v of videos) {
    const data = {
      creatorId,
      url: `https://www.youtube.com/watch?v=${v.id}`,
      title: v.title,
      thumbnailUrl: `https://i.ytimg.com/vi/${v.id}/hqdefault.jpg`,
      publishedAt: v.publishedAt,
    };
    await prisma.externalPost.upsert({
      where: { platform_externalId: { platform: 'youtube', externalId: v.id } },
      // A video belongs to whoever linked the channel first; never reassign it.
      update: { title: data.title },
      create: { platform: 'youtube', externalId: v.id, ...data },
    });
  }
  return prisma.externalPost.count({ where: { creatorId, platform: 'youtube' } });
}

/** Forget a creator's imported videos (they removed or changed their handle). */
export async function clearImported(creatorId: string, platform: string): Promise<void> {
  await prisma.externalPost.deleteMany({ where: { creatorId, platform } });
}

/** Periodic sweep: every creator with a YouTube handle, one at a time. */
export async function sweepSocialImports(): Promise<void> {
  const creators = await prisma.creatorProfile.findMany({
    where: { isOnboarded: true, NOT: { socialLinks: { equals: null as any } } },
    select: { id: true, socialLinks: true },
  });
  let imported = 0;
  for (const c of creators) {
    const handle = (c.socialLinks as Record<string, string> | null)?.youtube;
    if (!handle) continue;
    try {
      await importYouTubeFor(c.id, handle);
      imported++;
    } catch (err: any) {
      logger.error(`socialImport: ${c.id} failed: ${err.message}`);
    }
  }
  if (imported > 0) logger.info(`socialImport: refreshed ${imported} YouTube channel(s)`);
}

// ─── Paste-a-link import ────────────────────────────────────────
// A creator pastes one post URL from Instagram, TikTok or YouTube. Works
// without any platform sign-in: TikTok and YouTube give us a title and
// thumbnail publicly; Instagram does not, so those show as a labelled tile.

export interface PastedLink {
  platform: 'instagram' | 'tiktok' | 'youtube';
  externalId: string;
  url: string;
  title: string;
  thumbnailUrl: string | null;
}

/** Returns null for anything that is not a post on one of the three platforms. */
export async function resolvePastedLink(raw: string): Promise<PastedLink | null> {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  const host = u.hostname.toLowerCase().replace(/^(www|m|vm|vt)\./, '');
  const path = u.pathname.replace(/\/+$/, '');

  if (host === 'youtube.com' || host === 'youtu.be') {
    const id =
      host === 'youtu.be'
        ? path.slice(1)
        : u.searchParams.get('v') || path.match(/^\/(?:shorts|live|embed)\/([A-Za-z0-9_-]+)/)?.[1] || '';
    if (!/^[A-Za-z0-9_-]{6,20}$/.test(id)) return null;
    const url = `https://www.youtube.com/watch?v=${id}`;
    const oembed = await fetchText(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(url)}`);
    let title = 'YouTube video';
    try { title = String(JSON.parse(oembed || '{}').title || title).slice(0, 200); } catch { /* keep default */ }
    return { platform: 'youtube', externalId: id, url, title, thumbnailUrl: `https://i.ytimg.com/vi/${id}/hqdefault.jpg` };
  }

  if (host === 'tiktok.com') {
    if (path.length < 2) return null;
    const url = `https://www.tiktok.com${path}`;
    const oembed = await fetchText(`https://www.tiktok.com/oembed?url=${encodeURIComponent(url)}`);
    let title = 'TikTok video';
    let thumbnailUrl: string | null = null;
    try {
      const j = JSON.parse(oembed || '{}');
      if (j.title) title = String(j.title).slice(0, 200);
      if (typeof j.thumbnail_url === 'string' && j.thumbnail_url.startsWith('https://')) thumbnailUrl = j.thumbnail_url;
    } catch { /* keep defaults */ }
    return { platform: 'tiktok', externalId: path.slice(0, 180), url, title, thumbnailUrl };
  }

  if (host === 'instagram.com') {
    const m = path.match(/^\/(?:[A-Za-z0-9._]+\/)?(p|reel|reels|tv)\/([A-Za-z0-9_-]{5,40})/);
    if (!m) return null;
    const kind = m[1] === 'p' ? 'p' : 'reel';
    return {
      platform: 'instagram',
      externalId: m[2],
      url: `https://www.instagram.com/${kind}/${m[2]}/`,
      title: kind === 'p' ? 'Instagram post' : 'Instagram reel',
      thumbnailUrl: null,
    };
  }
  return null;
}
