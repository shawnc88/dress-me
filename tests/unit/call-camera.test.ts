// @vitest-environment jsdom
import { act, createElement } from '../../client/node_modules/react';
import { createRoot, type Root } from '../../client/node_modules/react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The real call screen when no camera may be used.
const h = vi.hoisted(() => ({
  on: {} as Record<string, (p: any) => void>, replies: {} as Record<string, any>, cameras: [] as boolean[],
}));
vi.mock('../../client/src/utils/socket', () => ({
  connectSocket: () => ({ on: (e: string, f: any) => { h.on[e] = f; }, off: () => {} }),
}));
vi.mock('../../client/src/utils/api', () => ({
  apiFetch: async (path: string) => { const r = h.replies[path] ?? {}; if (r instanceof Error) throw r; return r; },
}));
vi.mock('../../client/src/components/touch', () => ({ DockablePiece: ({ children }: any) => children }));
vi.mock('../../client/node_modules/livekit-client', () => ({
  RoomEvent: {}, Track: { Kind: {}, Source: {} },
  Room: class {
    remoteParticipants = new Map([['x', {}]]);
    localParticipant = {
      setMicrophoneEnabled: async () => {}, setCameraEnabled: async (on: boolean) => { h.cameras.push(on); }, getTrackPublication: () => undefined,
    };
    on() { return this; }
    async connect() {} async disconnect() {} async startAudio() {}
  },
}));

const { CallHost } = await import('../../client/src/components/calls/CallHost');
const { startCall } = await import('../../client/src/lib/calls');
const OTHER = { id: 'o', username: 'other', displayName: 'Other', avatarUrl: null };
const THEM = "This person can't take video calls.";
let root: Root;
const wait = () => act(async () => { await new Promise((r) => setTimeout(r, 40)); });
const text = () => document.body.textContent ?? '';
const press = async (label: string) => {
  const b = document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  if (!b) throw new Error(`No ${label} in ${text()}`);
  await act(async () => { b.click(); });
  await wait();
};
const ring = async (kind: 'audio' | 'video', reply: unknown) => {
  h.replies['/api/calls/start'] = reply;
  await act(async () => { startCall(OTHER, kind); });
  await wait();
};
const placed = (noCamera: string | null) => ({ call: { id: 'c1' }, token: 't', wsUrl: 'w', noCamera });

describe('the call screen', () => {
  beforeEach(async () => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    (window as any).RTCPeerConnection = class {};
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: async () => ({}) } });
    localStorage.setItem('token', 't');
    Object.assign(h, { replies: {}, cameras: [] });
    const box = document.body.appendChild(document.createElement('div'));
    root = createRoot(box);
    await act(async () => { root.render(createElement(CallHost)); });
    await wait();
  });
  afterEach(async () => { await act(async () => { root.unmount(); }); document.body.innerHTML = ''; });

  it('says why in a voice call without a camera, and never turns the camera on', async () => {
    await ring('audio', placed(THEM));
    await press('Turn camera on');
    expect(text()).toContain(THEM);
    expect(h.cameras).toEqual([]);
  });

  it('a voice call between others still turns the camera on, until the server says no', async () => {
    await ring('audio', placed(null));
    await press('Turn camera on');
    expect(h.cameras).toEqual([true]);
    await press('Turn camera off');
    act(() => h.on['call:camera']({ callId: 'another', noCamera: THEM }));
    act(() => h.on['call:camera']({ callId: 'c1', noCamera: THEM }));
    await press('Turn camera on');
    expect(h.cameras).toEqual([true, false]);
    expect(text()).toContain(THEM);
  });

  it('shows the words that came with the end of a call, and the refusal of a new one', async () => {
    await ring('video', placed(null));
    act(() => h.on['call:ended']({ callId: 'c1', reason: 'ended', message: THEM }));
    expect(text()).toBe(THEM);
    await ring('video', placed(null));
    act(() => h.on['call:ended']({ callId: 'c1', reason: 'ended' }));
    expect(text()).toBe('Call ended');
    await ring('video', new Error(THEM));
    expect(text()).toBe(THEM);
  });
});
