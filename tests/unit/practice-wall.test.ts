import { existsSync, readFileSync } from 'fs';
import { dirname, join, relative } from 'path';
import { describe, expect, it } from 'vitest';

/** Practice must have no road to a real gift. This walks every import from it, all the way down. */
const SRC = join(__dirname, '../../client/src');
const START = ['components/studio/PracticeTray.tsx', 'components/studio/PracticeThrow.tsx'];
const WALLED = ['ThrowToSend', 'useSendGuard', 'giftSend', 'pendingGift', 'giftIap', 'pools', 'utils/api', 'utils/socket', 'hooks/useSocket', 'BuyCoinsModal', 'LiveEffectsEngine'];

const find = (from: string, spec: string) => {
  const base = spec.startsWith('@/') ? join(SRC, spec.slice(2)) : spec.startsWith('.') ? join(dirname(from), spec) : null;
  return base && ['', '.ts', '.tsx', '/index.ts', '/index.tsx'].map((e) => base + e).find((p) => /\.tsx?$/.test(p) && existsSync(p));
};
const importsOf = (code: string) => [...code.matchAll(/(?:^\s*(?:import|export)\s+(?!type\b)(?:[^'";]*?\sfrom\s*)?|\bimport\(\s*|\brequire\(\s*)['"]([^'"]+)['"]/gm)].map((m) => m[1]);
function walk(starts: string[]) {
  const seen = new Map<string, string>(), queue = starts.map((s) => join(SRC, s));
  while (queue.length) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    const code = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '');
    seen.set(file, code);
    for (const s of importsOf(code)) { const next = find(file, s); if (next) queue.push(next); }
  }
  return seen;
}
const bad = (files: Iterable<string>) => [...files].map((f) => relative(SRC, f)).filter((f) => WALLED.some((w) => f.replace(/\.tsx?$/, '').endsWith(w)));

describe('practice cannot send a gift', () => {
  const files = walk(START);
  it('follows the imports for real', () => {
    const names = [...files.keys()].map((f) => relative(SRC, f));
    expect(names).toContain('components/spectacle/GiftShow.tsx');
    expect(names).toContain('components/live-effects/glb/stageStore.ts');
    // The same walk does find the way out from the real thing.
    expect(bad(walk(['components/touch/ThrowToSend.tsx']).keys())).not.toEqual([]);
    expect(bad(walk(['components/room/GiftMoment.tsx']).keys())).toContain('utils/socket.ts');
  });
  it('reaches nothing that sends, spends or connects', () => { expect(bad(files.keys())).toEqual([]); });
  it('asks the network only for the pictures, and never plays in the shared room queue', () => {
    for (const [file, code] of files) {
      const where = relative(SRC, file);
      const asks = code.replace(/\bfetch\((?=`\/gifts\/models\/)/g, ''); // a gift's own 3D file, from our own site
      if (where !== 'components/live-effects/glb/manifest.ts') expect(/\bfetch\(|XMLHttpRequest|sendBeacon|new WebSocket/.test(asks), where).toBe(false);
      if (where.startsWith('components/studio')) expect(/playGift|giftSounds|localStorage/.test(code), where).toBe(false);
    }
  });
});

it('no gift surface tells people how to move their fingers; only screen readers get it in words', () => {
  const files = walk(['pages/stream/[id].tsx', 'pages/dashboard/index.tsx', 'pages/dashboard/go-live.tsx', 'pages/giveaways.tsx', 'pages/replay/[id].tsx', 'components/studio/PracticeTray.tsx', 'components/studio/GiftCalculator.tsx', 'components/studio/GiftTable.tsx', 'components/touch/ThrowToSend.tsx', 'components/touch/PrizeInspector.tsx', 'components/gift/OffStageGiftSheet.tsx']);
  const told: string[] = [];
  for (const [file, code] of files) {
    const seen = code.replace(/\s\/\/ .*$/gm, '').replace(/aria-label=(\{(?:[^{}]|\{[^{}]*\})*\}|"[^"]*")/g, '').replace(/<p className="sr-only"[\s\S]*?<\/p>/g, '');
    for (const m of seen.matchAll(/\b(swipe|(turn|spin|drag|flick|throw) it|with (your|a) finger|you can turn)\b/gi)) told.push(`${relative(SRC, file)}: ${m[0]}`);
  }
  expect(files.size).toBeGreaterThan(60);
  expect(told).toEqual([]);
});
