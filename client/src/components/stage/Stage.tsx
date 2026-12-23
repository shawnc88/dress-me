import { ReactNode, Ref, useEffect, useState } from 'react';
import type { Hue } from '@/lib/hue';
import { useVisibleHeight } from '@/hooks/useVisibleHeight';

export type StageMode = 'watch' | 'preview' | 'room' | 'gifts' | 'camera' | 'poster' | 'keyboard';

interface StageProps {
  /** How tall the picture is. Change it freely: the picture is clipped and slid, never resized. */
  mode: StageMode;
  /**
   * The tallest mode this screen ever uses; `media` is laid out at that height
   * once and stays there. Defaults to `room` for the room modes, else `mode`.
   */
  largest?: StageMode;
  /** The <video>, <img> or poster. Direct <video>/<img> children fill the frame. */
  media: ReactNode;
  /** Landscape footage: show all of it on the ground colour. Never a blurred copy. */
  contain?: boolean;
  /** Where the face is, 0 top to 1 bottom. Decides which part survives a shorter picture. */
  focusY?: number;
  /** Header over the picture (name, close). Sits below the notch on the top scrim. */
  top?: ReactNode;
  /** Controls or words on the picture, resting on its bottom edge. */
  onPicture?: ReactNode;
  /** Darken the bottom of the picture. Only when `onPicture` holds text. */
  bottomScrim?: boolean;
  /** The visible picture's box, for measuring. */
  pictureRef?: Ref<HTMLDivElement>;
  /** <PeopleEdge>: faces cut by the picture's edge, names in the apron. */
  edge?: ReactNode;
  /** Everything under the picture. A flex column that fills the space left. */
  apron?: ReactNode;
  /** The app's tab bar is showing on this screen. */
  tabBar?: boolean;
  /** Picture state. `still` stays visible until the video plays. */
  state?: 'loading' | 'playing' | 'stalled' | 'failed';
  still?: string | null;
  /** The color of the strip under the picture, and behind the picture's round corners: the creator's own. */
  hue?: Hue | 'green';
}

const EASE = 'cubic-bezier(.2,.8,.2,1)';
const TAB = 'var(--tabbar-h)';

/** Picture height per mode as a CSS length. `H` is the usable screen height. */
function heightOf(mode: StageMode, H: string, visible: string, tabBar: boolean): string {
  const tab = tabBar ? TAB : '0px';
  if (mode === 'keyboard') return `max(180px, calc(${visible} - 190px))`;
  const h = {
    watch: `min(calc(var(--stage-w) * 16 / 9), calc(${H} - 67px - ${tab}))`,
    preview: `min(568px, calc(${H} - 192px - ${tab}))`,
    room: `calc(${H} - 316px)`,
    gifts: `calc(${H} - 444px)`,
    camera: `calc(${H} - 168px)`,
    poster: `clamp(430px, calc(${H} * .533), 450px)`,
  }[mode];
  return `max(220px, ${h})`;
}

/**
 * The app's main frame: an uncovered picture, and an apron beneath it that
 * holds everything else. Fills the screen; use it as the page's only child.
 */
export function Stage({
  mode, largest, media, contain, focusY = 0.35, top, onPicture, bottomScrim, pictureRef, edge, apron, tabBar = false,
  state = 'playing', still, hue,
}: StageProps) {
  const v = useVisibleHeight();
  const H = v.full ? `${v.full}px` : '100dvh';
  const visible = v.height ? `${v.height}px` : '100dvh';
  const h = heightOf(mode, H, visible, tabBar);
  const roomy = mode === 'gifts' || mode === 'keyboard';
  const max = heightOf(largest ?? (roomy ? 'room' : mode), H, H, tabBar);

  // Until the screen has been measured nothing may animate into place.
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!v.full) return;
    const id = requestAnimationFrame(() => setReady(true));
    return () => cancelAnimationFrame(id);
  }, [v.full]);
  const move = (prop: string) => (ready ? `${prop} 260ms ${EASE}` : 'none');

  // A short stall is not worth words; after 4 s it is.
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (state !== 'stalled') { setSlow(false); return; }
    const t = setTimeout(() => setSlow(true), 4000);
    return () => clearTimeout(t);
  }, [state]);
  const note = state === 'failed' ? "This video can't play right now" : slow ? 'Reconnecting' : null;

  return (
    <section
      data-hue={hue}
      className={`fixed inset-x-0 z-10 mx-auto overflow-hidden text-primary ${hue ? 'on-deep' : 'bg-ground'}`}
      style={{
        ['--stage-w' as string]: 'min(100vw, 430px)',
        ['--stage-h' as string]: h,
        ['--stage-max' as string]: `max(${max}, ${h})`,
        ['--stage-cut' as string]: 'calc(var(--stage-max) - var(--stage-h))',
        width: 'var(--stage-w)',
        top: v.offsetTop,
        height: visible,
      }}
    >
      {/* The frame is always as tall as it will ever be; only the clip moves. */}
      <div
        className="on-ground absolute inset-x-0 top-0"
        style={{
          height: 'var(--stage-max)',
          clipPath: 'inset(0 0 var(--stage-cut) 0 round 0 0 28px 28px)',
          transition: move('clip-path'),
          background: contain ? 'rgb(var(--ink-950))' : 'rgb(var(--ink-900))',
        }}
      >
        <div
          className={`absolute inset-0 [&>img]:h-full [&>img]:w-full [&>video]:h-full [&>video]:w-full ${
            contain ? '[&>img]:object-contain [&>video]:object-contain' : '[&>img]:object-cover [&>video]:object-cover'
          }`}
          style={{
            transform: `translateY(calc(var(--stage-cut) * ${-Math.min(1, Math.max(0, focusY))}))`,
            transition: move('transform'),
          }}
        >
          {media}
          {still && state !== 'playing' && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={still} alt="" className="absolute inset-0" draggable={false} />
          )}
        </div>
        {top && <div className="scrim-top" />}
      </div>

      <div ref={pictureRef} className="pointer-events-none absolute inset-x-0 top-0 z-0" style={{ height: 'var(--stage-h)' }} />

      {/* These ride the picture's bottom edge. */}
      <div
        className="pointer-events-none absolute inset-x-0 top-0 h-0"
        style={{ transform: 'translateY(var(--stage-h))', transition: move('transform') }}
      >
        {bottomScrim && <div className="scrim-bottom rounded-b-[28px]" />}
        {onPicture && <div className="on-ground absolute inset-x-4 bottom-4 [&>*]:pointer-events-auto">{onPicture}</div>}
        {edge && <div className="pointer-events-auto absolute inset-x-0 -top-[45px] z-10">{edge}</div>}
      </div>

      {top && (
        <div className="on-ground absolute inset-x-4 z-20" style={{ top: 'calc(env(safe-area-inset-top, 0px) + 7px)' }}>{top}</div>
      )}

      <div
        className="absolute inset-x-0 top-0 flex flex-col px-4"
        style={{
          transform: 'translateY(var(--stage-h))',
          height: `calc(${visible} - var(--stage-h) - ${tabBar ? TAB : '0px'})`,
          transition: move('transform'),
        }}
      >
        {note && <p role="status" className="pt-3 text-body text-secondary">{note}</p>}
        {/* New apron content fades in; the picture keeps moving underneath it. */}
        <div key={mode === 'keyboard' ? 'room' : mode} className="flex min-h-0 flex-1 flex-col" style={{ animation: ready ? 'stageFade 160ms linear' : undefined }}>
          {apron}
        </div>
      </div>
    </section>
  );
}
