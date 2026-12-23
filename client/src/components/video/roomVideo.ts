// On its own so the room can reach the video without loading the player with it.

/**
 * The real <video> in a card. Mux keeps it two shadow roots down (player, then
 * mux-video), so `player.shadowRoot.querySelector('video')` finds nothing.
 * Null until the player has built it.
 */
export function cardVideo(card: Element | null | undefined): HTMLVideoElement | null {
  if (!card) return null;
  const player = (card.localName === 'mux-player' ? card : card.querySelector('mux-player')) as any;
  if (player) return player.media?.nativeEl ?? null;
  return (card.localName === 'video' ? card : card.querySelector('video')) as HTMLVideoElement | null;
}

/** The real <video> inside the player, or the player itself, which answers to the same calls. */
export function roomVideo(): HTMLVideoElement | null {
  const player = document.querySelector('mux-player') as any;
  return player?.media?.nativeEl ?? player?.shadowRoot?.querySelector('video') ?? player ?? document.querySelector('video');
}

/**
 * Plays with sound. A phone may refuse when nobody has tapped yet: then it
 * plays silent rather than standing still, and the answer is false so the
 * speaker can say so.
 */
export async function playAloud(v: HTMLMediaElement): Promise<boolean> {
  v.muted = false;
  v.volume = 1;
  try {
    await v.play();
  } catch (e) {
    // Anything else is a swipe or a new source interrupting, not a refusal.
    if ((e as Error)?.name !== 'NotAllowedError') return true;
    v.muted = true;
    v.play().catch(() => {});
    return false;
  }
  return true;
}
