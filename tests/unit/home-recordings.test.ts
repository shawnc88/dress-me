// @vitest-environment jsdom
import { act, createElement } from '../../client/node_modules/react';
import { createRoot } from '../../client/node_modules/react-dom/client';
import { expect, it, vi } from 'vitest';

// Home left open: a recording that may no longer be watched leaves by itself.
// One that has only been pushed off the short list, or can't be asked about, stays.
const h = vi.hoisted(() => ({
  replies: {} as Record<string, any>,
  router: { pathname: '/', asPath: '/', query: { tab: 'for_you' } as Record<string, string>, isReady: true, events: { on: () => {}, off: () => {} }, push: () => {}, replace: async () => true, prefetch: async () => {} } as any,
}));
vi.mock('../../client/node_modules/next/router', () => ({ useRouter: () => h.router }));
vi.mock('../../client/node_modules/next/router.js', () => ({ useRouter: () => h.router }));
vi.mock('../../client/node_modules/next/head', () => ({ default: () => null }));
vi.mock('../../client/node_modules/next/head.js', () => ({ default: () => null }));
vi.mock('../../client/node_modules/next/dynamic', () => ({ default: () => () => null }));
vi.mock('../../client/node_modules/next/dynamic.js', () => ({ default: () => () => null }));
vi.mock('../../client/node_modules/next/link', () => ({ default: ({ children }: any) => children }));
vi.mock('../../client/node_modules/next/link.js', () => ({ default: ({ children }: any) => children }));
vi.mock('../../client/src/utils/api', async (real) => ({
  ...(await real<object>()),
  apiFetch: async (path: string) => {
    const reply = h.replies[path.split('?')[0]] ?? {};
    if (reply instanceof Error) throw reply;
    return reply;
  },
}));

const { default: Home } = await import('../../client/src/pages/index');
const { ApiError } = await import('../../client/src/utils/api');

it('takes away only the recordings the server no longer gives', async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  (window as any).matchMedia = () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {} });
  (window as any).ResizeObserver = (globalThis as any).ResizeObserver = class { observe() {} disconnect() {} unobserve() {} };
  Object.assign(HTMLMediaElement.prototype, { play: async () => {}, pause: () => {}, load: () => {} });
  const show = (id: string) => ({ id, title: `Show ${id}`, endedAt: new Date().toISOString(), seconds: 600, playbackId: `p_${id}`, thumbnailUrl: null, creator: { creatorId: id, userId: `u_${id}`, username: id, displayName: `Name ${id}`, avatarUrl: null } });
  h.replies = {
    '/api/feed/personalized': { forYou: [], photoPosts: [] },
    '/api/reels': { reels: [] },
    '/api/replays/recent': { replays: ['held', 'deleted', 'older', 'unsure'].map(show) },
  };
  const root = createRoot(document.body.appendChild(document.createElement('div')));
  const text = () => document.body.textContent ?? '';
  const back = async () => { await act(async () => { document.dispatchEvent(new Event('visibilitychange')); await new Promise((r) => setTimeout(r, 100)); }); };
  // Every card in turn, by the arrow keys: only those near the screen are drawn.
  const walk = async () => {
    let all = text();
    for (let i = 0; i < 4; i++) {
      await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' })); await new Promise((r) => setTimeout(r, 400)); });
      all += text();
    }
    return all;
  };
  await act(async () => { root.render(createElement(Home)); });
  await act(async () => { await new Promise((r) => setTimeout(r, 300)); });
  const before = await walk();
  for (const id of ['held', 'deleted', 'older', 'unsure']) expect(before).toContain(`Name ${id}`);

  h.replies['/api/replays/recent'] = new Error('offline');
  await back();
  h.replies['/api/replays/recent'] = { replays: [] };
  h.replies['/api/streams/held'] = { stream: { id: 'held', status: 'ENDED', replayUrl: null } };
  h.replies['/api/streams/deleted'] = new ApiError(404, 'Stream not found');
  h.replies['/api/streams/older'] = { stream: { id: 'older', status: 'ARCHIVED', replayUrl: 'https://stream.mux.com/p.m3u8' } };
  h.replies['/api/streams/unsure'] = new ApiError(500, 'x');
  await back();
  for (let i = 0; i < 4; i++) await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp' })); await new Promise((r) => setTimeout(r, 400)); });
  const after = await walk();
  for (const id of ['older', 'unsure']) expect(after).toContain(`Name ${id}`);
  for (const id of ['held', 'deleted']) expect(after).not.toContain(`Name ${id}`);
  await act(async () => { root.unmount(); });
}, 30_000);
