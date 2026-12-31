import { useEffect, useState } from 'react';
import { SEO_PAGES, SIGNUP_URL } from '@/lib/seo';
import { SeoHead } from './SeoHead';
import { Rich, SeoLink } from './rich';
import styles from './seo.module.css';

function Join() {
  const [signedIn, setSignedIn] = useState(false);
  useEffect(() => {
    try { setSignedIn(Boolean(localStorage.getItem('token'))); } catch { /* storage unavailable */ }
  }, []);
  return (
    <div className={styles.join}>
      <SeoLink className={styles.cta} href={signedIn ? '/become-creator' : SIGNUP_URL}>
        {signedIn ? 'Set up your creator page' : 'Create your free creator account'}
      </SeoLink>
      <p className={styles.small}>Free to join. For people 18 and over. No follower minimum.</p>
    </div>
  );
}

export function GuidePage({ path }: { path: string }) {
  const page = SEO_PAGES[path];
  return (
    <div className={styles.guide}>
      <SeoHead path={path} />
      <main>
        <article>
          <nav className={styles.crumbs} aria-label="Breadcrumb">
            <SeoLink href="/">Be With Me</SeoLink> <span aria-hidden="true">/</span> <span>{page.short}</span>
          </nav>
          <h1>{page.h1}</h1>
          <p className={styles.small}>By Be With Me · Updated December 30, 2026</p>
          <p className={styles.lead}><Rich text={page.opening} /></p>
          {page.blocks.map((b, i) => {
            switch (b.t) {
              case 'cta': return <Join key={i} />;
              case 'h2': return <h2 key={i}><Rich text={b.x} /></h2>;
              case 'h3': return <h3 key={i}><Rich text={b.x} /></h3>;
              case 'p': return <p key={i}><Rich text={b.x} /></p>;
              case 'quote': return <blockquote key={i}><Rich text={b.x} /></blockquote>;
              case 'ul': return <ul key={i}>{b.items.map((x, j) => <li key={j}><Rich text={x} /></li>)}</ul>;
              case 'ol': return <ol key={i}>{b.items.map((x, j) => <li key={j}><Rich text={x} /></li>)}</ol>;
              case 'table': return (
                <div className={styles.tableWrap} key={i} role="region" aria-label={b.head.join(', ')} tabIndex={0}>
                  <table>
                    <thead><tr>{b.head.map((h) => <th scope="col" key={h}>{h}</th>)}</tr></thead>
                    <tbody>{b.rows.map((r, j) => <tr key={j}>{r.map((c, k) => <td key={k} data-label={b.head[k]}><Rich text={c} /></td>)}</tr>)}</tbody>
                  </table>
                </div>
              );
            }
          })}
          <h2 id="faq">Frequently asked questions</h2>
          {page.faq.map((f) => (
            <section key={f.q}>
              <h3>{f.q}</h3>
              <p><Rich text={f.a} /></p>
            </section>
          ))}
          <h2>Start on Be With Me</h2>
          <Join />
          <nav aria-label="Related pages">
            <h2>Related pages</h2>
            <ul>{page.related.map(([href, label]) => <li key={href}><SeoLink href={href}>{label}</SeoLink></li>)}</ul>
          </nav>
          {page.sources && (
            <section className={styles.small}>
              <h2>Official sources</h2>
              <p>Checked December 30, 2026. Be With Me is not affiliated with TikTok, YouTube or Twitch.</p>
              <ul>{page.sources.map(([label, href]) => <li key={href}><SeoLink href={href}>{label}</SeoLink></li>)}</ul>
            </section>
          )}
          <footer>
            <SeoLink href="/">Home</SeoLink>
            <SeoLink href="/support">Support</SeoLink>
            <SeoLink href="/terms">Terms</SeoLink>
            <SeoLink href="/privacy">Privacy</SeoLink>
          </footer>
        </article>
      </main>
    </div>
  );
}
