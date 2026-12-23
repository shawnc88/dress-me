# Touch pieces

Gifts, prizes and panels you can move with a finger. Everything in the table is wired except the rows marked "not wired". See it at `/dev/touch` in `npm run dev` (404 in production).

Import from `@/components/touch`. Everything heavy is lazy. A piece that wraps content already on screen (`PullToRefresh`, `DragToDismiss`, `DockablePiece` in the camera room) is imported from its own file, so the content never waits for it or remounts. Never import `TouchCanvas` directly: it pulls in three.

## Sending a gift
Every gift goes through `guardFor(recipientId).run(...)` and `lib/giftSend.ts` `postGift`, which passes `attemptId` and gives up after 12 s. The server keeps the id unique per sender and answers a repeat with the first result and `duplicate: true`. Do not call `/api/threads/gift` any other way. Club gifts use the same guard, one per pool (`pool:<id>`), with `chipIn` and `openPool` in `lib/pools.ts`.
- Only a 4xx answer is `'failed'`. No answer, a timeout, 408 and 5xx are `'unknown'`.
- `duplicate: true` means an earlier try had gone through and nothing new was sent. Say that, never "Sent", and do not count it in a combo.
- "Add and send" parks the gift (`lib/pendingGift.ts`, armed) and sends it once it is paid and the coins arrive. Only the purchase it was armed for can mark it paid: the same Stripe checkout id on `/payment/success`, or an Apple payment. It is disarmed before the request leaves, and called off when the payment is cancelled or left, the tray or the coin sheet closes without a purchase, another gift or quantity is picked, plain Add is used, or the coins have not come after 20 s. `BuyCoinsModal` does not reload when it is given `onPurchased`: a reload would kill the send.
- `ThrowToSend bare` is the row in `GiftPanel`: the panel keeps its own Send button and words.

What the client does (`lib/touch/useSendGuard.ts`, one guard per `recipientId`, outside React):
- One `onSend` per throw or tap. The lock covers throw and button, stays until the reply, then 1 s more, so a double tap is one send.
- Closing and reopening the tray finds the same lock and shows "Sending".
- After `'unknown'`, the next send of the same gift, quantity and total reuses the same `attemptId`. Only `'sent'` ends it: a refused retry (401, 429, not enough coins) proves nothing about the first try. A first try that is refused leaves nothing behind. "OK" hides the warning but keeps the id.
- Every unanswered send is written to `localStorage` (`bwm:unconfirmed-gifts`) before it leaves, per person and recipient, and kept for a day. So reloads, other gifts in between and closing the app do not lose an id, and the warning is back after a reload.

`onSend` must call the panel's existing send and must always settle: give the request a time limit, because the lock waits for it. Return `'failed'` only when the server clearly refused. Lost connection or timeout is `'unknown'`. Nothing retries by itself.

## What a throw needs
- The gift must sit at least 24 px below the line, which is 72 px above the picture's bottom edge. If the tray lies over the picture and the gift is above that, it only turns and the button sends.
- `recipientId` is the stream id in a room. `stageRef` is the picture. If the picture moves or changes size during a throw, the throw is cancelled.
- It sends only after "Let go to send" has been on screen for 150 ms in steady frames. Let go sooner and it says "Not sent. Hold past the line until it turns gold."
- A fast flick does not send, on purpose: it looks the same as scrolling the tray.
- Keep the row's room from the moment the panel opens. If picking a gift moves the grid, a second tap lands on another gift.
- Under 620 px of height `GiftPanel` has no throw; the picked gift turns inside its own tile.
- Pulling down on the gift is left to the page or sheet, so a scrolling tray is fine.

## Where each piece goes
| Piece | Screen | Component |
|---|---|---|
| `GiftTurntable`, `ThrowToSend` | `pages/stream/[id].tsx`, gifts view | selected gift in `components/video/GiftPanel.tsx`; `stageRef` is the picture in `components/stage/Stage.tsx` |
| `GiftTurntable` only | profile, replay | `components/gift/OffStageGiftSheet.tsx` (no stage to throw to) |
| `LandedGifts` | live room | not wired: with faces on the picture's edge the gifts float across the host's body with nothing to stand on, and they need buttons on the picture. Demo only, at `/dev/touch` |
| `PrizeInspector` gift | `pages/profile/[username].tsx`, `pages/replay/[id].tsx` | `components/gift/GiftWall.tsx`, tap a gift; opens on top, the locked profile layout does not move |
| `PrizeInspector` streak | app frame | not wired: `components/ui/StreakBanner.tsx`; it hides after 4 s, so keep it while open |
| `PrizeInspector` badge | `pages/profile/index.tsx`, `pages/settings/plus.tsx` | "Plus" on `PlusCard`, the Gold badge row, and your own membership badge on a creator's profile. Other people's badges are not tappable. Streak badges need a home first |
| `PrizeInspector` prize | `pages/giveaways.tsx` | "Look at the prize" on each giveaway; entering stays its own free button |
| `DockablePiece` camera | any screen during a call | `components/calls/CallHost.tsx` own-camera tile; hidden, not removed, while the camera is off |
| `DockablePiece` camera | `pages/suite/[streamId].tsx` | `components/suite/MultiGuestLiveLayout.tsx`, when you and one other person are on camera. With 1, 3 or 4 people `fill` puts the same element in the grid |
| `DockablePiece` goal | `pages/stream/[id].tsx` | not wired: `components/stream/GiftGoalBar.tsx`, `corners={['tl','bl']}` |
| `FloatingLive` | `pages/_app.tsx` | not wired: needs one app-level owner of the video |
| `HostStickers` | `pages/dashboard/go-live.tsx` | not wired: `components/creator/HostRoom.tsx`; viewers cannot see stickers until a server event exists |
| `useSheetDrag` | everywhere | `components/ui/GlassBottomSheet.tsx`. Pass `locked` while a payment or save runs. Typed text locks it by itself; `keepsText` turns that off where the text survives closing |
| `PullToRefresh` | Messages, Search | `MessagesInboxPanel.tsx`, `pages/search.tsx`. Not Home (so not the inbox inside the home pager), live rooms or threads |
| `DragToDismiss` | profile photos | `components/ui/ImageLightbox.tsx`; keep its close button and Escape |
| `Pressable` | new custom tiles | not `.q-btn`, which already presses |

## Rules the engine keeps
- A touch that starts within 24 px of the left edge is never ours, so swipe-back works.
- Pieces decide at 6 px, before the home pager at 8 px. Until then every touch event reaches the pager. When a piece accepts, the pager gets a `touchcancel` and hears nothing more of that touch; a rejected touch is the pager's from start to end. Tested against a copy of its logic, not on Home itself.
- Pieces can be nested. The innermost that accepts the direction wins, so pulling down on a turntable closes the sheet around it.
- Second finger, cancelled pointer, lost focus, hidden tab, page change, Escape and unmount all cancel. None can send, close or dismiss.
- Buttons and fields inside a piece keep working. Add `data-touch-ignore` to protect anything else.
- Never put a playing video inside something you mount conditionally. `DockablePiece` keeps its children in one element for life.
- One live canvas. It gives way to the big-gift stage and frees itself 10 s after the finger leaves.
- A turntable at rest shows the same view as its picture. The angles and light are in `lib/touch/giftPose.ts`; redo a row if its model or picture changes.
- Portals go to `portalRoot()`, not `<body>`, or the app fonts are lost. The page scrolls on `<body>`, so do not trust `window.scrollY`.

## Haptics
They use `haptic()` from `utils/native.ts`, which relies on `navigator.vibrate`. iPhone web views do not provide it, so iPhones will probably feel nothing until a native plugin is added.

## Tests
`npx vitest run tests/unit/touch.test.ts` from the repo root.
