import { CATEGORIES } from './categories';

/** The app's five hues. Green is not one of them: it is for money only (`data-hue="green"`). */
export type Hue = 'pink' | 'ember' | 'teal' | 'blue' | 'plum';
export const HUES: Hue[] = ['pink', 'ember', 'teal', 'blue', 'plum'];

/** A person's color: the same on every screen and for every viewer. Always from the username. */
export function personHue(username?: string | null): Hue {
  if (!username) return 'plum';
  let h = 0x811c9dc5; // FNV-1a
  for (const c of username.toLowerCase()) h = Math.imul(h ^ c.codePointAt(0)!, 0x01000193);
  return HUES[(h >>> 0) % HUES.length];
}

/** By place in the list, so neighbours always differ. "All" and unknown ids are blue, like the Search tab. */
export function categoryHue(id: string): Hue {
  const i = CATEGORIES.findIndex((c) => c.id === id);
  return i < 0 ? 'blue' : HUES[i % HUES.length];
}

/** The color each gift looks best standing on, not the color of the gift. */
export const GIFT_HUE: Record<string, Hue> = {
  heart: 'plum', rose: 'teal', outfit: 'blue', spotlight: 'pink',
  fireworks: 'blue', crown: 'pink', halo: 'plum', diamond: 'ember',
};
export const giftHue = (id: string): Hue => GIFT_HUE[id] ?? 'plum';
