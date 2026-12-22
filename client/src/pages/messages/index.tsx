import Head from 'next/head';
import { MessagesInboxPanel } from '@/components/messages/MessagesInboxPanel';
import { StreakBanner } from '@/components/ui/StreakBanner';

/** The Messages tab. It draws its own header, so it does not use Layout. */
export default function MessagesInbox() {
  return (
    <>
      <Head><title>Messages - Be With Me</title></Head>
      <StreakBanner />
      <MessagesInboxPanel />
    </>
  );
}
