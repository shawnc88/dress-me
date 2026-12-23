import { X } from 'lucide-react';
import Link from 'next/link';
import { goBack } from '@/lib/back';
import type { Hue } from '@/lib/hue';

/** The one place to start something. A page of its own at /studio, and a panel in the home pager. */
export function StudioHub({ onClose }: { onClose?: () => void }) {
  return (
    // The tab bar stays over this screen, so the list ends above it.
    <div
      className="absolute inset-0 overflow-y-auto bg-ground text-primary"
      style={{ paddingTop: 'calc(env(safe-area-inset-top, 0px) + 7px)', paddingBottom: 'calc(var(--tabbar-h) + 16px)' }}
    >
      <div className="mx-auto max-w-[430px] px-4">
        <div className="flex justify-end">
          <button type="button" onClick={() => (onClose ? onClose() : goBack('/'))} aria-label="Close" className="top-action -mr-2.5">
            <X className="h-[26px] w-[26px]" strokeWidth={1.9} />
          </button>
        </div>
        <h1 className="t-h1 pb-4 pt-5">Create</h1>
        <div className="flex flex-col gap-2">
          <Key hue="ember" name="Go live" detail="Your camera opens first. Only you see it until you start." href="/dashboard/go-live" guide="studio-cta-live" />
          <Key hue="plum" name="Schedule a show" detail="Pick a night, so people know when to come. Classes too." href="/dashboard/go-live?schedule=1" guide="studio-cta-class" />
          <Key hue="teal" name="Post a clip" detail="A short video for Home." href="/create-reel" guide="studio-cta-reel" />
          <Key hue="pink" name="Post a photo" detail="For your page and your followers." href="/create" guide="studio-cta-post" />
        </div>
      </div>
    </div>
  );
}

/** One job, as a big flat key. */
function Key({ hue, name, detail, href, guide }: { hue: Hue; name: string; detail: string; href: string; guide: string }) {
  return (
    <Link
      href={href}
      data-guide={guide}
      data-hue={hue}
      className="on-field no-select flex min-h-[96px] flex-col justify-center rounded-2xl px-4 py-3 transition-opacity duration-[90ms] active:opacity-85"
    >
      <span className="t-key !text-[34px] !leading-[34px]">{name}</span>
      <span className="mt-1.5 text-body">{detail}</span>
    </Link>
  );
}
