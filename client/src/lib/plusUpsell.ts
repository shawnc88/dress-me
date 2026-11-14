/**
 * Plus upsell guardrails — one place, so no surface can nag.
 *
 * Three caps, all checked by `maybePrompt(source)`:
 *   · a 45 s cooldown SHARED with the in-room spending triggers,
 *   · one prompt per surface per session,
 *   · three prompts per day, total, across every surface.
 *
 * And three things this file refuses to help with: countdowns, "only N left",
 * and shame buttons. A prompt states a fact and can always be closed.
 *
 * The cooldown constant and the dismissal-restarts-the-clock behaviour are
 * lifted from `components/stream/SpendingTriggers.tsx` (COOLDOWN_MS = 45_000,
 * `lastDismissRef`), which keeps its budget in refs because it only lives for
 * one stream. Plus prompts span routes and reloads, so the same budget is kept
 * in storage instead, under the app's `bwm_` key prefix (see lib/analytics.ts):
 *   sessionStorage `bwm_plus_prompt_surfaces` — surfaces used this session
 *   localStorage  `bwm_plus_prompt_day`      — { day, count } for the 3/day cap
 * Both reads and writes are try/caught: private mode must not break an upsell
 * decision, it just makes the caps per-tab.
 */
import { trackPlusPromptShown } from '@/lib/analytics';
import type { PlusSource } from '@/lib/plus';

/** Shared with SpendingTriggers — one prompt budget, not two. */
export const PLUS_PROMPT_COOLDOWN_MS = 45_000;
/** Total prompts a person can see in a day, across every surface. */
export const PLUS_PROMPT_DAILY_CAP = 3;

const SURFACES_KEY = 'bwm_plus_prompt_surfaces';
const DAY_KEY = 'bwm_plus_prompt_day';

/** Module-level, like SpendingTriggers' ref: the cooldown is per page life. */
let lastPromptAt = 0;

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

function readSurfaces(): Set<string> {
  try {
    const raw = sessionStorage.getItem(SURFACES_KEY);
    return new Set<string>(raw ? (JSON.parse(raw) as string[]) : []);
  } catch {
    return new Set<string>();
  }
}

function writeSurface(source: string) {
  try {
    const set = readSurfaces();
    set.add(source);
    sessionStorage.setItem(SURFACES_KEY, JSON.stringify([...set]));
  } catch {}
}

function readDay(): { day: string; count: number } {
  try {
    const raw = localStorage.getItem(DAY_KEY);
    const parsed = raw ? (JSON.parse(raw) as { day: string; count: number }) : null;
    if (parsed && parsed.day === today()) return parsed;
  } catch {}
  return { day: today(), count: 0 };
}

function bumpDay() {
  try {
    const cur = readDay();
    localStorage.setItem(DAY_KEY, JSON.stringify({ day: cur.day, count: cur.count + 1 }));
  } catch {}
}

/** How many prompts are left today. Exposed for debugging, not for copy. */
export function plusPromptsLeftToday(): number {
  return Math.max(0, PLUS_PROMPT_DAILY_CAP - readDay().count);
}

/** True when this surface has already prompted in this session. */
export function plusPromptUsedThisSession(source: PlusSource): boolean {
  return readSurfaces().has(source);
}

/**
 * Ask permission to show a Plus prompt from `source`.
 *
 * Returns true AT MOST ONCE per surface per session, never inside 45 s of the
 * last prompt, and never more than three times a day. A `true` return spends
 * the budget and fires `plus_prompt_shown` — so call it at the moment you are
 * actually going to render something, not while deciding whether to.
 */
export function maybePrompt(source: PlusSource): boolean {
  if (typeof window === 'undefined') return false;

  if (Date.now() - lastPromptAt < PLUS_PROMPT_COOLDOWN_MS) return false;
  if (plusPromptUsedThisSession(source)) return false;
  if (readDay().count >= PLUS_PROMPT_DAILY_CAP) return false;

  lastPromptAt = Date.now();
  writeSurface(source);
  bumpDay();
  trackPlusPromptShown(source);
  return true;
}

/**
 * The prompt was dismissed. Restarts the cooldown from now (the same reason
 * SpendingTriggers measures from dismissal: a prompt someone sat with for 20 s
 * and then closed shouldn't be followed by another one 25 s later).
 */
export function notePlusPromptDismissed(): void {
  lastPromptAt = Date.now();
}

/** Clear the session caps. For tests and the dev console only. */
export function resetPlusUpsellSession(): void {
  lastPromptAt = 0;
  try { sessionStorage.removeItem(SURFACES_KEY); } catch {}
}
