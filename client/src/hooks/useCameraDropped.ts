import { useEffect, useRef, useState } from 'react';

/** The picture reaches viewers some seconds after it is really back. */
const STILL_ON_ITS_WAY_MS = 6000;

/** When the host's camera stopped, on this phone's clock, until its picture is here again. */
export function useCameraDropped(camera: { goneForMs: number } | null | undefined): number | null {
  const [since, setSince] = useState<number | null>(null);
  const goneFor = useRef(0);
  if (camera) goneFor.current = camera.goneForMs;
  const gone = !!camera;
  useEffect(() => {
    if (gone) { setSince((s) => s ?? Date.now() - goneFor.current); return; }
    const t = setTimeout(() => setSince(null), STILL_ON_ITS_WAY_MS);
    return () => clearTimeout(t);
  }, [gone]);
  return since;
}
