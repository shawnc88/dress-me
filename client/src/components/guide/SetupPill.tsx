import { useGuideStore } from '@/store/guideStore';
import { TOUR_ROWS } from './tours';

/** The way back into set-up, on the empty part of your own cover. Gone when everything is done. */
export function SetupPill() {
  const { checklist, sheetOpen, tour, openSheet } = useGuideStore();
  const left = checklist ? TOUR_ROWS.filter((r) => !checklist[r.id]).length : 0;
  if (!left || sheetOpen || tour) return null;
  return (
    <button type="button" onClick={openSheet} className="q-btn q-btn-quiet no-select !absolute left-3 top-3 z-10">
      Finish setting up
      <span className="font-normal text-secondary">{left} left</span>
    </button>
  );
}
