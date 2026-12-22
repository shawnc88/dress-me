import Head from 'next/head';
import { EmptyLine } from '@/components/ui/EmptyLine';

export default function NotFound() {
  return (
    <main className="mx-auto min-h-screen max-w-[430px] bg-ground px-4 pt-[26vh]">
      <Head><title>Page not found - Be With Me</title></Head>
      <EmptyLine title="This page isn't here." detail="The link may be old, or mistyped." action={{ label: 'Go to Home', href: '/', gold: true }} />
    </main>
  );
}
