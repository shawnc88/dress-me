import type { TourId } from '@/store/guideStore';

/**
 * A walkthrough is an ordered list of real controls to tap. Each `target` is a
 * `data-guide` attribute on the control itself, so the arrow always points at
 * the live button, wherever the layout puts it. The pointer shows the furthest
 * step whose control is on screen, so a step that is already satisfied (for
 * example LIVE is selected by default) is skipped without any extra logic.
 */
export interface TourStep {
  target: string;
  text: string;
}

export const TOURS: Record<TourId, TourStep[]> = {
  photo: [
    { target: 'tab-profile', text: 'Tap your profile' },
    { target: 'profile-photo', text: 'Tap the circle and pick a photo' },
  ],
  post: [
    { target: 'tab-create', text: 'Tap the gold +' },
    { target: 'mode-post', text: 'Choose POST' },
    { target: 'studio-cta-post', text: 'Tap Write post' },
    { target: 'post-photo', text: 'Tap here and pick a photo' },
    { target: 'post-submit', text: 'Add a caption, then tap Share' },
  ],
  reel: [
    { target: 'tab-create', text: 'Tap the gold +' },
    { target: 'mode-reel', text: 'Choose REEL' },
    { target: 'studio-cta-reel', text: 'Tap Pick a video' },
    { target: 'reel-video', text: 'Tap here and pick a video' },
    { target: 'reel-submit', text: 'Tap Post Reel' },
  ],
  live: [
    { target: 'tab-create', text: 'Tap the gold +' },
    { target: 'mode-live', text: 'Choose LIVE' },
    { target: 'studio-cta-live', text: 'Tap Set up camera' },
    { target: 'live-title', text: 'Give your live a name' },
    { target: 'live-start', text: 'Tap Set up camera' },
    { target: 'live-go', text: 'When you look ready, tap Go live now' },
  ],
};

export const TOUR_ROWS: { id: TourId; title: string; why: string; creatorOnly?: boolean }[] = [
  { id: 'photo', title: 'Add your photo', why: 'So people recognise you.' },
  { id: 'post', title: 'Share your first post', why: 'A photo and a caption.' },
  { id: 'reel', title: 'Post your first reel', why: 'A short video for the feed.', creatorOnly: true },
  { id: 'live', title: 'Go live', why: 'Open a room and be with your people.', creatorOnly: true },
];
