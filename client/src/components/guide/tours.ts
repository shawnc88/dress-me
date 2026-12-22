import type { TourId } from '@/store/guideStore';

/**
 * A walkthrough is an ordered list of real controls to tap. Each `target` is a
 * `data-guide` attribute on the control itself, so the arrow always points at
 * the live button, wherever the layout puts it. The pointer shows the furthest
 * step whose control is on screen, so a step that is already satisfied is skipped without any extra logic.
 */
export interface TourStep {
  target: string;
  text: string;
}

export const TOURS: Record<TourId, TourStep[]> = {
  photo: [
    { target: 'tab-profile', text: 'Tap You' },
    { target: 'profile-photo', text: 'Tap the circle and pick a photo' },
  ],
  post: [
    { target: 'tab-create', text: 'Tap +' },
    { target: 'studio-cta-post', text: 'Tap Post a photo' },
    { target: 'post-photo', text: 'Tap here and pick a photo' },
    { target: 'post-submit', text: 'Add a caption, then tap Post photo' },
  ],
  reel: [
    { target: 'tab-create', text: 'Tap +' },
    { target: 'studio-cta-reel', text: 'Tap Post a clip' },
    { target: 'reel-video', text: 'Tap here and pick a video' },
    { target: 'reel-submit', text: 'Add a caption, then tap Post' },
  ],
  live: [
    { target: 'tab-create', text: 'Tap +' },
    { target: 'studio-cta-live', text: 'Tap Go live' },
    { target: 'live-title', text: 'Give your show a name' },
    { target: 'live-start', text: 'Turn your camera on, then tap Try again' },
    { target: 'live-go', text: 'When you look ready, tap Go live' },
  ],
};

export const TOUR_ROWS: { id: TourId; title: string; why: string; creatorOnly?: boolean }[] = [
  { id: 'photo', title: 'Add your photo', why: 'So people recognise you.' },
  { id: 'post', title: 'Post your first photo', why: 'A photo and a caption.' },
  { id: 'reel', title: 'Post your first clip', why: 'A short video for Home.', creatorOnly: true },
  { id: 'live', title: 'Go live', why: 'Open a room and be with your people.', creatorOnly: true },
];
