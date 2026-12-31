import Link from 'next/link';
import React from 'react';

/** Supports **bold** and [text](url) in the SEO copy. */
export function Rich({ text }: { text: string }) {
  const parts = text.split(/(\*\*[^*]+\*\*|\[[^\]]+\]\([^)]+\))/g);
  return (
    <>
      {parts.map((part, i) => {
        if (part.startsWith('**') && part.endsWith('**')) {
          return <strong key={i}><Rich text={part.slice(2, -2)} /></strong>;
        }
        const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(part);
        if (link) return <SeoLink key={i} href={link[2]}>{link[1]}</SeoLink>;
        return <React.Fragment key={i}>{part}</React.Fragment>;
      })}
    </>
  );
}

export function SeoLink({ href, children, className }: { href: string; children: React.ReactNode; className?: string }) {
  if (href.startsWith('/')) return <Link href={href} prefetch={false} className={className}>{children}</Link>;
  return <a href={href} className={className}>{children}</a>;
}
