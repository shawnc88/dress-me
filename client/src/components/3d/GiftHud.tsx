// Who just sent something, and how many times in a row. Plain HTML, outside
// the 3D canvas. Only <GiftAnimationOverlay> uses it.

export interface SenderInfo {
  username: string;
  avatarUrl?: string;
}

export interface ComboInfo {
  type: string;
  count: number;
}

interface GiftHudProps {
  sender: SenderInfo | null;
  combo: ComboInfo | null;
}

export function GiftHud({ sender, combo }: GiftHudProps) {
  const repeats = combo && combo.count >= 2 ? combo.count : 0;
  if (!sender && !repeats) return null;
  return (
    <p role="status" className="pointer-events-none absolute left-4 top-4 z-[60] rounded-full bg-ink-900 px-4 py-2 text-body text-secondary">
      {sender && <><span className="font-[650] text-primary">{sender.username}</span> sent a gift</>}
      {repeats > 0 && <span className="font-[650] tabular-nums text-primary"> ×{repeats}</span>}
    </p>
  );
}
