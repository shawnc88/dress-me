/**
 * A creator shares a portrait card with her people's names and her next show on
 * it; they share it on because they are on it, and the link leads back here.
 * Drawn on a 1080x1920 canvas in the browser: what you see is the file you share.
 * The amount is off until she turns it on.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { SwitchRow } from '@/components/creator/ScheduleEditor';
import { CURRENCY } from '@/lib/currency';
import { creatorUsd } from '@/lib/money';
import { track } from '@/lib/analytics';
import { apiFetch } from '@/utils/api';

const W = 1080;
const H = 1920;

interface WallGifter { userId: string; username: string; displayName: string; avatarUrl: string | null; threads: number }
export interface Wall {
  week: { threads: number; fans: number };
  topGifters: WallGifter[];
  nextShow?: { id?: string; title?: string; scheduledFor?: string } | null;
}

/** Loads an avatar for canvas use. Cross-origin without CORS headers would
 *  taint the canvas and break toBlob, so a failed load draws a silhouette. */
function loadImage(url: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    const timer = setTimeout(() => resolve(null), 4000);
    img.onload = () => { clearTimeout(timer); resolve(img); };
    img.onerror = () => { clearTimeout(timer); resolve(null); };
    img.src = url;
  });
}

function showLabel(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const day = d.toLocaleDateString(undefined, { weekday: 'long' });
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }).replace(':00', '');
  return `${day} ${time}`;
}

/** This week's gifts. Null when nobody sent any, or before we know: then there is nothing to thank for. */
export function useGiftWeek(username: string | undefined): Wall | null {
  const [wall, setWall] = useState<Wall | null>(null);
  useEffect(() => {
    if (!username) return;
    let live = true;
    apiFetch<Wall>(`/api/creators/${encodeURIComponent(username)}/gift-wall`)
      .then((d) => { if (live && d?.week?.threads) setWall(d); })
      .catch(() => {});
    return () => { live = false; };
  }, [username]);
  return wall;
}

export default function ThankYouCard({ username, displayName, wall }: { username: string; displayName: string; wall: Wall }) {
  const [names, setNames] = useState(true);
  const [dollars, setDollars] = useState(false);
  const [nextShow, setNextShow] = useState(true);
  const [busy, setBusy] = useState<'' | 'share' | 'save'>('');
  const [note, setNote] = useState('');
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const faceRef = useRef<HTMLSpanElement>(null);

  const draw = useCallback(async () => {
    const canvas = canvasRef.current;
    if (!canvas || !wall) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    // The display face is loaded by next/font under a generated family name —
    // read the resolved stack off a node that already uses it.
    let display = '"Bricolage Grotesque", Inter, system-ui, sans-serif';
    try {
      if (faceRef.current) display = getComputedStyle(faceRef.current).fontFamily || display;
      if ((document as any).fonts?.ready) await (document as any).fonts.ready;
    } catch {}
    const body = 'Inter, system-ui, sans-serif';

    // ── ground
    ctx.fillStyle = '#07060E';
    ctx.fillRect(0, 0, W, H);

    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';

    // ── wordmark
    ctx.fillStyle = 'rgba(245,192,68,0.85)';
    ctx.font = `650 36px ${body}`;
    ctx.fillText('Be With Me', W / 2, 150);

    // ── the line
    ctx.fillStyle = '#FFFFFF';
    ctx.font = `800 158px ${display}`;
    ctx.fillText('Thank you', W / 2, 500);
    ctx.fillStyle = 'rgba(255,255,255,0.70)';
    ctx.font = `400 42px ${body}`;
    ctx.fillText('to everyone who showed up', W / 2, 570);

    // ── the number
    ctx.fillStyle = '#F5C044';
    ctx.font = `800 150px ${display}`;
    ctx.fillText(wall.week.threads.toLocaleString(), W / 2, 820);
    ctx.fillStyle = 'rgba(255,255,255,0.70)';
    ctx.font = `600 40px ${body}`;
    ctx.fillText(`${CURRENCY.many} from ${wall.week.fans} ${wall.week.fans === 1 ? 'person' : 'people'} this week`, W / 2, 886);

    if (dollars) {
      ctx.fillStyle = '#3DE07A';
      ctx.font = `700 46px ${body}`;
      ctx.fillText(`${creatorUsd(wall.week.threads)} earned`, W / 2, 960);
    }

    // ── the three names that did the most of it
    const top = (wall.topGifters || []).slice(0, 3);
    if (top.length) {
      const d = 168;
      const gap = 56;
      const totalW = top.length * d + (top.length - 1) * gap;
      let x = (W - totalW) / 2;
      const y = dollars ? 1090 : 1040;
      const imgs = await Promise.all(top.map((t) => (t.avatarUrl ? loadImage(t.avatarUrl) : Promise.resolve(null))));
      top.forEach((t, i) => {
        const cx = x + d / 2;
        ctx.save();
        ctx.beginPath();
        ctx.arc(cx, y + d / 2, d / 2, 0, Math.PI * 2);
        ctx.closePath();
        ctx.clip();
        const img = imgs[i];
        if (img) {
          ctx.drawImage(img, x, y, d, d);
        } else {
          ctx.fillStyle = 'rgba(245,192,68,0.14)';
          ctx.fillRect(x, y, d, d);
          ctx.fillStyle = 'rgba(245,192,68,0.55)';
          ctx.beginPath();
          ctx.arc(cx, y + d * 0.38, d * 0.16, 0, Math.PI * 2);
          ctx.fill();
          ctx.beginPath();
          ctx.ellipse(cx, y + d * 0.92, d * 0.33, d * 0.26, 0, Math.PI, 0);
          ctx.fill();
        }
        ctx.restore();
        ctx.strokeStyle = 'rgba(245,192,68,0.75)';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(cx, y + d / 2, d / 2, 0, Math.PI * 2);
        ctx.stroke();
        if (names) {
          ctx.fillStyle = 'rgba(255,255,255,0.92)';
          ctx.font = `700 34px ${body}`;
          const label = (t.displayName || t.username || '').split(/\s+/)[0];
          ctx.fillText(label, cx, y + d + 56);
        }
        x += d + gap;
      });
    }

    // ── the appointment
    let baseY = H - 240;
    if (nextShow && wall.nextShow?.scheduledFor) {
      ctx.fillStyle = 'rgba(255,255,255,0.92)';
      ctx.font = `800 64px ${display}`;
      ctx.fillText(`Next show ${showLabel(wall.nextShow.scheduledFor)}`, W / 2, baseY);
      baseY += 66;
    }
    ctx.fillStyle = '#FFFFFF';
    ctx.font = `700 40px ${body}`;
    const title = nextShow && wall.nextShow?.title ? `${wall.nextShow.title}, bewithme.live/c/${username}` : `bewithme.live/c/${username}`;
    ctx.fillText(title, W / 2, baseY);
  }, [wall, names, dollars, nextShow, username]);

  useEffect(() => { void draw(); }, [draw]);

  async function toBlob(): Promise<Blob | null> {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    return new Promise((resolve) => {
      try { canvas.toBlob((b) => resolve(b), 'image/png'); } catch { resolve(null); }
    });
  }

  async function share() {
    setBusy('share');
    setNote('');
    const blob = await toBlob();
    const url = `https://bewithme.live/c/${encodeURIComponent(username)}?utm_source=thankyou`;
    const text = `Thank you to everyone who showed up. ${url}`;
    try {
      if (blob && typeof File !== 'undefined') {
        const file = new File([blob], `thank-you-${username}.png`, { type: 'image/png' });
        const nav = navigator as Navigator & { canShare?: (d: unknown) => boolean };
        if (typeof nav.share === 'function' && nav.canShare?.({ files: [file] })) {
          await nav.share({ files: [file], text, title: 'Thank you' });
          track('thankyou_card_shared', { mode: 'files', names, dollars, nextShow });
          setBusy('');
          return;
        }
      }
      if (typeof navigator.share === 'function') {
        await navigator.share({ text, title: 'Thank you' });
        track('thankyou_card_shared', { mode: 'text', names, dollars, nextShow });
        setNote('The link was shared. Use Save for the card itself.');
        setBusy('');
        return;
      }
    } catch (e) {
      if ((e as DOMException)?.name === 'AbortError') { setBusy(''); return; }
    }
    // No share sheet for files on this device — hand over the file instead.
    await save();
  }

  async function save() {
    setBusy('save');
    const blob = await toBlob();
    if (!blob) { setNote("Couldn't make the card. Try again."); setBusy(''); return; }
    try {
      const href = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = href;
      a.download = `thank-you-${username}.png`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(href), 4000);
      track('thankyou_card_shared', { mode: 'save', names, dollars, nextShow });
      setNote('Saved to your downloads.');
    } catch {
      setNote("Couldn't save the card on this device.");
    }
    setBusy('');
  }

  return (
    <div>
      {/* The resolved display stack is read off this node for the canvas. */}
      <span ref={faceRef} className="t-h1 sr-only" aria-hidden>Aa</span>
      <p className="text-body text-secondary">A card for your story, made from this week&apos;s gifts.</p>
      <canvas
        ref={canvasRef}
        width={W}
        height={H}
        role="img"
        aria-label={`Thank-you card from ${displayName}`}
        className="mx-auto mt-4 w-[min(52vw,200px)] rounded-2xl"
        style={{ height: 'auto', aspectRatio: '9 / 16', boxShadow: '0 0 0 1px var(--border-hairline)' }}
      />
      <div className="mt-3 divide-y divide-[var(--border-hairline)]">
        <SwitchRow title="Names of the top 3" on={names} onToggle={() => setNames(!names)} />
        <SwitchRow title="What you earned" on={dollars} onToggle={() => setDollars(!dollars)} />
        {wall.nextShow?.scheduledFor && <SwitchRow title="Your next show" on={nextShow} onToggle={() => setNextShow(!nextShow)} />}
      </div>
      <p role="status" className="min-h-[20px] py-2 text-body text-secondary">{note}</p>
      <div className="flex flex-wrap gap-3">
        <button type="button" onClick={save} aria-busy={!!busy || undefined} className="q-btn q-btn-quiet q-btn-lg flex-1">{busy === 'save' ? 'Saving' : 'Save'}</button>
        <button type="button" onClick={share} aria-busy={!!busy || undefined} className="q-btn q-btn-gold q-btn-lg flex-1">{busy === 'share' ? 'Opening' : 'Share'}</button>
      </div>
    </div>
  );
}
