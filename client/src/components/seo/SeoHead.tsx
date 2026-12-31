import Head from 'next/head';
import { SEO_IMAGE, SEO_IMAGE_ALT, SEO_META } from '@/lib/seo';

export function SeoHead({ path }: { path: string }) {
  const m = SEO_META[path];
  if (!m) throw new Error('Missing SEO metadata for ' + path);
  return (
    <>
      <Head>
        <title>{m.title}</title>
        <meta name="description" content={m.description} />
        <link rel="canonical" href={m.canonical} />
        <meta name="robots" content="index, follow, max-image-preview:large" />
        <meta property="og:type" content={m.type} />
        <meta property="og:site_name" content="Be With Me" />
        <meta property="og:locale" content="en_US" />
        <meta property="og:title" content={m.title} />
        <meta property="og:description" content={m.description} />
        <meta property="og:url" content={m.canonical} />
        <meta property="og:image" content={SEO_IMAGE} />
        <meta property="og:image:type" content="image/png" />
        <meta property="og:image:width" content="1200" />
        <meta property="og:image:height" content="630" />
        <meta property="og:image:alt" content={SEO_IMAGE_ALT} />
        <meta name="twitter:card" content="summary_large_image" />
        <meta name="twitter:title" content={m.title} />
        <meta name="twitter:description" content={m.description} />
        <meta name="twitter:image" content={SEO_IMAGE} />
        <meta name="twitter:image:alt" content={SEO_IMAGE_ALT} />
      </Head>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(m.schema).replace(/</g, '\\u003c') }}
      />
    </>
  );
}

export function SeoCanonical({ path }: { path: string }) {
  return (
    <Head>
      <link rel="canonical" href={'https://bewithme.live' + path} />
    </Head>
  );
}
