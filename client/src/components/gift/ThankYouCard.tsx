/**
 * ThankYouCard — gratitude as a post. The growth loop: a creator shares a
 * portrait card with her fans' names and her next show time on it, fans
 * reshare it because they're on it, and the card carries a UTM back.
 *
 * Rendered client-side on a 1080x1920 canvas (Gold Hour), so there is no
 * server render path and no cost per card. The canvas IS the preview — what
 * you see is the file you share.
 *
 * Toggles: top-3 names (on), dollar amount (OFF by default — fans' names are
 * the hook; money reads as a flex), next show time (on).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Download, Loader2, Share2 } from 'lucide-react';
import { creatorUsd } from '@/lib/money';
import { track } from '@/lib/analytics';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
const W = 1080;
const H = 1920;

interface WallGifter { userId: string; username: string; displayName: string; avatarUrl: string | null; threads: number }
interface Wall {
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

/** Canvas letter-spacing, drawn by hand so it works on every WKWebView. */
function tracked(ctx: CanvasRenderingContext2D, text: string, cx: number, y: number, spacing: number) {
  const chars = [...text];
  const width = chars.reduce((w, c) => w + ctx.measureText(c).width + spacing, -spacing);
  let x = cx - width / 2;
  for (const c of chars) {
    ctx.fillText(c, x + ctx.measureText(c).width / 2, y);
    x += ctx.measureText(c).width + spacing;
  }
}

function showLabel(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const day = d.toLocaleDateString(undefined, { weekday: 'short' }).toUpperCase();
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }).replace(':00', '');
  return `${day} ${time}`;
}

export default function ThankYouCard({ username, displayName }: { username: string; displayName: string }) {
  const [wall, setWall] = useState<Wall | null>(null);
  const [names, setNames] = useState(true);
  const [dollars, setDollars] = useState(false);
  const [nextShow, setNextShow] = useState(true);
  const [busy, setBusy] = useState<'' | 'share' | 'save'>('');
  const [note, setNote] = useState('');
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const faceRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!username) return;
    let cancelled = false;
    fetch(`${API_URL}/api/creators/${encodeURIComponent(username)}/gift-wall`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (!cancelled && d?.week) setWall(d); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [username]);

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
    const g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, '#0D0B18');
    g.addColorStop(1, '#070614');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);

    const glow = ctx.createRadialGradient(W / 2, 320, 0, W / 2, 320, 760);
    glow.addColorStop(0, 'rgba(245,192,68,0.20)');
    glow.addColorStop(1, 'rgba(245,192,68,0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, W, 1200);

    // ── gold hairline frame
    ctx.strokeStyle = 'rgba(245,192,68,0.45)';
    ctx.lineWidth = 2;
    ctx.strokeRect(44, 44, W - 88, H - 88);

    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';

    // ── wordmark
    ctx.fillStyle = 'rgba(245,192,68,0.85)';
    ctx.font = `700 26px ${body}`;
    tracked(ctx, 'BE WITH ME LIVE', W / 2, 150, 7);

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
    ctx.fillText(`Threads from ${wall.week.fans} ${wall.week.fans === 1 ? 'fan' : 'fans'}`, W / 2, 886);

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
      ctx.fillStyle = '#FF3040';
      ctx.beginPath();
      ctx.arc(W / 2 - 128, baseY - 12, 10, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,0.92)';
      ctx.font = `800 34px ${body}`;
      tracked(ctx, `LIVE ${showLabel(wall.nextShow.scheduledFor)}`, W / 2 + 14, baseY, 4);
      baseY += 66;
    }
    ctx.fillStyle = '#FFFFFF';
    ctx.font = `700 40px ${body}`;
    const title = nextShow && wall.nextShow?.title ? `${wall.nextShow.title} · @${username}` : `@${username}`;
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
        setNote('Shared the link — use Save for the card itself.');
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
    if (!blob) { setNote("Couldn't build the card — reload and try again."); setBusy(''); return; }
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

  // Nothing to thank anyone for yet — and no empty shelf.
  if (!wall || !wall.week?.threads) return null;

  return (
    <section aria-label="Thank-you card" className="relative overflow-hidden rounded-4xl border border-white/[0.08] bg-white/[0.03] p-4">
      <div className="pointer-events-none absolute inset-x-6 top-0 h-px bg-gradient-to-r from-transparent via-gold-400/50 to-transparent" aria-hidden />
      {/* The resolved display stack is read off this node for the canvas. */}
      <span ref={faceRef} className="font-display sr-only" aria-hidden>Aa</span>

      <div className="flex gap-4">
        <canvas
          ref={canvasRef}
          width={W}
          height={H}
          aria-label={`Thank-you card for ${displayName}`}
          className="w-[132px] shrink-0 rounded-2xl border border-gold-400/25"
          style={{ height: 'auto', aspectRatio: '9 / 16' }}
        />
        <div className="min-w-0 flex-1">
          <h3 className="font-display text-[17px] font-extrabold leading-tight text-white">Say thanks — it&rsquo;s a post</h3>
          <p className="mt-0.5 text-[11px] leading-snug text-tertiary">
            A portrait card for Stories. Fans share it — their names are on it.
          </p>

          <div className="mt-2.5 space-y-1">
            <Toggle label="Top 3 names" on={names} onChange={setNames} />
            <Toggle label="Dollar amount" on={dollars} onChange={setDollars} />
            <Toggle label="Next show time" on={nextShow} onChange={setNextShow} />
          </div>

          <button
            onClick={share}
            disabled={!!busy}
            className="btn-couture mt-3 flex min-h-[44px] w-full items-center justify-center gap-2 !py-2.5 text-[13px] disabled:opacity-50"
          >
            {busy === 'share' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Share2 className="h-4 w-4" />} Share card
          </button>
          <button
            onClick={save}
            disabled={!!busy}
            className="btn-couture-ghost mt-1.5 flex min-h-[44px] w-full items-center justify-center gap-2 !py-2.5 text-[13px] disabled:opacity-50"
          >
            <Download className="h-3.5 w-3.5" /> Save
          </button>
          {note && <p className="mt-1.5 text-[11px] text-tertiary">{note}</p>}
        </div>
      </div>
    </section>
  );
}

function Toggle({ label, on, onChange }: { label: string; on: boolean; onChange: (v: boolean) => void }) {
  return (
    <button
      onClick={() => onChange(!on)}
      role="switch"
      aria-checked={on}
      className="flex min-h-[44px] w-full items-center justify-between rounded-xl px-1 text-left"
    >
      <span className="text-[13px] font-medium text-primary">{label}</span>
      <span
        className={`relative h-5 w-9 shrink-0 rounded-full transition-colors ${on ? 'bg-gold-400' : 'bg-white/15'}`}
        aria-hidden
      >
        <span
          className={`absolute top-0.5 h-4 w-4 rounded-full transition-all ${on ? 'left-[18px] bg-[#2A1804]' : 'left-0.5 bg-white/70'}`}
        />
      </span>
    </button>
  );
}
