// On its own so the room can reach the video without loading the player with it.

/** The real <video> inside the player, or the player itself, which answers to the same calls. */
export function roomVideo(): HTMLVideoElement | null {
  const player = document.querySelector('mux-player') as any;
  return player?.media?.nativeEl ?? player?.shadowRoot?.querySelector('video') ?? player ?? document.querySelector('video');
}
