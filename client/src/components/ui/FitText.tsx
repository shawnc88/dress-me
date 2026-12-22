import { CSSProperties, ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';

const useIsoLayout = typeof window === 'undefined' ? useEffect : useLayoutEffect;

interface FitTextProps {
  children: ReactNode;
  /** Largest font size in px; it shrinks from here until the line fits its box. */
  max: number;
  min?: number;
  className?: string;
  style?: CSSProperties;
}

/** One line of text as large as its box allows. Size everything inside in `em`. */
export function FitText({ children, max, min = 56, className = '', style }: FitTextProps) {
  const box = useRef<HTMLSpanElement>(null);
  const line = useRef<HTMLSpanElement>(null);
  const [size, setSize] = useState(max);

  const fit = () => {
    if (!box.current || !line.current) return;
    const room = box.current.clientWidth;
    const now = parseFloat(getComputedStyle(line.current).fontSize);
    const width = line.current.scrollWidth;
    if (!room || !width || !now) return;
    // Width is proportional to size, so one step gets there. Half a px of slack for rounding.
    const next = Math.max(Math.min(min, max), Math.min(max, Math.floor(((room - 0.5) / width) * now * 2) / 2));
    setSize((s) => (Math.abs(s - next) < 0.75 ? s : next));
  };

  useIsoLayout(fit); // after every render: the words may have changed
  useEffect(() => {
    const ro = new ResizeObserver(fit);
    if (box.current) ro.observe(box.current);
    document.fonts?.ready.then(fit).catch(() => {});
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [max, min]);

  return (
    <span ref={box} className={`flex w-full min-w-0 ${className}`} style={style}>
      <span ref={line} className="flex flex-none whitespace-nowrap" style={{ fontSize: size }}>{children}</span>
    </span>
  );
}
