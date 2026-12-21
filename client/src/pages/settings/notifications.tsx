import Head from 'next/head';
import { Layout } from '@/components/layout/Layout';
import { NotificationSettings } from '@/features/growth/NotificationSettings';
import { CallSettings } from '@/components/calls/CallSettings';

export default function NotificationSettingsPage() {
  return (
    <Layout>
      <Head>
        <title>Notification Settings - Be With Me</title>
      </Head>
      <div className="max-w-[630px] mx-auto px-4 py-8">
        <NotificationSettings />
        <CallSettings />
      </div>
    </Layout>
  );
}
