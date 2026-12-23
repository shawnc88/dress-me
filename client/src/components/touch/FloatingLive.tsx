import { useEffect, useRef, type ReactNode } from 'react';
import DockablePiece from './DockablePiece';

export interface FloatingLiveProps {
  creatorName: string;
  onReturn: () => void;
  onClose: () => void;
  /** Keep clear of the tab bar and header. */
  insets?: { top?: number; right?: number; bottom?: number; left?: number };
  /** The live video element, owned above the router so it never remounts. */
  children: ReactNode;
}
const SIZE = { w: 112, h: 168 };
let open = 0;
/** Shell only. Show it after someone chooses "Keep watching", never by itself. */
export default function FloatingLive({ creatorName, onReturn, onClose, insets, children }: FloatingLiveProps) {
  const area = useRef<HTMLDivElement>(null);
  useEffect(() => { open++; if (open > 1) console.warn('FloatingLive: only one at a time'); return () => { open--; }; }, []);
  return (
    <div ref={area} className="pointer-events-none fixed inset-0 z-50">
      <div className="pointer-events-auto contents">
        <DockablePiece id="floating-live" label={`${creatorName}, live. Tap to go back`} size={SIZE} bounds={area} insets={insets} defaultCorner="br" onTap={onReturn} onClose={onClose}>
          <div className="relative h-full w-full">{children}
            <span className="absolute bottom-0 left-0 max-w-full truncate rounded-tr-lg bg-[#07060E] px-2 py-1 text-[13px] font-semibold text-white">{creatorName}</span>
          </div>
        </DockablePiece>
      </div>
    </div>
  );
}
