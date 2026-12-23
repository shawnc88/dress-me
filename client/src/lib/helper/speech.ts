import { useCallback, useEffect, useRef, useState } from 'react';
import { isNative } from '@/utils/platform';

/**
 * Talking straight to the page, where the browser can really do it.
 *
 * Checked 2026-12 (WebKit source, WebKit bugs 225298 and 239816, caniuse):
 *  - Our phone app: no. WebKit refuses speech recognition in a web view unless
 *    the app has NSSpeechRecognitionUsageDescription in its Info.plist, and
 *    ours does not. We never ask there: no prompt, no error, no button.
 *  - An iPhone home-screen app and other apps' built-in browsers: no.
 *  - Safari on iPhone (14.5 and later) and Mac, Chrome and Edge: yes.
 * Everyone else, and everyone when this fails, has the microphone on their own
 * keyboard, which needs nothing from us.
 */

/** Whether to show our own microphone button, from what the browser says it is. */
export function canTalk(w: { native: boolean; api: boolean; ua: string; standalone: boolean; touchMac?: boolean }): boolean {
  if (w.native || !w.api) return false;
  const ios = /iPhone|iPad|iPod/.test(w.ua) || !!w.touchMac;
  if (ios) return !w.standalone && /Version\/[\d.]+.* Safari\//.test(w.ua) && !/CriOS|FxiOS|EdgiOS|OPiOS|GSA|DuckDuckGo|FBAN|FBAV|Instagram|TikTok|musical_ly|Snapchat|Line\//.test(w.ua);
  if (/Android/.test(w.ua)) return /Chrome\//.test(w.ua) && !/; wv\)|FBAN|FBAV|Instagram|TikTok|musical_ly|Snapchat|SamsungBrowser/.test(w.ua);
  return /Chrome\/|Safari\//.test(w.ua) && !/Firefox|OPR\//.test(w.ua);
}

type Recognizer = {
  lang: string; interimResults: boolean; continuous: boolean; maxAlternatives: number;
  start(): void; stop(): void; abort(): void;
  onresult: ((e: any) => void) | null; onerror: ((e: any) => void) | null; onend: (() => void) | null;
};
const maker = (): (new () => Recognizer) | undefined =>
  typeof window === 'undefined' ? undefined : (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition;

/** `text` while they talk; `onDone` once with the whole of it. */
export function useTalking({ onText, onDone }: { onText: (t: string) => void; onDone: (t: string) => void }) {
  const [able, setAble] = useState(false);
  const [listening, setListening] = useState(false);
  const [problem, setProblem] = useState('');
  const rec = useRef<Recognizer | null>(null);
  const on = useRef({ onText, onDone });
  on.current = { onText, onDone };

  useEffect(() => {
    setAble(canTalk({
      native: isNative(), api: !!maker(), ua: navigator.userAgent,
      standalone: (navigator as any).standalone === true || !!window.matchMedia?.('(display-mode: standalone)').matches,
      touchMac: /Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1,
    }));
    return () => { const r = rec.current; rec.current = null; r?.abort(); };
  }, []);

  const quit = useCallback(() => { const r = rec.current; rec.current = null; setListening(false); r?.abort(); }, []);
  const finish = useCallback(() => { rec.current?.stop(); }, []);
  const start = useCallback(() => {
    const Make = maker();
    if (!Make || rec.current) return;
    const r = new Make();
    rec.current = r;
    let heard = '';
    r.lang = /^en\b/i.test(navigator.language) ? navigator.language : 'en-US';
    r.interimResults = true; r.continuous = false; r.maxAlternatives = 1;
    r.onresult = (e) => {
      if (rec.current !== r) return;
      heard = Array.from(e.results as ArrayLike<any>).map((x) => x[0].transcript).join(' ').replace(/\s+/g, ' ').trim();
      on.current.onText(heard);
    };
    r.onerror = (e) => {
      if (rec.current !== r || e.error === 'aborted') return;
      if (e.error === 'no-speech') { setProblem("I didn't hear anything. Try again, or type it."); return; }
      // Refused, or this browser cannot after all: the keyboard always works, so step aside.
      setAble(false);
      setProblem(e.error === 'not-allowed' ? "The microphone is off for this page. Use the one on your keyboard, or type it." : "Talking doesn't work in this browser. Use the microphone on your keyboard, or type it.");
    };
    // iPhones do not always mark the last words as final, so the end is what counts.
    r.onend = () => {
      if (rec.current !== r) return;
      rec.current = null;
      setListening(false);
      if (heard) on.current.onDone(heard);
    };
    setProblem('');
    setListening(true);
    try { r.start(); } catch { rec.current = null; setListening(false); setAble(false); }
  }, []);

  return { able, listening, problem, start, finish, quit, clear: useCallback(() => setProblem(''), []) };
}

// ── Reading answers aloud: the phone's own voice, only when they turned it on ──

const KEY = 'bwm.helper.aloud';
export const canSpeak = () => typeof window !== 'undefined' && 'speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined';

export function useAloud() {
  const [able, setAble] = useState(false);
  const [on, setOn] = useState(false);
  useEffect(() => {
    if (!canSpeak()) return;
    setAble(true);
    try { setOn(localStorage.getItem(KEY) === '1'); } catch {}
    return () => { try { window.speechSynthesis.cancel(); } catch {} };
  }, []);
  const hush = useCallback(() => { if (canSpeak()) try { window.speechSynthesis.cancel(); } catch {} }, []);
  const speak = useCallback((text: string) => {
    if (!canSpeak()) return;
    try {
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'en-US';
      window.speechSynthesis.speak(u);
    } catch {}
  }, []);
  const toggle = useCallback(() => {
    setOn((was) => {
      try { localStorage.setItem(KEY, was ? '0' : '1'); } catch {}
      return !was;
    });
    // From the tap itself: iPhones only let a page speak after one.
    if (on) hush(); else speak('I will read answers aloud.');
  }, [on, hush, speak]);
  return { able, on, toggle, speak, hush };
}
