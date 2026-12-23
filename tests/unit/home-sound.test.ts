import { describe, expect, it, vi } from 'vitest';
import { cardVideo, playAloud } from '../../client/src/components/video/roomVideo';
import { micSilence } from '../../client/src/lib/micSilence';

const named = (name: string) => Object.assign(new Error(name), { name });
const media = (play: () => Promise<void>) => ({ muted: true, volume: 0, play: vi.fn(play) }) as any;

describe('the real video in a card', () => {
  const video = { localName: 'video' };
  // As Mux builds it: the player's own shadow root holds <mux-video>, never a <video>.
  const player = { localName: 'mux-player', shadowRoot: { querySelector: () => null }, media: { nativeEl: video } };
  const card = (el: any) => ({ localName: 'div', querySelector: (q: string) => (q === el?.localName ? el : null) }) as any;

  it('is found inside the player, from the card or the player itself', () => {
    expect(cardVideo(card(player))).toBe(video);
    expect(cardVideo(player as any)).toBe(video);
  });
  it('is a plain video where there is no player, and null before there is one', () => {
    expect(cardVideo(card(video))).toBe(video);
    expect(cardVideo(card({ localName: 'mux-player' }))).toBeNull();
    expect(cardVideo(null)).toBeNull();
  });
});

describe('playing with sound', () => {
  it('unmutes and says yes', async () => {
    const v = media(async () => {});
    expect(await playAloud(v)).toBe(true);
    expect(v).toMatchObject({ muted: false, volume: 1 });
  });
  it('refused by the phone: plays silent and says no', async () => {
    let first = true;
    const v = media(async () => { if (first) { first = false; throw named('NotAllowedError'); } });
    expect(await playAloud(v)).toBe(false);
    expect(v.muted).toBe(true);
    expect(v.play).toHaveBeenCalledTimes(2);
  });
  it('a swipe that interrupts is not a refusal', async () => {
    const v = media(async () => { throw named('AbortError'); });
    expect(await playAloud(v)).toBe(true);
    expect(v.muted).toBe(false);
  });
});

describe('a mic that sends nothing', () => {
  it('is reported after 20 s of true silence, and cleared by any sound', () => {
    const silent = micSilence();
    expect(silent(0, 0)).toBe(false);
    expect(silent(0, 19_000)).toBe(false);
    expect(silent(0, 20_000)).toBe(true);
    expect(silent(0.004, 20_100)).toBe(false); // a quiet room
    expect(silent(0, 30_000)).toBe(false);
  });
  it('says nothing when it cannot be measured', () => {
    const silent = micSilence();
    silent(0, 0);
    expect(silent(null, 25_000)).toBe(false);
  });
});
