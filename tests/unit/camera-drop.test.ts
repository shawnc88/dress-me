// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cameraTrouble, countdown, dropWatch, tellServer } from '../../client/src/lib/cameraDrop';

const look = (w: ReturnType<typeof dropWatch>, now: number, ok = false, visible = true) => w.look({ now, ok, visible });

describe('a host whose picture stops by itself', () => {
  it('says nothing for a hiccup, then tells the host within a few seconds', () => {
    const w = dropWatch();
    expect(look(w, 1000).since).toBe(0);
    expect(look(w, 3500).since).toBe(0);
    expect(look(w, 3600, true).since).toBe(0);
    expect(look(w, 4000).since).toBe(0); // counted from now, not from before
    expect(look(w, 7000)).toMatchObject({ since: 4000, tryNow: true });
  });
  it('tries a camera once, and again each time the host comes back', () => {
    const w = dropWatch();
    look(w, 1000);
    expect(look(w, 4000).tryNow).toBe(true);
    w.trying(); w.tried(5000, true);
    expect(look(w, 60_000).tryNow).toBe(false);
    w.back(60_000);
    expect(look(w, 60_500).tryNow).toBe(false);
    expect(look(w, 61_500).tryNow).toBe(true);
  });
  it('never tries behind another app, and keeps trying a lost connection', () => {
    const w = dropWatch();
    look(w, 1000);
    expect(look(w, 4000, false, false)).toMatchObject({ since: 1000, tryNow: false });
    expect(look(w, 4500).tryNow).toBe(true);
    w.trying(); w.tried(5000, false);
    expect(look(w, 8000).tryNow).toBe(false);
    expect(look(w, 9000).tryNow).toBe(true);
  });
  it('does not take the show back from another screen unasked', () => {
    const w = dropWatch();
    look(w, 1000); w.movedAway();
    expect(look(w, 9000)).toMatchObject({ elsewhere: true, tryNow: false });
  });
  it('counts down and explains', () => {
    expect([countdown(119_001), countdown(60_000), countdown(-5)]).toEqual(['2:00', '1:00', '0:00']);
    expect(cameraTrouble({ name: 'NotAllowedError' }, true)).toContain('Settings');
    expect(cameraTrouble({ name: 'NotReadableError' }, true)).toContain('Another app');
    expect(cameraTrouble({ name: 'NotAllowedError' }, false)).toContain('keep trying');
  });
});

describe('telling the server', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
  it('says it until it is heard, then stops', async () => {
    const send = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue({});
    tellServer('off', send);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(send).toHaveBeenCalledTimes(2);
  });
  it('does not claim the host was told while they are out of the app', async () => {
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    const send = vi.fn().mockResolvedValue({});
    const stop = tellServer('dropped', send);
    await vi.advanceTimersByTimeAsync(5000);
    expect(send).not.toHaveBeenCalled();
    hidden.mockReturnValue(false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(send).toHaveBeenCalledTimes(1);
    stop();
  });
});
