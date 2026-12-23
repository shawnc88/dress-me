/** Decides what plays when. Pure: no timers, no page, no network. Times in ms on the caller's clock. */
import { BIG, lookOf, more } from './looks';

export interface ShowGift {
  id: string; type: string; count: number;
  /** Threads in all. */
  total: number;
  /** Who, as shown, and as told apart. */
  giver: string; who: string;
  /** Sent by the person looking. */
  you?: boolean;
  avatar?: string | null;
  /** Club gift: everyone who chipped in. */
  names?: string[];
}
export interface Act {
  key: number; gift: ShowGift; count: number; big: boolean; start: number;
  /** When its gift starts to go, and when all of it is over. */
  leave: number; end: number;
  /** Told to make room at this time. */
  cut: number | null;
  /** Fresh pieces for each one that joined, ms after the start. */
  waves: number[]; held: number; closed?: boolean;
}
/** What else to show for a gift: hearts for the river, a name with a count, a small picture going up. */
export interface Also { hearts: number; pill: boolean; rise: boolean }

/** How long a big gift has the picture to itself while others wait: less the more of them there are. */
export const bigLeast = (waiting: number) => Math.max(900, 1800 - 200 * waiting);
const TAIL = 2300, FOREVER = 1e12, SMALL_LEAST = 1200, HOLD_MAX = 4000;
const same = (a: ShowGift, b: ShowGift) => a.who === b.who && a.type === b.type;

export class Director {
  acts: Act[] = [];
  big: ShowGift[] = [];
  small: ShowGift[] = [];
  /** A replay: the gift stays until it is closed. */
  stay = false;
  private seen: string[] = [];
  private n = 0;
  private lastHeart = -1e9;

  get current(): Act | null { return this.acts.find((a) => a.cut === null) ?? null; }
  get busy() { return this.acts.length > 0; }

  private start(gift: ShowGift, now: number) {
    const cur = this.current;
    if (cur) this.cut(cur, now);
    const l = lookOf(gift.type), big = gift.total >= BIG, x = more(gift.count);
    const inMs = big ? 620 : 520;
    const leave = now + inMs + l.show + x.ms;
    this.acts.push({ key: ++this.n, gift: { ...gift }, count: gift.count, big, start: now, leave, end: this.stay ? FOREVER : Math.max(now + l.ms + x.ms, leave + (big ? 600 : 0) + l.up), cut: null, waves: [], held: 0 });
  }
  private cut(a: Act, now: number) { a.cut = now; a.leave = Math.min(a.leave, now); a.end = Math.min(a.end, now + 1300); }
  private join(a: Act, g: ShowGift, now: number, max: number) {
    a.count += g.count; a.gift.total += g.total;
    if (a.waves.length < 12) a.waves.push(now - a.start);
    a.leave = Math.max(a.leave, Math.min(a.start + max - TAIL, now + 1400));
    a.end = Math.max(a.end, a.leave + TAIL);
  }

  push(g: ShowGift, now: number): Also | null {
    if (this.seen.includes(g.id)) return null;
    this.seen.push(g.id);
    if (this.seen.length > 300) this.seen.shift();
    this.tick(now);
    const cur = this.current, heart = g.type === 'heart' && g.total < BIG;
    const also: Also = { hearts: heart ? (g.count >= 99 ? 24 : Math.max(g.count >= 10 ? 10 : g.count, 1)) : 0, pill: false, rise: false };

    if (g.total >= BIG) {
      if (!cur?.big) { if (cur) also.pill = false; this.start(g, now); return also; }
      if (same(cur.gift, g)) { this.join(cur, g, now, 9000); return also; }
      const twin = this.big.find((q) => same(q, g));
      if (twin) { twin.count += g.count; twin.total += g.total; } else this.big.push({ ...g });
      this.big.sort((a, b) => b.total - a.total);
      return { ...also, pill: true };
    }
    if (heart) {
      const quiet = now - this.lastHeart > 3000;
      this.lastHeart = now;
      if (!cur && quiet) { this.start(g, now); also.hearts += 7; } else if (cur && same(cur.gift, g)) this.join(cur, g, now, 6000); else also.pill = true;
      return also;
    }
    if (!cur || (cur.gift.type === 'heart' && !cur.big)) { this.start(g, now); return also; }
    if (!cur.big && cur.gift.type === g.type) {
      if (same(cur.gift, g)) this.join(cur, g, now, 6000);
      else { if (cur.waves.length < 12) cur.waves.push(now - cur.start); cur.leave = Math.max(cur.leave, Math.min(cur.start + 6000 - TAIL, now + 900)); cur.end = Math.max(cur.end, cur.leave + TAIL); also.pill = true; }
      return also;
    }
    also.pill = true;
    if (this.small.length < 4) this.small.push({ ...g }); else also.rise = true;
    return also;
  }

  /** True when the acts changed. */
  tick(now: number): boolean {
    const before = this.acts.length, key = this.current?.key;
    this.acts = this.acts.filter((a) => now < a.end);
    const cur = this.current;
    if (this.big.length && (!cur || !cur.big || now - cur.start >= bigLeast(this.big.length))) this.start(this.big.shift()!, now);
    else if (!this.big.length && this.small.length && (!cur || (!cur.big && now - cur.start >= SMALL_LEAST))) this.start(this.small.shift()!, now);
    return before !== this.acts.length || key !== this.current?.key;
  }
  /** A finger is on it: its journey waits, for four seconds at most, and never when something bigger needs the place. */
  hold(key: number, dt: number) {
    const a = this.acts.find((x) => x.key === key);
    if (!a || a.cut !== null || a.held >= HOLD_MAX) return false;
    a.held += dt; a.leave += dt; a.end += dt;
    return true;
  }
  clear() { this.acts = []; this.big = []; this.small = []; }
  /** The app is being hidden: everything big that has not been seen yet, the one on screen included. Then empty. */
  park(now: number): ShowGift[] {
    const cur = this.current, kept = [...(cur && (this.stay || (cur.big && now < cur.leave)) ? [{ ...cur.gift, count: cur.count }] : []), ...this.big];
    this.clear();
    return kept;
  }
  /** Back again: they play from the start. They were counted when they came. */
  resume(kept: ShowGift[], now: number) {
    if (this.stay) { if (kept[0]) this.start(kept[0], now); return; }
    this.big.push(...kept);
    this.big.sort((a, b) => b.total - a.total);
  }
}

export interface Row { key: string; giver: string; who: string; type: string; avatar?: string | null; count: number }
interface Run extends Row { real: number; last: number; pill: number; up: number; from: number; step: number }
/** A running count for each giver and gift. Only ever what the server said was sent. */
export class Counts {
  private runs = new Map<string, Run>();
  rows: Row[] = [];
  extra = 0;
  add(g: ShowGift, now: number, pill: boolean) {
    const key = `${g.who} ${g.type}`;
    let r = this.runs.get(key);
    if (!r || now - r.last > 6000) { r = { key, giver: g.giver, who: g.who, type: g.type, avatar: g.avatar, count: 0, real: 0, last: now, pill: -1e9, up: 0, from: 0, step: 0 }; this.runs.set(key, r); }
    r.real += g.count; r.last = now;
    if (pill || now - r.pill < 4000) r.pill = now;
    if (!pill && r.pill !== now) r.count = r.real;
  }
  exact(who: string, type: string) { return this.runs.get(`${who} ${type}`)?.real ?? 0; }
  tick(now: number): boolean {
    let changed = false;
    const live: Run[] = [];
    this.runs.forEach((r, k) => {
      if (now - r.last > 6000) { this.runs.delete(k); return; }
      if (now - r.pill > 4000) return;
      if (r.count !== r.real && now - r.step >= 166) { r.step = now; r.count += Math.ceil((r.real - r.count) / 3); changed = true; }
      if (r.count === 0) r.count = Math.min(r.real, 1);
      live.push(r);
    });
    // The most generous stays; the others take turns, at least 1.2 s each.
    const top = [...live].sort((a, b) => b.real - a.real)[0];
    const shown = this.rows.map((x) => live.find((r) => r.key === x.key)).filter(Boolean) as Run[];
    const wait = live.filter((r) => !shown.includes(r)).sort((a, b) => a.up - b.up);
    for (const r of wait) {
      if (shown.length < 3) shown.push(r);
      else {
        const old = shown.filter((s) => s !== top && now - s.from > 1200).sort((a, b) => a.from - b.from)[0];
        if (!old) break;
        shown[shown.indexOf(old)] = r;
      }
      r.from = now; r.up = now;
    }
    const keys = shown.map((r) => r.key).join();
    if (changed || keys !== this.rows.map((r) => r.key).join() || this.extra !== live.length - shown.length) {
      this.rows = shown.map(({ key, giver, who, type, avatar, count }) => ({ key, giver, who, type, avatar, count }));
      this.extra = live.length - shown.length;
      return true;
    }
    return false;
  }
  get busy() { return this.runs.size > 0; }
  clear() { this.runs.clear(); this.rows = []; this.extra = 0; }
}
