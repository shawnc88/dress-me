/**
 * Two keys across, `wide` ones on a row of their own, and a last odd one wide.
 * Keys come and go, so two of one color can end up side by side: then the later
 * one changes places with the next key that fits.
 */
export function arrange<K extends { hue: string; wide?: boolean }>(keys: K[]): K[] {
  const out = [...keys];
  const placed: { row: number; col: number; wide: boolean; hue: string }[] = [];
  let row = 0, col = 0;
  for (let i = 0; i < out.length; i++) {
    const spot = (k: K) => ({ row, col, wide: !!k.wide || (col === 0 && i === out.length - 1), hue: k.hue });
    const touches = (k: K) => {
      const at = spot(k);
      return placed.some((p) => p.hue === k.hue && ((p.row === row && !at.wide) || (p.row === row - 1 && (p.wide || at.wide || p.col === col))));
    };
    if (!out[i].wide && touches(out[i])) {
      const j = out.findIndex((k, n) => n > i && !k.wide && !touches(k));
      if (j > 0) [out[i], out[j]] = [out[j], out[i]];
    }
    const at = spot(out[i]);
    placed.push(at);
    if (at.wide || col === 1) { row++; col = 0; } else col = 1;
  }
  return out;
}
