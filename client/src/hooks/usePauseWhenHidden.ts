import { useEffect } from 'react';

type Playable = HTMLMediaElement & { paused: boolean };

/**
 * Stop every video and sound when the app leaves the screen (home button, app
 * switcher, locked phone, another tab) and pick up where it was on return.
 * Without this the iOS app kept playing a reel's audio after it was closed.
 */
export function usePauseWhenHidden() {
  useEffect(() => {
    const stopped = new Set<Playable>();

    // <mux-player> keeps its <video> in a shadow root, so it is listed itself;
    // it has the same paused / pause() / play() as a media element.
    const media = () =>
      Array.from(document.querySelectorAll('video, audio, mux-player')) as unknown as Playable[];

    const hide = () => {
      for (const el of media()) {
        if (el.paused) continue;
        stopped.add(el);
        try { el.pause(); } catch {}
      }
    };

    const show = () => {
      for (const el of stopped) {
        if (!el.isConnected) continue;
        try { void Promise.resolve(el.play()).catch(() => {}); } catch {}
      }
      stopped.clear();
    };

    const onVisibility = () => (document.hidden ? hide() : show());
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', hide);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', hide);
    };
  }, []);
}
