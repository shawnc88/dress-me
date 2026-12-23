import { Router, Request, Response } from 'express';
import express from 'express';
import Mux from '@mux/mux-node';
import { prisma } from '../utils/prisma';
import { env } from '../config/env';
import { logger } from '../utils/logger';
import { rollRecurringShow } from '../services/recurrence';
import { applyCreatorBoost } from './growth';
import { notifyCreatorLive } from '../services/smartPush';
import { sendModerationAlert } from '../services/email';
import { alertOwners } from '../services/ownerAlerts';
import { liveAlertData, SAME_LIVE_MS } from '../services/liveAlerts';
import { pictureStoppedAtMux } from '../services/cameraWatch';
import { admitShow, wasTurnedAway } from '../services/birthDate';

export const muxWebhookRouter = Router();

// Module-level Mux client — lazily instantiated once per process so we don't
// allocate a fresh SDK + HTTP agent on every incoming webhook.
let muxClient: Mux | null = null;
function getMux(): Mux {
  if (!muxClient) {
    muxClient = new Mux({
      tokenId: env.MUX_TOKEN_ID!,
      tokenSecret: env.MUX_TOKEN_SECRET!,
    });
  }
  return muxClient;
}

// IMPORTANT: raw body for signature verification — must NOT use express.json()
muxWebhookRouter.post(
  '/',
  express.raw({ type: 'application/json' }),
  async (req: Request, res: Response) => {
    const secret = env.MUX_WEBHOOK_SECRET;

    // Reject webhooks if signing secret is not configured
    if (!secret) {
      logger.error('MUX_WEBHOOK_SECRET not configured — rejecting webhook');
      return res.status(503).json({ error: 'Webhook verification not configured' });
    }

    try {
      const rawBody = req.body.toString('utf8');

      // Verify signature using Mux SDK (single module-level client)
      getMux().webhooks.verifySignature(rawBody, req.headers as Record<string, string>, secret);

      const event = JSON.parse(rawBody);
      await processEvent(event);

      res.status(200).json({ received: true });
    } catch (err: any) {
      logger.error('Mux webhook verification failed:', err.message);
      return res.status(401).json({ error: err?.message ?? 'Invalid signature' });
    }
  }
);

async function processEvent(event: any) {
  const eventId = event.id;
  const eventType = event.type;

  if (!eventId || !eventType) {
    logger.warn('Mux webhook missing id or type');
    return;
  }

  // Idempotency: dedupe by event ID — Mux may deliver duplicates
  try {
    await prisma.muxWebhookEvent.create({
      data: {
        eventId,
        eventType,
        payload: event,
      },
    });
  } catch (err: any) {
    // P2002 = unique constraint violation = duplicate event
    if (err.code === 'P2002') {
      logger.debug(`Duplicate Mux webhook event: ${eventId}`);
      return;
    }
    throw err;
  }

  logger.info(`Mux webhook: ${eventType} (${eventId})`);

  const data = event.data;

  switch (eventType) {
    case 'video.live_stream.active': {
      // Broadcast has started — update stream status to LIVE
      const muxStreamId = data?.id;
      if (muxStreamId) {
        // First, before anything is written: a show that is turned away keeps
        // its old end, is never live and alerts nobody.
        const admitted = await admitShow(muxStreamId, data.active_asset_id);
        if (admitted === 'away') break;
        // Back within the half hour is the same live going on: it has not
        // ended. Left in place, that old end would make a later message about
        // this live look like a new one.
        await prisma.stream.updateMany({
          where: { muxStreamId, endedAt: { gt: new Date(Date.now() - SAME_LIVE_MS) } },
          data: { endedAt: null },
        });
        // A camera show whose recorder was started again never stopped being live.
        const goingOn = await prisma.stream.count({ where: { muxStreamId, status: 'LIVE', livekitEgressId: { not: null }, startedAt: { not: null } } });
        await prisma.stream.updateMany({
          where: { muxStreamId },
          data: {
            status: 'LIVE',
            ...(admitted === 'start' && !goingOn ? { startedAt: new Date() } : {}),
          },
        });

        // They may have said they are under 18 while this was being written, too
        // late for their answer to find a live show. This ends it, and keeps its
        // recording back.
        if ((await admitShow(muxStreamId, data.active_asset_id)) === 'away') break;

        // Mark creator as live
        const stream = await prisma.stream.findFirst({
          where: { muxStreamId },
          select: {
            id: true,
            title: true,
            creatorId: true,
            creator: { select: { userId: true, user: { select: { displayName: true, username: true, avatarUrl: true } } } },
          },
        });
        if (stream) {
          await prisma.creatorProfile.update({
            where: { id: stream.creatorId },
            data: { isLive: true },
          }).catch((err) => logger.error(`Failed to set creator live: ${err.message}`));
        }

        logger.info(`Stream ${muxStreamId} is now ACTIVE (broadcasting) — status set to LIVE`);

        // Apply growth boosts for this creator
        if (stream) {
          applyCreatorBoost(stream.creatorId).catch((err) =>
            logger.error(`Failed to apply creator boost: ${err.message}`)
          );
          // Tell the creator's followers — this sender existed since launch
          // but nothing ever invoked it, so going live was silent.
          const creatorName =
            stream.creator?.user?.displayName || stream.creator?.user?.username || 'A creator you follow';
          notifyCreatorLive(stream.creatorId, creatorName, stream.title || '', stream.id).catch((err) =>
            logger.error(`Failed to notify followers of live: ${err.message}`)
          );
          // Tell the team too. A new creator has no followers, so the follower
          // push reaches nobody and their first live plays to an empty room.
          const watchUrl = `${env.CLIENT_URL || 'https://bewithme.live'}/stream/${stream.id}`;
          void sendModerationAlert(`LIVE NOW · ${creatorName}`, [
            `@${stream.creator?.user?.username ?? 'unknown'} just went live: ${stream.title || 'Live now'}`,
            `Join the room: ${watchUrl}`,
          ]);
          void alertOwners({
            type: 'owner_live',
            title: `${creatorName} is live now`,
            body: `${stream.title || 'Live now'}. Tap to go in and say hi.`,
            path: `/stream/${stream.id}`,
            action: 'Enter the room',
            aboutUserId: stream.creator?.userId,
            live: liveAlertData(
              stream,
              stream.creator && { userId: stream.creator.userId, ...stream.creator.user },
              creatorName,
            ),
          });
        }
      }
      break;
    }

    case 'video.live_stream.idle': {
      // Broadcast has stopped — update stream status to ENDED
      const muxStreamId = data?.id;
      if (muxStreamId) {
        if (await pictureStoppedAtMux(muxStreamId)) break;
        const updated = await prisma.stream.updateMany({
          where: { muxStreamId, status: 'LIVE' },
          data: {
            status: 'ENDED',
            endedAt: new Date(),
          },
        });

        if (updated.count > 0) {
          // Mark creator as not live
          const stream = await prisma.stream.findFirst({
            where: { muxStreamId },
            select: { id: true, creatorId: true },
          });
          if (stream) {
            await prisma.creatorProfile.update({
              where: { id: stream.creatorId },
              data: { isLive: false },
            }).catch((err) => logger.error(`Failed to update creator profile: ${err.message}`));
            // Standing weekly show → roll next week's instance, RSVPs carried
            rollRecurringShow(stream.id).catch(() => {});
          }
          logger.info(`Stream ${muxStreamId} is now IDLE (broadcast ended)`);
        } else {
          logger.debug(`Stream ${muxStreamId} idle event — no LIVE stream found to update`);
        }
      }
      break;
    }

    case 'video.asset.ready': {
      // Recording is ready — store replay URL
      // IMPORTANT: Only archive if stream is already ENDED, not if still LIVE!
      const assetId = data?.id;
      const playbackId = data?.playback_ids?.[0]?.id;
      const liveStreamId = data?.live_stream_id;

      if (liveStreamId && playbackId) {
        if (await wasTurnedAway(liveStreamId, assetId)) break;
        // Only set replay URL + archive for streams that are ENDED (not LIVE)
        const updated = await prisma.stream.updateMany({
          where: { muxStreamId: liveStreamId, status: 'ENDED' },
          data: {
            replayUrl: `https://stream.mux.com/${playbackId}.m3u8`,
            status: 'ARCHIVED',
          },
        });

        if (updated.count > 0) {
          logger.info(`Asset ${assetId} ready for stream ${liveStreamId}, replay available — archived`);
        } else {
          // Stream is still LIVE — just save the replay URL, don't change status
          await prisma.stream.updateMany({
            where: { muxStreamId: liveStreamId },
            data: {
              replayUrl: `https://stream.mux.com/${playbackId}.m3u8`,
            },
          });
          logger.info(`Asset ${assetId} ready for stream ${liveStreamId} — stream still active, saved replay URL only`);
        }
      }
      break;
    }

    default:
      logger.debug(`Unhandled Mux event: ${eventType}`);
  }
}
