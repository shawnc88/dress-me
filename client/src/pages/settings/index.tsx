import Head from 'next/head';
import { useRouter } from 'next/router';
import { useEffect, useState } from 'react';
import { Layout } from '@/components/layout/Layout';
import { CallSettings } from '@/components/calls/CallSettings';
import { Row } from '@/components/ui/Row';
import { usePlus } from '@/lib/plus';
import { useAuthStore } from '@/store/authStore';

/** One list: everything about the account that isn't the profile itself. */
export default function Settings() {
  const router = useRouter();
  const user = useAuthStore((s) => s.user);
  const { plus, loading, plusPurchasable } = usePlus();
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!localStorage.getItem('token')) router.replace('/auth/login');
    else setReady(true);
  }, [router]);

  function logout() {
    // Full reset: clears token + snapshot, disconnects the shared socket.
    useAuthStore.getState().logout();
    router.push('/');
  }

  return (
    <Layout title="Settings">
      <Head><title>Settings - Be With Me</title></Head>
      {ready && (
        <div className="mx-auto max-w-[630px] px-4 pt-1">
          <Row title="Account" detail="Name, photo, delete account" value={user?.username ? `@${user.username}` : undefined} href="/profile" />
          <Row title="Notifications" detail="What you hear about, quiet hours" href="/settings/notifications" />
          <CallSettings />
          {/* Not listed where it can't be bought (iPhone before the product is live). */}
          {(plus || plusPurchasable) && <Row title="Plus" value={loading ? undefined : plus ? 'On' : 'Off'} href="/settings/plus" />}
          <Row title="Help" href="/support" />
          <Row title="Privacy" href="/privacy" />
          <Row title="Terms" href="/terms" />
          <Row title="Log out" onClick={logout} trailing={<span />} />
        </div>
      )}
    </Layout>
  );
}
