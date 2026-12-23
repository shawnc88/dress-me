import { useEffect, useRef, useState } from 'react';
import type { CameraNews } from '@/lib/cameraDrop';

/** The picture reaches viewers some seconds after it is really back. */
const STILL_ON_ITS_WAY_MS = 6000;

interface Dropped { showId?: string; since: number; why: CameraNews['why'] }

/** When this show's picture stopped, on this phone's clock, until it is here again. */
export function useCameraDropped(showId: string | undefined, camera: CameraNews | null | undefined): Dropped | null {
  const [dropped, setDropped] = useState<Dropped | null>(null);
  const goneFor = useRef(0);
  if (camera) goneFor.current = camera.goneForMs;
  const gone = !!camera;
  const why = camera?.why;
  useEffect(() => {
    if (gone) {
      setDropped((d) => ({ showId, since: d?.showId === showId ? d!.since : Date.now() - goneFor.current, why }));
      return;
    }
    const t = setTimeout(() => setDropped(null), STILL_ON_ITS_WAY_MS);
    return () => clearTimeout(t);
  }, [showId, gone, why]);
  // The wait belongs to the show it was for, not to the next one they open.
  return dropped?.showId === showId ? dropped : null;
}
