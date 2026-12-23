import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from 'vitest';

import { categoryHue, giftHue, HUES, personHue } from '../../client/src/lib/hue';
import { CATEGORIES } from '../../client/src/lib/categories';
import { GIFTS } from '../../client/src/lib/liveEffects/catalog';

const css = readFileSync(join(__dirname, '../../client/src/styles/globals.css'), 'utf8');
const lum = (h: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string) => {
  const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m);
  return (x + 0.05) / (y + 0.05);
};
const fade = (top: string, under: string, a: number) => `#${[1, 3, 5].map((i) =>
  Math.round(parseInt(top.slice(i, i + 2), 16) * a + parseInt(under.slice(i, i + 2), 16) * (1 - a)).toString(16).padStart(2, '0')).join('')}`;

describe('whose color', () => {
  it('gives each person one color, whatever the case of the name', () => {
    expect(['avabrooks', 'theomarsh', 'ninaokafor', 'jordanlee', 'jpa', 'shawn'].map((u) => personHue(u)))
      .toEqual(['pink', 'teal', 'plum', 'blue', 'plum', 'teal']);
    expect(personHue('AvaBrooks')).toBe('pink');
    expect(personHue('')).toBe('plum');
    expect(personHue(null)).toBe('plum');
  });
  it('never gives neighbouring categories the same color', () => {
    CATEGORIES.slice(1).forEach((c, i) => expect(categoryHue(c.id)).not.toBe(categoryHue(CATEGORIES[i].id)));
  });
  it('has a color for every gift', () => {
    expect(Object.fromEntries(GIFTS.map((g) => [g.id, giftHue(g.id)]))).toEqual({
      heart: 'plum', rose: 'teal', outfit: 'blue', spotlight: 'pink', fireworks: 'blue', crown: 'pink', halo: 'plum', diamond: 'ember',
    });
  });
});

describe('the colors in globals.css can be read', () => {
  it.each([...HUES, 'green'])('%s', (hue) => {
    const [field, deep, tint] = ['field', 'deep', 'tint'].map((k) => {
      const m = new RegExp(`\\[data-hue='${hue}'\\][^}]*--hue-${k}:\\s*(#[0-9A-F]{6})`, 'i').exec(css);
      expect(m, k).toBeTruthy();
      return m![1];
    });
    const white = '#F7F5FA';
    expect(contrast(white, field)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(fade(white, deep, 0.8), deep)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(tint, deep)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(tint, '#07060E')).toBeGreaterThanOrEqual(4.5);
    expect(contrast('#F5C044', field)).toBeGreaterThanOrEqual(3);
  });
});
