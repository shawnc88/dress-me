import { describe, expect, it } from 'vitest';
import { DRIFT, coast, reveal, wrap } from '../../client/src/lib/topicLoop';

describe('the topics on Search go round', () => {
  it('never runs out, either way', () => {
    expect(wrap(1005, 1000)).toBe(5);
    expect(wrap(-5, 1000)).toBe(995);
    expect(wrap(-2005, 1000)).toBe(995);
    expect(wrap(10, 0)).toBe(0);
    let at = 0;
    for (let i = 0; i < 60 * 600; i++) { at = wrap(at + DRIFT / 60, 777); expect(at >= 0 && at < 777).toBe(true); }
  });
  it('a flick slows the same at 60 and 120 frames a second', () => {
    let a = 1, b = 1;
    for (let i = 0; i < 60; i++) a = coast(a, 1000 / 60);
    for (let i = 0; i < 120; i++) b = coast(b, 1000 / 120);
    expect(a).toBeCloseTo(b, 6);
    expect(a).toBeLessThan(0.06);
  });
  it('brings a focused topic into view', () => {
    expect(reveal(100, 40, 80, 300)).toBe(40);
    expect(reveal(0, 280, 80, 300)).toBe(60);
    expect(reveal(100, 150, 80, 300)).toBe(100);
  });
});
