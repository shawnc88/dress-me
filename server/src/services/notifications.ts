import { prisma } from '../utils/prisma';
import { sendPushToUser } from './pushNotifications';

export async function createNotification(params: {
  userId: string;
  type: string;
  title: string;
  body: string;
  data?: Record<string, any>;
  /** Where a tap on the push lands. Defaults to the home screen. */
  url?: string;
}) {
  const notification = await prisma.notification.create({
    data: {
      userId: params.userId,
      type: params.type,
      title: params.title,
      body: params.body,
      data: params.data || undefined,
    },
  });

  // Send browser push notification (non-blocking)
  sendPushToUser(params.userId, {
    title: params.title,
    body: params.body,
    icon: '/icon-192.png',
    url: params.url || '/',
  }).catch(() => {});

  // Realtime copy for anyone with the app open: the banner shows at once
  // instead of on its next poll. Lazy import avoids a cycle with index.ts.
  import('../index')
    .then(({ io }) => io.to(`user:${params.userId}`).emit('notification:new', notification))
    .catch(() => {});

  return notification;
}

export async function notifyNewFollower(userId: string, followerName: string) {
  return createNotification({
    userId,
    type: 'new_follower',
    title: 'New follower',
    body: `${followerName} started following you`,
    data: { followerName },
  });
}

/** "halo_takeover" reads "Halo takeover". */
function aGift(giftType: string): string {
  const words = giftType.replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export async function notifyGiftReceived(creatorUserId: string, senderName: string, giftType: string, threads: number) {
  return createNotification({
    userId: creatorUserId,
    type: 'gift_received',
    title: `${senderName} sent you a gift`,
    body: `${aGift(giftType)}, ${threads.toLocaleString('en-US')} ${threads === 1 ? 'thread' : 'threads'}`,
    data: { senderName, giftType, threads },
  });
}

export async function notifyStreamLive(followerId: string, creatorName: string, streamId: string) {
  return createNotification({
    userId: followerId,
    type: 'stream_live',
    title: `${creatorName} is live`,
    body: 'Tap to join the room.',
    data: { creatorName, streamId },
  });
}

export async function notifyComment(postOwnerId: string, commenterName: string, postId: string) {
  return createNotification({
    userId: postOwnerId,
    type: 'new_comment',
    title: 'New comment',
    body: `${commenterName} commented on your post`,
    data: { commenterName, postId },
  });
}

export async function notifyPostLike(postOwnerId: string, likerName: string, postId: string) {
  return createNotification({
    userId: postOwnerId,
    type: 'post_like',
    title: 'New like',
    body: `${likerName} liked your post`,
    data: { likerName, postId },
  });
}

export async function notifyReelLike(reelOwnerId: string, likerName: string, reelId: string) {
  return createNotification({
    userId: reelOwnerId,
    type: 'post_like',
    title: 'New like',
    body: `${likerName} liked your clip`,
    data: { likerName, reelId },
  });
}

export async function notifyReelComment(reelOwnerId: string, commenterName: string, reelId: string) {
  return createNotification({
    userId: reelOwnerId,
    type: 'new_comment',
    title: 'New comment',
    body: `${commenterName} commented on your clip`,
    data: { commenterName, reelId },
  });
}
