import type { Stream } from '@prisma/client';
import { prisma } from '../utils/prisma';
import { logger } from '../utils/logger';
import { completeMuxStream, disableMuxStream, isMuxConfigured } from './streaming/mux';
import { deleteRoom, isLivekitConfigured, stopEgress } from './streaming/livekit';
import { closeSuite } from './suite/guests';
import { rollRecurringShow } from './recurrence';

type Output = Pick<Stream, 'id' | 'muxStreamId' | 'livekitEgressId' | 'livekitRoomName'>;

/** Nothing more goes out: Mux refuses the picture, and the camera room is closed. */
export async function stopOutput(show: Output): Promise<void> {
  // Complete (adds EXT-X-ENDLIST), then disable.
  if (show.muxStreamId && isMuxConfigured()) {
    await completeMuxStream(show.muxStreamId).catch(() => {});
    await disableMuxStream(show.muxStreamId).catch((err) => logger.warn(`Stream ${show.id}: Mux not turned off: ${err?.message || err}`));
  }
  // Closing the room disconnects any guests.
  await closeSuite(show.id, { disconnect: false }).catch((err) => logger.warn(`Stream ${show.id}: suite not closed: ${err?.message || err}`));
  if (show.livekitEgressId && isLivekitConfigured()) await stopEgress(show.livekitEgressId).catch(() => {});
  if (show.livekitRoomName && isLivekitConfigured()) await deleteRoom(show.livekitRoomName).catch(() => {});
}

export async function endShow(show: Output & Pick<Stream, 'creatorId'>): Promise<Stream> {
  await stopOutput(show);
  await prisma.heldShow.updateMany({ where: { streamId: show.id }, data: { closed: false } }); // over: its key is not opened again
  const stream = await prisma.stream.update({
    where: { id: show.id },
    data: { status: 'ENDED', endedAt: new Date() },
  });
  await prisma.creatorProfile.update({ where: { id: show.creatorId }, data: { isLive: false } });
  // Standing weekly show → schedule next week's instance, RSVPs carried
  rollRecurringShow(show.id).catch(() => {});
  logger.info(`Stream ${show.id}: ended`);
  return stream;
}
