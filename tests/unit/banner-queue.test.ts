import { describe, expect, it } from 'vitest';
import { BannerQueue, hideAfter, hidesLiveCard, liveCardOf, spokenLive, userIdOf, type Notif } from '../../client/src/lib/bannerQueue';

const NOW = Date.parse('2026-12-22T18:00:00Z');
let n = 0;
const ordinary = (over: Partial<Notif> = {}): Notif => ({
  id: `o${++n}`, type: 'new_follower', title: 'New Follower', body: 'x', createdAt: new Date(NOW).toISOString(), ...over,
});
const live = (streamId: string, data: object = {}, over: Partial<Notif> = {}): Notif => ({
  id: `l${++n}`, type: 'stream_live', title: 't', body: 'b', createdAt: new Date(NOW).toISOString(),
  data: { kind: 'live', streamId, creatorName: 'Maya', creatorUsername: 'maya', ...data }, ...over,
});
const drain = (q: BannerQueue, now = NOW) => {
  const ids: string[] = [];
  for (let x = q.next(now); x; x = q.next(now)) ids.push(x.id);
  return ids;
};

describe('banner queue', () => {
  it('shows live alerts first, each creator, in the order they went live', () => {
    const q = new BannerQueue();
    const items = [ordinary(), live('a'), ordinary(), live('b')];
    items.forEach((x) => q.add(x, NOW));
    expect(drain(q)).toEqual([items[1], items[3], items[0], items[2]].map((x) => x.id));
  });

  it('knows a notification again by id, and a live again by room', () => {
    const q = new BannerQueue();
    const first = live('a');
    q.add(first, NOW);
    expect(q.isNew(first)).toBe(false);
    expect(q.isNew(live('a', {}, { type: 'owner_live' }))).toBe(false);
    expect(q.isNew(live('b'))).toBe(true);
    drain(q);
    expect(q.isNew(first)).toBe(false);
  });

  it('lets the same room through again after a real break', () => {
    const q = new BannerQueue();
    const at = (min: number) => live('a', {}, { createdAt: new Date(NOW + min * 60_000).toISOString() });
    q.add(at(0), NOW);
    expect(q.isNew(at(10))).toBe(false);
    expect(q.isNew(at(45))).toBe(true);
  });

  it('a reminder for a show does not use up its live alert', () => {
    const q = new BannerQueue();
    q.add(live('a', { kind: 'soon' }), NOW);
    expect(q.isNew(live('a'))).toBe(true);
  });

  it('drops what waited too long', () => {
    const q = new BannerQueue();
    const l = live('a');
    q.add(ordinary(), NOW);
    q.add(l, NOW);
    expect(drain(q, NOW + 61_000)).toEqual([l.id]);
    q.add(live('b'), NOW);
    expect(drain(q, NOW + 61 * 60_000)).toEqual([]);
  });

  it('puts an unshown card back at the front, and clears for a new account', () => {
    const q = new BannerQueue();
    const [a, b] = [live('a'), live('b')];
    q.add(a, NOW);
    q.add(b, NOW);
    q.putBack(q.next(NOW)!, NOW);
    expect(q.next(NOW)?.id).toBe(a.id);
    q.clear();
    expect(q.next(NOW)).toBeNull();
    expect(q.isNew(a)).toBe(true);
  });
});

describe('time on screen', () => {
  it('gives a live picture six seconds from its first frame, eleven at most', () => {
    expect(hideAfter({ live: true, video: { is: 'playing', since: 1000 } })).toBe(7000);
    expect(hideAfter({ live: true, video: { is: 'playing', since: 6500 } })).toBe(11_000);
    expect(hideAfter({ live: true, video: { is: 'waiting' } })).toBe(7000);
    expect(hideAfter({ live: true, video: { is: 'none' } })).toBe(6000);
  });
  it('cuts an ordinary banner short when someone goes live', () => {
    expect(hideAfter({ live: false, video: { is: 'none' } })).toBe(5000);
    expect(hideAfter({ live: false, video: { is: 'none' }, liveWaiting: true })).toBe(1500);
  });
});

describe('live card', () => {
  it('says how you know them, and never carries a raw photo', () => {
    expect(liveCardOf(live('a', { follows: true }))?.channel).toBe('You follow @maya');
    expect(liveCardOf(live('a'))?.channel).toBe('@maya');
    expect(liveCardOf(live('a', { creatorAvatarUrl: 'data:image/png;base64,AA' }))?.avatarUrl).toBeNull();
    expect(liveCardOf(ordinary())).toBeNull();
  });
  it('stays out of that show and the broadcast screen only', () => {
    expect(hidesLiveCard('/stream/a?x=1', 'a')).toBe(true);
    expect(hidesLiveCard('/stream/ab', 'a')).toBe(false);
    expect(hidesLiveCard('/class/a', 'a')).toBe(true);
    expect(hidesLiveCard('/dashboard/go-live', 'a')).toBe(true);
    expect(hidesLiveCard('/', 'a')).toBe(false);
  });
  it('reads the account from a token', () => {
    const token = `h.${Buffer.from(JSON.stringify({ userId: 'u1' })).toString('base64url')}.s`;
    expect(userIdOf(token)).toBe('u1');
    expect(userIdOf('junk')).toBeNull();
    expect(userIdOf(null)).toBeNull();
  });
});

describe('the card for someone who does not follow them', () => {
  it('offers Follow only when the server said they do not follow, and never to owners', () => {
    expect(liveCardOf(live('a', { creatorId: 'c1', follows: false }))?.followId).toBe('c1');
    expect(liveCardOf(live('a', { creatorId: 'c1', follows: false, going: true }))?.followId).toBe('c1');
    expect(liveCardOf(live('a', { creatorId: 'c1', follows: true }))?.followId).toBeNull();
    expect(liveCardOf(live('a', { creatorId: 'c1' }))?.followId).toBeNull();
    expect(liveCardOf(live('a', { creatorId: 'c1', follows: false }, { type: 'owner_live' }))?.followId).toBeNull();
  });

  it('says a first live in full, and an ordinary one as before', () => {
    expect(spokenLive(liveCardOf(live('a', { firstLive: true, streamTitle: 'Set' }))!)).toBe('New on Be With Me: Maya is live for the first time. Come say hi.');
    expect(spokenLive(liveCardOf(live('a', { streamTitle: 'Set' }))!)).toBe('Maya is live now. Set');
    expect(liveCardOf(live('a'))?.first).toBe(false); // an older server says nothing
  });
});
