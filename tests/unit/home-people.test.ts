// @vitest-environment jsdom
import { act, createElement } from '../../client/node_modules/react';
import { createRoot } from '../../client/node_modules/react-dom/client';
import { expect, it, vi } from 'vitest';

// Home > Following with nobody followed: the people to follow come from the
// server's own list, never from whoever happens to be in the feed.
const h = vi.hoisted(() => ({
  replies: {} as Record<string, any>,
  router: { pathname: '/', asPath: '/', query: { tab: 'following' } as Record<string, string>, isReady: true, events: { on: () => {}, off: () => {} }, push: () => {}, replace: async () => true, prefetch: async () => {} } as any,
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
  ...(await real<object>()), apiFetch: async (path: string) => h.replies[path.split('?')[0]] ?? {},
}));

const { default: Home } = await import('../../client/src/pages/index');

it('suggests who the server lists, real people before our own, and not everyone in the feed', async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  (window as any).matchMedia = () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {} });
  (window as any).ResizeObserver = (globalThis as any).ResizeObserver = class { observe() {} disconnect() {} unobserve() {} };
  Object.assign(HTMLMediaElement.prototype, { play: async () => {}, pause: () => {}, load: () => {} });
  const clip = (id: string) => ({ id: `r_${id}`, creatorId: id, videoUrl: 'https://x.test/v.mp4', createdAt: new Date().toISOString(), creator: { id: `u_${id}`, username: id, displayName: `Name ${id}`, avatarUrl: null } });
  const person = (id: string) => ({ creatorId: id, username: id, displayName: `Name ${id}`, avatarUrl: null });
  h.replies = {
    '/api/feed/personalized': { forYou: [clip('onlyinfeed'), clip('listed')], photoPosts: [] },
    '/api/reels': { reels: [] },
    '/api/replays/recent': { replays: [] },
    '/api/creators/new': { people: [] },
    '/api/creators/recent': { people: [person('bwm.house'), person('listed')] },
  };
  const root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () => { root.render(createElement(Home)); });
  await act(async () => { await new Promise((r) => setTimeout(r, 300)); });
  const tab = [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((t) => /Following/.test(t.textContent ?? ''))!;
  await act(async () => { tab.click(); });
  await act(async () => { await new Promise((r) => setTimeout(r, 100)); });
  const text = document.body.textContent ?? '';
  expect(text).toContain('Follow a few people');
  expect(text).toContain('Name listed');
  expect(text).not.toContain('Name onlyinfeed');
  expect(text).not.toContain('Name bwm.house');
  await act(async () => { root.unmount(); });
});
