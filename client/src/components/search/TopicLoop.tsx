import { useCallback, useEffect, useRef, useState } from 'react';
import { useReducedMotion } from 'framer-motion';
import { categoryHue } from '@/lib/hue';
import { DRIFT, REST_MS, coast, reveal, wrap } from '@/lib/topicLoop';

interface Topic { id: string; label: string }

/** Topics fade in and out at the ends of the row instead of being cut off. */
const EDGE = 14;
const FADE = `linear-gradient(to right, transparent, #000 ${EDGE}px, #000 calc(100% - ${EDGE}px), transparent)`;

const chip = (on: boolean) =>
  `h-11 min-w-[44px] flex-none whitespace-nowrap rounded-full px-3.5 text-chat transition-opacity duration-[90ms] active:opacity-60 ${
    on ? 'on-field font-[650]' : 'text-tertiary'
  }`;

/**
 * The topics on Search. They go round by themselves in a loop with no end, and
 * a finger can push them either way. "All" stays put on the left. The loop
 * holds still while it is touched, and while a topic is picked, so the picked
 * one stays in view. With reduced motion it only moves under a finger.
 *
 * Moved with a transform, not scrollLeft: iPhones round scrollLeft to whole
 * pixels, which makes a slow drift stutter.
 */
export function TopicLoop({ topics, value, onPick }: { topics: Topic[]; value: string; onPick: (id: string) => void }) {
  const still = useReducedMotion();
  const box = useRef<HTMLDivElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const first = useRef<HTMLDivElement>(null);
  const [loops, setLoops] = useState(false);
  const at = useRef(0);
  const size = useRef({ set: 0, box: 0 });
  const speed = useRef(0);
  const restUntil = useRef(0);
  const hold = useRef(false);
  /** What is left to slide, so a topic picked at the edge comes fully into view. */
  const slide = useRef(0);
  const drag = useRef<{ id: number; x: number; from: number; lastX: number; lastT: number; moved: boolean } | null>(null);
  const swallow = useRef(false);

  const place = useCallback((next: number) => {
    const { set, box: seen } = size.current;
    // Too few topics to go round: nothing to loop, so it only slides to its ends.
    at.current = set > seen ? wrap(next, set) : Math.max(0, Math.min(next, Math.max(0, set - seen)));
    if (track.current) track.current.style.transform = `translate3d(${-at.current}px,0,0)`;
  }, []);

  const key = topics.map((t) => t.id).join();
  useEffect(() => {
    const measure = () => {
      if (!box.current || !first.current) return;
      size.current = { set: first.current.offsetWidth, box: box.current.clientWidth };
      setLoops(size.current.set > size.current.box);
      place(at.current);
    };
    measure();
    const ro = new ResizeObserver(measure);
    if (box.current) ro.observe(box.current);
    if (first.current) ro.observe(first.current);
    return () => ro.disconnect();
  }, [key, place]);

  useEffect(() => {
    let frame = 0;
    let last = 0;
    const tick = (now: number) => {
      // A phone coming back from sleep must not jump the row.
      const dt = last ? Math.min(now - last, 50) : 0;
      last = now;
      if (!drag.current) {
        if (Math.abs(slide.current) > 0.5) {
          const step = slide.current * (still ? 1 : 1 - Math.exp(-dt / 90));
          slide.current -= step;
          place(at.current + step);
        } else if (Math.abs(speed.current) > 0.02) {
          place(at.current + speed.current * dt);
          speed.current = coast(speed.current, dt);
          restUntil.current = now + REST_MS;
        } else if (loops && !still && !value && !hold.current && now > restUntil.current) {
          place(at.current + (DRIFT * dt) / 1000);
        }
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [loops, still, value, place]);

  const release = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    drag.current = null;
    // Held still before letting go: no throw.
    if (!d.moved || e.timeStamp - d.lastT > 80) speed.current = 0;
    restUntil.current = performance.now() + REST_MS;
  };

  const row = (copy: boolean) => (
    <div ref={copy ? undefined : first} aria-hidden={copy || undefined} className="flex flex-none gap-1 pr-1">
      {topics.map((t) => (
        <button
          key={t.id}
          type="button"
          tabIndex={copy ? -1 : undefined}
          onClick={(e) => {
            const b = e.currentTarget;
            slide.current = reveal(at.current, b.offsetLeft - EDGE, b.offsetWidth + EDGE * 2, size.current.box) - at.current;
            onPick(value === t.id ? '' : t.id);
          }}
          onFocus={(e) => {
            if (copy || !e.currentTarget.matches(':focus-visible')) return;
            hold.current = true;
            speed.current = 0;
            if (box.current) box.current.scrollLeft = 0;
            place(reveal(at.current, e.currentTarget.offsetLeft - EDGE, e.currentTarget.offsetWidth + EDGE * 2, size.current.box));
          }}
          onBlur={() => { hold.current = false; }}
          aria-pressed={value === t.id}
          data-hue={categoryHue(t.id)}
          className={chip(value === t.id)}
        >
          {t.label}
        </button>
      ))}
    </div>
  );

  return (
    <div role="group" aria-label="Category" className="mx-auto flex max-w-[630px] gap-1 pb-1.5 pl-4 pt-2.5">
      <button type="button" onClick={() => onPick('')} aria-pressed={!value} data-hue={categoryHue('')} className={chip(!value)}>All</button>
      <div
        ref={box}
        className="topic-loop min-w-0 flex-1 select-none overflow-hidden"
        style={{ touchAction: 'pan-y', maskImage: FADE, WebkitMaskImage: FADE }}
        onScroll={(e) => { e.currentTarget.scrollLeft = 0; }}
        onPointerEnter={(e) => { if (e.pointerType === 'mouse') hold.current = true; }}
        onPointerLeave={(e) => {
          if (e.pointerType === 'mouse') hold.current = false;
          // Not captured yet, so its release would land somewhere else.
          if (!drag.current?.moved) release(e);
        }}
        onPointerDown={(e) => {
          if (e.button !== 0 || drag.current) return;
          swallow.current = false;
          speed.current = 0;
          slide.current = 0;
          drag.current = { id: e.pointerId, x: e.clientX, from: at.current, lastX: e.clientX, lastT: e.timeStamp, moved: false };
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d || d.id !== e.pointerId) return;
          if (!d.moved) {
            if (Math.abs(e.clientX - d.x) < 6) return;
            d.moved = true;
            swallow.current = true;
            e.currentTarget.setPointerCapture(e.pointerId);
          }
          const dt = Math.max(1, e.timeStamp - d.lastT);
          speed.current = speed.current * 0.4 + ((d.lastX - e.clientX) / dt) * 0.6;
          d.lastX = e.clientX;
          d.lastT = e.timeStamp;
          place(d.from + d.x - e.clientX);
        }}
        onPointerUp={release}
        onPointerCancel={release}
        // Pushing the row along is not picking a topic.
        onClickCapture={(e) => { if (swallow.current) { swallow.current = false; e.preventDefault(); e.stopPropagation(); } }}
      >
        <div ref={track} className="flex w-max will-change-transform">
          {row(false)}
          {loops && row(true)}
        </div>
      </div>
    </div>
  );
}
