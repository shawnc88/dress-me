import {
  AccessToken,
  EgressClient,
  EgressStatus,
  ParticipantInfo_State,
  RoomServiceClient,
  StreamOutput,
  StreamProtocol,
  TrackSource,
  TwirpError,
  type EgressInfo,
} from 'livekit-server-sdk';
import {
  AudioCodec,
  EncodingOptions,
  ParticipantInfo_Kind,
  TrackType,
  VideoCodec,
} from '@livekit/protocol';
import { env } from '../../config/env';
import { logger } from '../../utils/logger';

// ─── Helpers ──────────────────────────────────────────────────────

function getLivekitHost(): string {
  // Convert wss:// to https:// for REST API calls
  const wsUrl = env.LIVEKIT_WS_URL!;
  return wsUrl.replace('wss://', 'https://').replace('ws://', 'http://');
}

function getRoomService(): RoomServiceClient {
  return new RoomServiceClient(
    getLivekitHost(),
    env.LIVEKIT_API_KEY,
    env.LIVEKIT_API_SECRET,
  );
}

function getEgressClient(): EgressClient {
  return new EgressClient(
    getLivekitHost(),
    env.LIVEKIT_API_KEY,
    env.LIVEKIT_API_SECRET,
  );
}

// ─── Public API ───────────────────────────────────────────────────

export function isLivekitConfigured(): boolean {
  return !!(env.LIVEKIT_API_KEY && env.LIVEKIT_API_SECRET && env.LIVEKIT_WS_URL);
}

/**
 * The creator's own token for their broadcast. They hear and see their guests,
 * and the layout page finds the host by this role.
 */
export async function generatePublisherToken(
  roomName: string,
  identity: string,
  name: string,
): Promise<string> {
  const token = new AccessToken(env.LIVEKIT_API_KEY, env.LIVEKIT_API_SECRET, {
    identity,
    name,
    ttl: 6 * 60 * 60, // 6 hours
    metadata: JSON.stringify({ role: 'host' }),
  });

  token.addGrant({
    room: roomName,
    roomJoin: true,
    canPublish: true,
    canPublishSources: [TrackSource.CAMERA, TrackSource.MICROPHONE],
    canPublishData: true,
    canSubscribe: true,
  });

  const jwt = await token.toJwt();
  logger.info(`LiveKit token generated for room "${roomName}", identity "${identity}"`);
  return jwt;
}

/**
 * A guest's token: camera and mic in this one broadcast, nothing else. It only
 * has to live long enough to connect; LiveKit renews it while they stay.
 */
export async function generateGuestToken(roomName: string, identity: string, name: string): Promise<string> {
  const token = new AccessToken(env.LIVEKIT_API_KEY, env.LIVEKIT_API_SECRET, {
    identity,
    name,
    ttl: 10 * 60,
    metadata: JSON.stringify({ role: 'selected_guest' }),
  });
  token.addGrant({
    room: roomName,
    roomJoin: true,
    canPublish: true,
    canPublishSources: [TrackSource.CAMERA, TrackSource.MICROPHONE],
    canPublishData: false,
    canSubscribe: true,
  });
  return token.toJwt();
}

const notThere = (err: unknown) => err instanceof TwirpError && (err.status === 404 || err.code === 'not_found');

/**
 * User ids connected to a broadcast right now, never the recorder. Null when
 * LiveKit could not say: callers must then leave everything as it is.
 */
export async function peopleInRoom(roomName: string): Promise<string[] | null> {
  try {
    const all = await getRoomService().listParticipants(roomName);
    return all
      .filter((p) => p.kind === ParticipantInfo_Kind.STANDARD && !p.permission?.recorder && !p.permission?.hidden && p.state !== ParticipantInfo_State.DISCONNECTED)
      .map((p) => p.identity);
  } catch (err: any) {
    if (notThere(err)) return [];
    logger.warn(`LiveKit room "${roomName}": could not list people: ${err?.message || err}`);
    return null;
  }
}

export interface HostCamera {
  connected: boolean;
  /** `muted` is both their own switch and a phone that took the camera away: LiveKit cannot tell which. */
  camera: 'on' | 'muted' | 'none';
  /** When they last connected, ms. */
  joinedAt: number;
}

/** The host's own camera in a broadcast, never a guest's. Null when LiveKit could not say. */
export async function hostCamera(roomName: string, hostId: string): Promise<HostCamera | null> {
  try {
    const host = (await getRoomService().listParticipants(roomName))
      .find((p) => p.identity === hostId && p.state !== ParticipantInfo_State.DISCONNECTED);
    const tracks = host?.tracks.filter((t) => t.type === TrackType.VIDEO) ?? [];
    return {
      connected: !!host,
      camera: tracks.some((t) => !t.muted) ? 'on' : tracks.length ? 'muted' : 'none',
      joinedAt: host ? Number(host.joinedAtMs) || Number(host.joinedAt) * 1000 : 0,
    };
  } catch (err: any) {
    if (notThere(err)) return { connected: false, camera: 'none', joinedAt: 0 };
    logger.warn(`LiveKit room "${roomName}": could not look for the host's camera: ${err?.message || err}`);
    return null;
  }
}

/**
 * LiveKit closes a room 20 seconds after the last person leaves, which stops
 * the recorder and with it the show. A host who lost their signal gets longer.
 */
export async function keepRoomOpen(roomName: string): Promise<void> {
  await getRoomService().createRoom({ name: roomName, emptyTimeout: 5 * 60, departureTimeout: 3 * 60 })
    .catch((err: any) => logger.warn(`LiveKit room "${roomName}": could not keep it open longer: ${err?.message || err}`));
}

/** Is the room being sent out to viewers? Null when LiveKit could not say. */
export async function recorderState(roomName: string): Promise<'sending' | 'starting' | 'none' | null> {
  try {
    const running = await getEgressClient().listEgress({ roomName, active: true });
    if (running.some((e) => e.status === EgressStatus.EGRESS_ACTIVE)) return 'sending';
    return running.length ? 'starting' : 'none'; // or stopping: either way, not the moment for a second one
  } catch (err: any) {
    logger.warn(`LiveKit room "${roomName}": could not ask about the recorder: ${err?.message || err}`);
    return null;
  }
}

/**
 * Disconnect one person and end every pass they hold. LiveKit gives each guest
 * a renewed pass as they join, so the cut-off is this second: without it a pass
 * under a minute old would still open the door. A later invite makes a newer
 * pass, which works. LiveKit Cloud only; elsewhere the guest sweep does it.
 * Already gone counts as done; false means try again.
 */
export async function removeFromRoom(roomName: string, identity: string): Promise<boolean> {
  try {
    await getRoomService().removeParticipant(roomName, identity, { revokeTokenTs: BigInt(Math.floor(Date.now() / 1000)) });
    return true;
  } catch (err: any) {
    if (notThere(err)) return true;
    logger.warn(`LiveKit room "${roomName}": could not remove ${identity}: ${err?.message || err}`);
    return false;
  }
}

// ─── The broadcast's layout page ──────────────────────────────────
// client/src/pages/egress.tsx draws everyone on camera inside the middle of the
// picture, the part a phone shows. LiveKit's own grid would cut people in half.

const LAYOUT_PATH = '/egress';
const LAYOUT_MARK = 'bwm-broadcast-layout';

/** Whether new shows go out through our page. Only then can guests be seen. */
export const layoutPageOn = () => env.BROADCAST_LAYOUT.trim().toLowerCase() === 'page';

/** The page's address when it is up and ours; null means use the built-in grid. */
export async function findLayoutPage(): Promise<string | null> {
  if (!layoutPageOn()) return null;
  try {
    const page = new URL(LAYOUT_PATH, env.CLIENT_URL);
    // LiveKit's recorder opens it from outside, so a local address is no use.
    if (page.protocol !== 'https:') return null;
    const res = await fetch(page, { signal: AbortSignal.timeout(2000) });
    if (res.status === 200 && (await res.text()).includes(LAYOUT_MARK)) return res.url || page.href;
    logger.warn(`Broadcast layout page answered ${res.status} without our mark; using the built-in grid`);
  } catch (err: any) {
    logger.warn(`Broadcast layout page not reachable (${err?.message || err}); using the built-in grid`);
  }
  return null;
}

/** Whether the show on air now is drawn by our page. Throws if LiveKit can't say. */
export async function showsGuests(roomName: string): Promise<boolean> {
  const running = await getEgressClient().listEgress({ roomName, active: true });
  return running.some(
    (e) => e.request.case === 'roomComposite' && new URL(e.request.value.customBaseUrl || 'none:').pathname === LAYOUT_PATH,
  );
}

/** True when the recorder never got a picture going. False when unsure. */
export async function egressIsStuck(egressId: string): Promise<boolean> {
  try {
    const [info] = await getEgressClient().listEgress({ egressId });
    return !!info && [EgressStatus.EGRESS_STARTING, EgressStatus.EGRESS_FAILED, EgressStatus.EGRESS_ABORTED].includes(info.status);
  } catch {
    return false;
  }
}

/**
 * Start RTMP egress from a LiveKit room to a Mux RTMP endpoint.
 * Returns the egress ID for later stop/cleanup.
 */
export async function startRtmpEgress(
  roomName: string,
  rtmpUrl: string,
  streamKey: string,
  layoutPage: string | null = null,
): Promise<string> {
  const egress = getEgressClient();
  const fullRtmpUrl = `${rtmpUrl}/${streamKey}`;

  const output: StreamOutput = new StreamOutput({
    protocol: StreamProtocol.RTMP,
    urls: [fullRtmpUrl],
  });

  const info: EgressInfo = await egress.startRoomCompositeEgress(roomName, output, {
    layout: 'grid',
    ...(layoutPage ? { customBaseUrl: layoutPage } : {}),
    encodingOptions: new EncodingOptions({
      audioCodec: AudioCodec.AAC,
      audioBitrate: 128000,
      audioFrequency: 44100,
      videoCodec: VideoCodec.H264_MAIN,
      videoBitrate: 3000000,
      width: 1280,
      height: 720,
      framerate: 30,
    }),
  });

  const egressId = info.egressId;
  logger.info(`LiveKit RTMP egress started: ${egressId} for room "${roomName}", ${layoutPage ? 'our layout page' : 'built-in grid'}`);
  return egressId;
}

/**
 * Stop a running egress.
 */
export async function stopEgress(egressId: string): Promise<void> {
  const egress = getEgressClient();
  await egress.stopEgress(egressId);
  logger.info(`LiveKit egress stopped: ${egressId}`);
}

/**
 * Delete a LiveKit room and disconnect all participants.
 */
export async function deleteRoom(roomName: string): Promise<void> {
  const svc = getRoomService();
  await svc.deleteRoom(roomName);
  logger.info(`LiveKit room deleted: ${roomName}`);
}

/**
 * Check if a room has active participants publishing tracks.
 */
export async function hasActivePublisher(roomName: string): Promise<boolean> {
  const svc = getRoomService();
  const participants = await svc.listParticipants(roomName);
  return participants.some((p) => p.tracks.length > 0);
}

/**
 * Verify a room has a publisher with both audio AND video tracks.
 * Returns detailed info for logging/validation.
 */
export async function verifyPublisherTracks(roomName: string): Promise<{
  hasAudio: boolean;
  hasVideo: boolean;
  publisherIdentity: string | null;
  trackCount: number;
}> {
  const svc = getRoomService();
  const participants = await svc.listParticipants(roomName);

  let hasAudio = false;
  let hasVideo = false;
  let publisherIdentity: string | null = null;
  let trackCount = 0;

  for (const p of participants) {
    if (p.tracks.length > 0) {
      publisherIdentity = p.identity;
      trackCount = p.tracks.length;
      for (const t of p.tracks) {
        if (t.type === TrackType.AUDIO) hasAudio = true;
        if (t.type === TrackType.VIDEO) hasVideo = true;
      }
    }
  }

  logger.info(`Room "${roomName}" track verify: publisher=${publisherIdentity}, audio=${hasAudio}, video=${hasVideo}, tracks=${trackCount}`);
  return { hasAudio, hasVideo, publisherIdentity, trackCount };
}

/**
 * Wait for a publisher to have active tracks in the room, then return true.
 * Returns false if timeout reached (default 30 seconds).
 */
export async function waitForPublisher(roomName: string, timeoutMs = 30000): Promise<boolean> {
  const start = Date.now();
  let attempt = 0;
  while (Date.now() - start < timeoutMs) {
    attempt++;
    try {
      const svc = getRoomService();
      const participants = await svc.listParticipants(roomName);
      const totalTracks = participants.reduce((sum, p) => sum + p.tracks.length, 0);
      logger.info(`Room "${roomName}" poll #${attempt}: ${participants.length} participants, ${totalTracks} tracks`);

      if (totalTracks > 0) {
        logger.info(`Room "${roomName}": publisher with ${totalTracks} tracks detected after ${attempt} polls`);
        return true;
      }
    } catch (err: any) {
      logger.debug(`Room "${roomName}" poll #${attempt} error: ${err.message}`);
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  logger.warn(`Room "${roomName}": timed out waiting for publisher tracks after ${attempt} polls`);
  return false;
}

// ─── Person-to-person calls ───────────────────────────────────────

/** A two-person room. Closes a minute after the last person leaves. */
export async function createCallRoom(roomName: string): Promise<void> {
  await getRoomService().createRoom({ name: roomName, emptyTimeout: 60, maxParticipants: 2 });
}

/**
 * Token for one side of a call: publish and subscribe, this room only. Without
 * `camera` LiveKit itself takes nothing from them but the microphone.
 */
export async function generateCallToken(roomName: string, identity: string, name: string, camera = true): Promise<string> {
  const token = new AccessToken(env.LIVEKIT_API_KEY, env.LIVEKIT_API_SECRET, {
    identity,
    name,
    ttl: 4 * 60 * 60,
  });
  token.addGrant({
    room: roomName, roomJoin: true, canPublish: true, canPublishData: true, canSubscribe: true,
    ...(camera ? {} : { canPublishSources: [TrackSource.MICROPHONE] }),
  });
  return token.toJwt();
}

/** Is anything but sound being sent in this call? Null when LiveKit could not say. */
export async function callHasCamera(roomName: string): Promise<boolean | null> {
  try {
    const people = await getRoomService().listParticipants(roomName);
    return people.some((p) => p.tracks.some((t) => t.type === TrackType.VIDEO));
  } catch (err: any) {
    if (notThere(err)) return false;
    logger.warn(`LiveKit room "${roomName}": could not look for a camera: ${err?.message || err}`);
    return null;
  }
}

/** From now on, only the microphone from someone who is in a call. False when it did not take. */
export async function allowMicOnly(roomName: string, identity: string): Promise<boolean> {
  try {
    await getRoomService().updateParticipant(roomName, identity, {
      permission: { canPublish: true, canPublishData: true, canSubscribe: true, canPublishSources: [TrackSource.MICROPHONE] },
    });
    return true;
  } catch (err: any) {
    logger.warn(`LiveKit room "${roomName}": could not keep the camera of ${identity} off: ${err?.message || err}`);
    return false;
  }
}

/** How many people are in the room right now. A missing room counts as zero. */
export async function countRoomParticipants(roomName: string): Promise<number> {
  try {
    const people = await getRoomService().listParticipants(roomName);
    return people.length;
  } catch {
    return 0;
  }
}
