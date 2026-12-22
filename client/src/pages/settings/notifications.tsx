import Head from 'next/head';
import { useRouter } from 'next/router';
import { useEffect } from 'react';
import { Layout } from '@/components/layout/Layout';
import { NotificationSettings } from '@/features/growth/NotificationSettings';
import { CallSettings } from '@/components/calls/CallSettings';

export default function NotificationSettingsPage() {
  const router = useRouter();
  useEffect(() => { if (!localStorage.getItem('token')) router.replace('/auth/login'); }, [router]);

  return (
    <Layout title="Notifications">
      <Head><title>Notifications - Be With Me</title></Head>
      <div className="mx-auto max-w-[630px] px-4 pt-1">
        <NotificationSettings />
        <div className="mt-6 border-t border-hairline"><CallSettings /></div>
      </div>
    </Layout>
  );
}
