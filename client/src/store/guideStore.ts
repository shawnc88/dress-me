import { create } from 'zustand';

export type TourId = 'photo' | 'post' | 'reel' | 'live';

export interface Checklist {
  isCreator: boolean;
  photo: boolean;
  post: boolean;
  reel: boolean;
  live: boolean;
}

interface GuideState {
  /** The walkthrough being pointed out right now, if any. */
  tour: TourId | null;
  sheetOpen: boolean;
  checklist: Checklist | null;
  start: (tour: TourId) => void;
  stop: () => void;
  openSheet: () => void;
  closeSheet: () => void;
  setChecklist: (c: Checklist | null) => void;
}

export const useGuideStore = create<GuideState>((set) => ({
  tour: null,
  sheetOpen: false,
  checklist: null,
  start: (tour) => set({ tour, sheetOpen: false }),
  stop: () => set({ tour: null }),
  openSheet: () => set({ sheetOpen: true, tour: null }),
  closeSheet: () => set({ sheetOpen: false }),
  setChecklist: (checklist) => set({ checklist }),
}));
