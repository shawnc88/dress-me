import type { Prisma } from '@prisma/client';
import { prisma } from '../utils/prisma';
import { logger } from '../utils/logger';
import { endShow } from './endShow';
import { ringUser } from './pushNotifications';
import { broadcastRoom } from './suite/guests';
import { findLayoutPage, hostCamera, isLivekitConfigured, recorderState, startRtmpEgress, stopEgress, type HostCamera } from './streaming/livekit';
import { MUX_RTMP_URL } from './streaming/mux';

// A host's camera can stop without them knowing, and the recorder then keeps
// sending an empty picture, so Mux never says the show is over. We ask LiveKit
// ourselves: no webhook is needed. Shows from streaming software never had a
// recorder (livekitEgressId) and are left to Mux.

/** No camera picture from the host for this long ends the show. */
export const CAMERA_LIMIT_MS = 2 * 60_000;
/** How often every show on air is looked at. */
export const CAMERA_CHECK_MS = 10_000;
/** Not looked at for longer than this (a restart, LiveKit down): we don't know, so the count starts again. */
const UNWATCHED_MS = 45_000;
/** Changing camera takes the picture away for a moment. Look twice before calling it a drop. */
const LOOK_AGAIN_MS = 3000;
/** Back in the room this recently, their camera is still starting. */
const JUST_BACK_MS = 20_000;
/** A host who keeps joining without a picture does not hold a show open past this. */
const HARD_LIMIT_MS = CAMERA_LIMIT_MS + 60_000;
/** The host is there with their camera on, but no recorder will run: our fault, so they get longer. */
export const RECORDER_LIMIT_MS = 5 * 60_000;
/** This long without their screen saying it has told them: they are out of the app, so their phone rings, once. */
const TELL_AFTER_MS = 15_000;
/** One server ends the show; if it stops half way, another may after this. */
const ENDING_MS = 60_000;

const wanted = {
  id: true, status: true, creatorId: true, muxStreamId: true, muxStreamKey: true, livekitEgressId: true, livekitRoomName: true,
  cameraOff: true, cameraGoneAt: true, cameraCheckedAt: true, cameraToldAt: true, recorderDownAt: true,
  creator: { select: { userId: true } },
} satisfies Prisma.StreamSelect;
type Show = Prisma.StreamGetPayload<{ select: typeof wanted }>;

const onAir = { status: 'LIVE', livekitEgressId: { not: null } } satisfies Prisma.StreamWhereInput;

/** Has the picture stopped without the host meaning it to? */
export function pictureGone(seen: HostCamera, off: boolean | null): boolean {
  if (!seen.connected) return true;
  if (seen.camera === 'on' || off) return false;
  // An app too old to tell us about its camera switch gets the benefit of the doubt.
  return seen.camera === 'none' || off === false;
}

export interface Clock { now: () => number; wait: (ms: number) => Promise<void> }
const real: Clock = { now: () => Date.now(), wait: (ms) => new Promise((r) => setTimeout(r, ms)) };

async function look(show: Show, clock: Clock): Promise<void> {
  const host = show.creator.userId;
  const room = broadcastRoom(show);
  const firstSeen = clock.now();
  let seen = await hostCamera(room, host);
  if (!seen) return; // LiveKit can't say. Nothing changes, and this time is not counted.

  if (pictureGone(seen, show.cameraOff) && !show.cameraGoneAt) {
    await clock.wait(LOOK_AGAIN_MS);
    seen = await hostCamera(room, host);
    const fresh = await prisma.stream.findUnique({ where: { id: show.id }, select: { cameraOff: true } });
    if (!seen || !fresh || !pictureGone(seen, fresh.cameraOff)) return;
    const { count } = await prisma.stream.updateMany({
      where: { id: show.id, ...onAir, cameraGoneAt: null },
      data: { cameraGoneAt: new Date(firstSeen), cameraCheckedAt: new Date(clock.now()) },
    });
    if (count) logger.info(`Stream ${show.id}: no picture from the host (${seen.connected ? 'still connected' : 'not connected'})`);
    return;
  }

  if (!pictureGone(seen, show.cameraOff)) return checkRecorder(show, clock);

  const now = clock.now();
  if (beingEnded(show, now)) return;
  // Not looked at for a while, or until now it was the recorder and not the host: count from here.
  const fresh = unwatched(show, now) || !!show.recorderDownAt;
  const gone = fresh ? 0 : now - show.cameraGoneAt!.getTime();
  const justBack = seen.connected && now - seen.joinedAt < JUST_BACK_MS && gone < HARD_LIMIT_MS;
  const over = gone >= CAMERA_LIMIT_MS && !justBack;
  const tell = !over && !show.cameraToldAt && gone >= TELL_AFTER_MS;

  // One server at a time: whoever moves the mark acts on it.
  const { count } = await prisma.stream.updateMany({
    where: { id: show.id, ...onAir, cameraGoneAt: show.cameraGoneAt, cameraCheckedAt: show.cameraCheckedAt },
    data: {
      cameraCheckedAt: new Date(over ? now + ENDING_MS : now),
      ...(fresh ? { cameraGoneAt: new Date(now) } : {}),
      ...(show.recorderDownAt ? { recorderDownAt: null, cameraToldAt: null } : {}),
      ...(tell ? { cameraToldAt: new Date(now) } : {}),
    },
  });
  if (!count) return;
  if (over) {
    logger.info(`Stream ${show.id}: no picture from the host for ${Math.round(gone / 1000)} s, ending it`);
    await endShow(show);
  } else if (tell) {
    await ringUser(host, {
      title: show.cameraOff ? 'You lost connection' : 'Your camera stopped',
      body: `Viewers can’t ${show.cameraOff ? 'hear' : 'see'} you. Open the app to carry on, or your show ends in less than 2 minutes.`,
      url: '/dashboard/go-live',
    }).catch((err) => logger.warn(`Stream ${show.id}: could not tell the host: ${err?.message || err}`));
  }
}

/** One server has taken on ending it, and is part way through. */
export function beingEnded(show: { cameraCheckedAt: Date | null }, now = Date.now()): boolean {
  return !!show.cameraCheckedAt && show.cameraCheckedAt.getTime() > now;
}
const unwatched = (show: Show, now: number) => now - (show.cameraCheckedAt?.getTime() ?? 0) > UNWATCHED_MS;

/** The host is fine. Is their picture going out? If not, start the recorder again, but not for ever. */
async function checkRecorder(show: Show, clock: Clock): Promise<void> {
  const room = broadcastRoom(show);
  let recorder = await recorderState(room);
  if (!recorder) return; // LiveKit can't say
  if (recorder === 'sending') {
    if (!show.cameraGoneAt) return;
    const { count } = await prisma.stream.updateMany({
      where: { id: show.id, cameraGoneAt: show.cameraGoneAt },
      data: { cameraGoneAt: null, cameraCheckedAt: null, cameraToldAt: null, recorderDownAt: null },
    });
    if (count) logger.info(`Stream ${show.id}: the picture is going out again`);
    return;
  }
  if (!show.cameraGoneAt) {
    // Nobody told us it stopped. Look twice: the show may be ending this second.
    const firstSeen = clock.now();
    await clock.wait(LOOK_AGAIN_MS);
    recorder = await recorderState(room);
    if (!recorder || recorder === 'sending') return;
    const { count } = await prisma.stream.updateMany({
      where: { id: show.id, ...onAir, cameraGoneAt: null },
      data: { cameraGoneAt: new Date(firstSeen), recorderDownAt: new Date(firstSeen), cameraCheckedAt: new Date(clock.now()) },
    });
    if (count) logger.warn(`Stream ${show.id}: the host is there but no recorder is running`);
    return;
  }

  const now = clock.now();
  if (beingEnded(show, now)) return;
  const fresh = unwatched(show, now) || !show.recorderDownAt;
  const down = fresh ? 0 : now - show.recorderDownAt!.getTime();
  const over = down >= RECORDER_LIMIT_MS;
  const { count } = await prisma.stream.updateMany({
    where: { id: show.id, ...onAir, cameraGoneAt: show.cameraGoneAt, cameraCheckedAt: show.cameraCheckedAt },
    data: { cameraCheckedAt: new Date(over ? now + ENDING_MS : now), ...(fresh ? { recorderDownAt: new Date(now) } : {}) },
  });
  if (!count) return;
  if (over) {
    logger.error(`Stream ${show.id}: no recorder for ${Math.round(down / 1000)} s though the host is there, ending it`);
    await endShow(show);
  } else if (recorder === 'none') {
    await startRecorder(show, clock);
  }
}

const RESTARTING = 'restarting:';

/** The next look sees whether it really got going. */
async function startRecorder(show: Show, clock: Clock): Promise<void> {
  if (!show.muxStreamKey) return;
  const mark = show.livekitEgressId!;
  if (mark.startsWith(RESTARTING) && clock.now() - Number(mark.slice(RESTARTING.length)) < ENDING_MS) return;
  // Two recorders on one stream key would fight, so one server starts it.
  const claim = `${RESTARTING}${clock.now()}`;
  const { count } = await prisma.stream.updateMany({ where: { id: show.id, ...onAir, livekitEgressId: mark }, data: { livekitEgressId: claim } });
  if (!count) return;
  try {
    const next = await startRtmpEgress(broadcastRoom(show), MUX_RTMP_URL, show.muxStreamKey, await findLayoutPage());
    const { count: kept } = await prisma.stream.updateMany({ where: { id: show.id, ...onAir, livekitEgressId: claim }, data: { livekitEgressId: next } });
    if (!kept) await stopEgress(next).catch(() => {}); // ended meanwhile
  } catch (err: any) {
    logger.error(`Stream ${show.id}: the recorder did not start again: ${err?.message || err}`);
    await prisma.stream.updateMany({ where: { id: show.id, livekitEgressId: claim }, data: { livekitEgressId: mark } });
  }
}

/** Look at one show now, without waiting for the next round. */
export async function checkCamera(streamId: string, clock = real): Promise<void> {
  if (!isLivekitConfigured()) return;
  const show = await prisma.stream.findFirst({ where: { id: streamId, ...onAir }, select: wanted });
  if (show) await look(show, clock);
}

const looking = new Set<string>();
/** Each show on its own: one that LiveKit is slow about must not hold up the others' counts. */
export async function sweepCameras(clock = real): Promise<void> {
  if (!isLivekitConfigured()) return;
  const shows = await prisma.stream.findMany({ where: onAir, select: wanted });
  await Promise.all(shows.filter((show) => !looking.has(show.id)).map(async (show) => {
    looking.add(show.id);
    await look(show, clock)
      .catch((err) => logger.warn(`Camera check: show ${show.id}: ${err?.message || err}`))
      .finally(() => looking.delete(show.id));
  }));
}

/**
 * Mux stopped getting a picture. For a show from the app's own camera that can
 * be the recorder and not the host, so it is not the end: the count above
 * decides, and a host who is still there is sent out again. True when it is ours.
 */
export async function pictureStoppedAtMux(muxStreamId: string): Promise<boolean> {
  if (!isLivekitConfigured()) return false;
  const now = new Date();
  const show = await prisma.stream.findFirst({ where: { muxStreamId, ...onAir }, select: { id: true } });
  if (!show) return false;
  // Marked as gone, so that the next look either starts the recorder or counts.
  await prisma.stream.updateMany({ where: { id: show.id, ...onAir, cameraGoneAt: null }, data: { cameraGoneAt: now, cameraCheckedAt: now } });
  void checkCamera(show.id).catch(() => {});
  return true;
}

/** What the host's own screen says. Only their switch is believed; the rest is a reason to look now. `told`: the notice is in front of them. */
export async function hostSays(streamId: string, state: 'on' | 'off' | 'dropped', told = state === 'dropped'): Promise<void> {
  await prisma.stream.updateMany({
    where: { id: streamId },
    data: { cameraOff: state === 'off', cameraToldAt: told ? new Date() : null },
  });
  void checkCamera(streamId).catch((err) => logger.warn(`Camera check: show ${streamId}: ${err?.message || err}`));
}

export interface CameraNews {
  goneForMs: number;
  endsInMs: number;
  /** Their camera stopped, or they left with it already off, or the fault is ours and they are still there. */
  why: 'camera' | 'connection' | 'picture';
}

/** Why a show ended by itself, or null when someone ended it. The mark set by the server that ends it is still ahead of the end. */
export function endedByItself(
  show: { status: string; endedAt?: Date | null; cameraGoneAt?: Date | null; cameraCheckedAt?: Date | null; cameraOff?: boolean | null; recorderDownAt?: Date | null },
): CameraNews['why'] | null {
  if (show.status !== 'ENDED' && show.status !== 'ARCHIVED') return null;
  if (!show.cameraGoneAt || !show.cameraCheckedAt || !show.endedAt || show.cameraCheckedAt <= show.endedAt) return null;
  return show.recorderDownAt ? 'picture' : show.cameraOff ? 'connection' : 'camera';
}

/** For the screens: how long the picture has been gone, and how long is left. Lengths, so no clock has to agree. */
export function cameraNews(
  show: { status: string; cameraGoneAt?: Date | null; cameraOff?: boolean | null; recorderDownAt?: Date | null },
  now = Date.now(),
): CameraNews | null {
  if (show.status !== 'LIVE' || !show.cameraGoneAt) return null;
  const goneForMs = Math.max(0, now - show.cameraGoneAt.getTime());
  const left = show.recorderDownAt ? RECORDER_LIMIT_MS - (now - show.recorderDownAt.getTime()) : CAMERA_LIMIT_MS - goneForMs;
  return { goneForMs, endsInMs: Math.max(0, left), why: show.recorderDownAt ? 'picture' : show.cameraOff ? 'connection' : 'camera' };
}
