// @vitest-environment jsdom
import { act, createElement } from '../../client/node_modules/react';
import { createRoot } from '../../client/node_modules/react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CameraDropped } from '../../client/src/components/creator/CameraDropped';
import { useCameraDropped } from '../../client/src/hooks/useCameraDropped';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let root: any;
let box: HTMLElement;
const draw = (el: any) => act(() => root.render(el));
beforeEach(() => { vi.useFakeTimers(); box = document.createElement('div'); root = createRoot(box); });
afterEach(() => { act(() => root.unmount()); vi.useRealTimers(); });

describe('the line viewers see', () => {
  const Room = ({ id, camera }: any) => createElement('p', null, useCameraDropped(id, camera) ? 'dropped' : 'fine');
  const gone = { goneForMs: 5000, endsInMs: 90_000, why: 'camera' };
  it('waits for the picture to arrive, but never follows them into another room', () => {
    draw(createElement(Room, { id: 'ava', camera: gone }));
    expect(box.textContent).toBe('dropped');
    draw(createElement(Room, { id: 'ava', camera: null }));
    expect(box.textContent).toBe('dropped');
    draw(createElement(Room, { id: 'gus', camera: null }));
    expect(box.textContent).toBe('fine');
    draw(createElement(Room, { id: 'ava', camera: gone }));
    draw(createElement(Room, { id: 'ava', camera: null }));
    act(() => { vi.advanceTimersByTime(6000); });
    expect(box.textContent).toBe('fine');
  });
});

describe('the notice on the host\u2019s screen', () => {
  const card = (props: object) => {
    draw(createElement(CameraDropped, {
      drop: { since: Date.now(), kind: 'camera', fixing: false, note: '' }, cameraOff: false, live: true, startError: '', endsAt: Date.now() + 90_000, compact: false, top: 0, onFix: () => {}, ...props,
    }));
    return box.textContent!;
  };
  it('counts down while live', () => {
    expect(card({})).toContain('Viewers can\u2019t see you. Your show ends in 1:30Turn camera back on');
  });
  it('before the show is live it claims no viewers and no end, and keeps the real error', () => {
    const text = card({ live: false, startError: 'Your show didn\u2019t start.', endsAt: null });
    expect(text).toContain('Your camera stopped');
    expect(text).toContain('Your show didn\u2019t start.');
    expect(text).not.toMatch(/Viewers|ends in|is ending/);
    expect(box.querySelector('button')!.textContent).toBe('Turn camera back on');
  });
  it('says when the fault is ours, and gives nothing to press', () => {
    const text = card({ drop: { since: 0, kind: 'ours', fixing: false, note: '' } });
    expect(text).toContain('The problem is on our side.');
    expect(text).toContain('Your show ends in 1:30');
    expect(box.querySelector('button')).toBeNull();
  });
});
