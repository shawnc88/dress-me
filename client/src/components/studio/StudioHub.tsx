import { X } from 'lucide-react';
import { Row } from '@/components/ui/Row';
import { goBack } from '@/lib/back';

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
        <div className="[&>a]:min-h-[84px]">
          <Row title="Go live" detail="Your camera opens first. Only you see it until you start." href="/dashboard/go-live" guide="studio-cta-live" />
          <Row title="Schedule a show" detail="Pick a night, so people know when to come. Classes too." href="/dashboard/go-live?schedule=1" guide="studio-cta-class" />
          <Row title="Post a clip" detail="A short video for Home." href="/create-reel" guide="studio-cta-reel" />
          <Row title="Post a photo" detail="For your page and your followers." href="/create" guide="studio-cta-post" />
        </div>
      </div>
    </div>
  );
}
