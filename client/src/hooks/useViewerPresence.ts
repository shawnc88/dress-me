import { useEffect, useState } from 'react';
import { track } from '@/lib/analytics';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

function post(path: string, body?: object, keepalive = false) {
  const token = localStorage.getItem('token');
  return fetch(`${API_URL}/api/engagement/${path}`, {
    method: 'POST',
    keepalive, // lets "leave" finish while the page is going away
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body && JSON.stringify(body),
  });
}

/** Counts this viewer in the room while mounted, and reads the room's count. */
export function useViewerPresence(streamId: string | undefined) {
  const [viewerCount, setViewerCount] = useState(0);

  useEffect(() => {
    if (!streamId) return;
    let sessionId: string | null = null;
    let gone = false;
    let told = false; // one stream_joined per visit
    // Leaving is final for a session: coming back starts a new one.
    const leave = () => {
      if (sessionId) post(`${streamId}/leave`, { sessionId }, true).catch(() => {});
      sessionId = null;
    };
    const join = () => {
      gone = false;
      post(`${streamId}/join`)
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          if (!data?.sessionId) return;
          leave(); // never two at once
          sessionId = data.sessionId;
          if (gone) { leave(); return; } // left before the answer came back
          if (!told) { told = true; track('stream_joined', { streamId }); }
        })
        .catch(() => {});
    };
    join();

    // Closing the tab or the app never unmounts the page. A page kept in
    // memory can come back, and then it joins again.
    const onHide = () => { gone = true; leave(); };
    const onShow = (e: PageTransitionEvent) => { if (e.persisted) join(); };
    window.addEventListener('pagehide', onHide);
    window.addEventListener('pageshow', onShow);

    // Heartbeat: the server drops anyone it has not heard from for 45 s.
    const ping = () => { if (sessionId) post(`${streamId}/ping`, { sessionId }).catch(() => {}); };
    const pingTimer = setInterval(ping, 15000);
    // Timers sleep with the phone: say "still here" as soon as it wakes.
    const onVisible = () => { if (!document.hidden) ping(); };
    document.addEventListener('visibilitychange', onVisible);

    const fetchCount = () => {
      fetch(`${API_URL}/api/engagement/${streamId}/viewer-count`)
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => { if (data && !gone) setViewerCount(data.count); })
        .catch(() => {});
    };
    fetchCount();
    const countTimer = setInterval(fetchCount, 10000);

    return () => {
      gone = true;
      clearInterval(pingTimer);
      clearInterval(countTimer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('pagehide', onHide);
      window.removeEventListener('pageshow', onShow);
      leave();
    };
  }, [streamId]);

  return { viewerCount };
}
