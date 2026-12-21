import { prisma } from '../utils/prisma';
import { logger } from '../utils/logger';

/**
 * House channels that post on a schedule. Each clip has a publish time; the
 * sweep creates the reel once that time has passed. A clip is posted once
 * (matched by its video address), so the sweep is safe to run as often as we
 * like and after every restart.
 *
 * The clips are cut by us from free-licence stock video and music and served
 * from the site's own /house folder.
 */

const SITE = 'https://bewithme.live';

interface ScheduledClip {
  file: string; // under /house/<folder>/, without extension
  publishAt: string; // ISO time, UTC
  caption: string;
  hashtags: string[];
  duration: number;
}

interface HouseChannel {
  username: string;
  displayName: string;
  category: string;
  bio: string;
  folder: string;
  clips: ScheduledClip[];
}

const CHANNELS: HouseChannel[] = [
  {
    username: 'bwm.money',
    displayName: 'Money Moves',
    category: 'lifestyle',
    bio: 'Cars, cash, watches and city nights. A new clip every day from the Be With Me team.',
    folder: 'money',
    clips: [
      { file: 'mm01', publishAt: '2026-12-21T00:00:00Z', caption: 'Count it up 💵', hashtags: ['money', 'lifestyle'], duration: 8 },
      { file: 'mm03', publishAt: '2026-12-21T00:00:00Z', caption: 'Red means go 🔴', hashtags: ['cars', 'lifestyle'], duration: 8 },
      { file: 'mm04', publishAt: '2026-12-21T00:00:00Z', caption: 'Wheels up ✈️', hashtags: ['jet', 'lifestyle'], duration: 8 },
      { file: 'mm02', publishAt: '2026-12-22T17:00:00Z', caption: 'Night drive 🌃', hashtags: ['cars', 'nightdrive'], duration: 8 },
      { file: 'mm05', publishAt: '2026-12-23T17:00:00Z', caption: 'Time is money ⌚', hashtags: ['watches', 'lifestyle'], duration: 8 },
      { file: 'mm06', publishAt: '2026-12-24T17:00:00Z', caption: 'Harbor days ⚓', hashtags: ['yacht', 'lifestyle'], duration: 8 },
      { file: 'mm07', publishAt: '2026-12-25T17:00:00Z', caption: 'Stacks on stacks 💰', hashtags: ['money', 'lifestyle'], duration: 8 },
      { file: 'mm09', publishAt: '2026-12-26T17:00:00Z', caption: 'Sunset run 🌅', hashtags: ['cars', 'lifestyle'], duration: 8 },
      { file: 'mm08', publishAt: '2026-12-27T17:00:00Z', caption: 'Gold standard 🪙', hashtags: ['gold', 'lifestyle'], duration: 8 },
      { file: 'mm10', publishAt: '2026-12-28T17:00:00Z', caption: 'City never sleeps 🏙️', hashtags: ['city', 'lifestyle'], duration: 8 },
    ],
  },
];

let running = false;

async function ensureChannel(ch: HouseChannel): Promise<string> {
  let user = await prisma.user.findUnique({ where: { username: ch.username } });
  if (!user) {
    const bcrypt = (await import('bcryptjs')).default;
    user = await prisma.user.create({
      data: {
        username: ch.username,
        displayName: ch.displayName,
        email: `seed.${ch.username.replace(/\./g, '_')}@bewithme.live`,
        // Random throwaway password: nobody signs in to a house channel.
        passwordHash: await bcrypt.hash(`Seed!${Math.random().toString(36).slice(2)}${Date.now()}`, 12),
        role: 'CREATOR',
        isVerified: true,
        bio: ch.bio,
      },
    });
    logger.info(`[house] created channel @${ch.username}`);
  }
  let profile = await prisma.creatorProfile.findUnique({ where: { userId: user.id } });
  if (!profile) {
    profile = await prisma.creatorProfile.create({
      data: { userId: user.id, category: ch.category, isOnboarded: true },
    });
  }
  return profile.id;
}

export async function sweepHouseChannels(): Promise<void> {
  if (running) return;
  running = true;
  try {
    const now = Date.now();
    for (const ch of CHANNELS) {
      const due = ch.clips.filter((c) => new Date(c.publishAt).getTime() <= now);
      if (!due.length) continue;
      const creatorId = await ensureChannel(ch);
      for (const clip of due) {
        const videoUrl = `${SITE}/house/${ch.folder}/${clip.file}.mp4`;
        const existing = await prisma.reel.findFirst({ where: { creatorId, videoUrl }, select: { id: true } });
        if (existing) continue;
        await prisma.reel.create({
          data: {
            creatorId,
            videoUrl,
            thumbnailUrl: `${SITE}/house/${ch.folder}/${clip.file}.jpg`,
            caption: clip.caption,
            category: ch.category,
            hashtags: clip.hashtags,
            duration: clip.duration,
          },
        });
        logger.info(`[house] posted ${clip.file} to @${ch.username}`);
      }
    }
  } catch (err) {
    logger.error('[house] sweep failed', err);
  } finally {
    running = false;
  }
}
