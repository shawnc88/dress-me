# Touch pieces

Gifts, prizes and panels you can move with a finger. Nothing here is wired into a screen yet. See it at `/dev/touch` in `npm run dev` (404 in production).

Import from `@/components/touch`. Everything heavy is lazy. Never import `TouchCanvas` directly: it pulls in three.

## Before the throw touches real money
`POST /api/threads/gift` needs to accept an `attemptId` and return the first result when it sees the same one again. The client calls `onSend` once per throw or tap, but if a reply is lost and the person taps Send again, only the server can prevent a second charge. Do not wire `ThrowToSend` until that is done.

`onSend` must call the panel's existing send, must always settle, and may return `'failed'` only when the server clearly refused. Lost connection or timeout is `'unknown'`. Nothing retries by itself.

## Where each piece goes
Files marked * are planned in the redesign and are not on this branch.

| Piece | Screen | Component |
|---|---|---|
| `GiftTurntable`, `ThrowToSend` | `pages/stream/[id].tsx`, gifts view | selected gift in `components/video/GiftPanel.tsx`; `stageRef` is the picture in `components/stage/Stage.tsx`* |
| `GiftTurntable` only | profile, replay | `components/gift/OffStageGiftSheet.tsx` (no stage to throw to) |
| `LandedGifts` | `pages/stream/[id].tsx` | sibling of the video in `Stage`*, beside `components/room/GiftMoment.tsx`*. Feed it `gift-received` events only. `floorInset={45}` when `PeopleEdge`* shows faces, `paused` while a big gift plays, `displayOnly` for the host |
| `PrizeInspector` gift | `pages/profile/[username].tsx`, `pages/replay/[id].tsx` | `components/gift/GiftWall.tsx`; opens on top, the locked profile layout does not move |
| `PrizeInspector` streak | app frame | `components/ui/StreakBanner.tsx`; it hides after 4 s, so keep it while open |
| `PrizeInspector` badge | `pages/profile/index.tsx`, `pages/settings/plus.tsx` | `VipBadge`, `PlusCard`. Streak badges need a home first |
| `PrizeInspector` prize | `pages/giveaways.tsx` | each giveaway card; entering stays its own free button |
| `DockablePiece` camera | any screen during a call | `components/calls/CallHost.tsx` own-camera tile. Wire this first |
| `DockablePiece` camera | `pages/suite/[streamId].tsx` | `components/suite/MultiGuestLiveLayout.tsx`, one-guest layout only |
| `DockablePiece` goal | `pages/stream/[id].tsx` | `components/stream/GiftGoalBar.tsx`, `corners={['tl','bl']}` |
| `FloatingLive` | `pages/_app.tsx` | later: needs one app-level owner of the video |
| `HostStickers` | `pages/dashboard/go-live.tsx` | `components/creator/HostRoom.tsx`*; later: viewers cannot see stickers until a server event exists |
| `useSheetDrag` | everywhere | `components/ui/GlassBottomSheet.tsx`; `locked` while text is unsaved or a payment runs |
| `PullToRefresh` | Messages, Search | `MessagesInboxPanel.tsx`, `pages/search.tsx`. Not Home, live rooms or threads |
| `DragToDismiss` | profile photos | `components/ui/ImageLightbox.tsx`; keep its close button and Escape |
| `Pressable` | new custom tiles | not `.q-btn`, which already presses |

## Rules the engine keeps
- A touch that starts within 24 px of the left edge is never ours, so swipe-back works.
- Pieces decide at 6 px, before the home pager at 8 px, and hide only the touches they accept.
- Second finger, cancelled pointer, lost focus, hidden tab, page change, Escape and unmount all cancel. None can send, close or dismiss.
- Buttons and fields inside a piece keep working. Add `data-touch-ignore` to protect anything else.
- Never put a playing video inside something you mount conditionally. `DockablePiece` keeps its children in one element for life.
- One live canvas. It gives way to the big-gift stage and frees itself after 10 s unused.
- Portals go to `portalRoot()`, not `<body>`, or the app fonts are lost. The page scrolls on `<body>`, so do not trust `window.scrollY`.

## Haptics
They use `haptic()` from `utils/native.ts`, which relies on `navigator.vibrate`. iPhone web views do not provide it, so iPhones will probably feel nothing until a native plugin is added.

## Tests
`npx vitest run tests/unit/touch.test.ts` from the repo root.
