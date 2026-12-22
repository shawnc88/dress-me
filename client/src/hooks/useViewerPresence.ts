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
    const leave = () => { if (sessionId) post(`${streamId}/leave`, { sessionId }, true).catch(() => {}); };

    post(`${streamId}/join`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!data?.sessionId) return;
        sessionId = data.sessionId;
        if (gone) { leave(); return; } // left before the answer came back
        track('stream_joined', { streamId });
      })
      .catch(() => {});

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
      leave();
    };
  }, [streamId]);

  return { viewerCount };
}
