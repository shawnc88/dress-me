import { prisma } from '../utils/prisma';
import { createNotification } from './notifications';

export type DirectMessageType = 'text' | 'call' | 'welcome' | 'welcome_creator';

const SENDER = { select: { id: true, username: true, displayName: true, avatarUrl: true } } as const;

/**
 * The one way a direct message gets written: the typed-message route, the
 * welcome message and call log lines all come through here, so each shows up
 * in the thread, the inbox and (unless `notify` is off) the bell and push.
 */
export async function sendDirectMessage(params: {
  senderId: string;
  recipientId: string;
  content: string;
  type?: DirectMessageType;
  /** Bell + push for the recipient. Call log lines send their own. */
  notify?: boolean;
}) {
  const { senderId, recipientId, content, type = 'text', notify = true } = params;
  const [id1, id2] = [senderId, recipientId].sort();

  // Conversation and message are written together, so a failed insert can
  // never leave an empty conversation behind.
  const { conv, message } = await prisma.$transaction(async (tx) => {
    const existing = await tx.conversation.findUnique({
      where: { user1Id_user2Id: { user1Id: id1, user2Id: id2 } },
    });
    const conv = existing
      ? await tx.conversation.update({
          where: { id: existing.id },
          data: { lastMessage: content, lastAt: new Date() },
        })
      : await tx.conversation.create({
          data: { user1Id: id1, user2Id: id2, lastMessage: content, lastAt: new Date() },
        });
    const message = await tx.directMessage.create({
      data: { conversationId: conv.id, senderId, content, type },
      include: { sender: SENDER },
    });
    return { conv, message };
  });

  if (notify) {
    createNotification({
      userId: recipientId,
      type: 'new_message',
      title: message.sender.displayName || message.sender.username || 'New message',
      body: content.length > 80 ? `${content.slice(0, 77)}…` : content,
      data: { conversationId: conv.id, senderId },
      url: `/messages/${conv.id}`,
    }).catch(() => {});
  }

  // Deliver to an open thread or inbox at once (clients still poll as a fallback).
  import('../index')
    .then(({ io }) => {
      io.to(`user:${recipientId}`).emit('dm:new', { conversationId: conv.id, message });
      // A call log line is written by the server, so the sender's own open
      // thread has to hear about it too.
      if (type === 'call') io.to(`user:${senderId}`).emit('dm:new', { conversationId: conv.id, message });
    })
    .catch(() => {});

  return { conv, message };
}
