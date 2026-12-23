import { useRef, useState, useEffect, useCallback } from 'react';
import { useRouter } from 'next/router';
import dynamic from 'next/dynamic';
import { Heart, Pause } from 'lucide-react';
import { ClipApron, ClipMoreSheet, Note, SoundButton, muxStill, shareLink } from '@/components/home/ClipApron';
import { cardVideo, playAloud } from '@/components/video/roomVideo';
import { ReelSpendingPrompt } from '@/components/monetization/ReelSpendingPrompt';
import { Stage } from '@/components/stage/Stage';
import { ReportSheet } from '@/components/ui/ReportSheet';
import { Row } from '@/components/ui/Row';
import OffStageGiftSheet from '@/components/gift/OffStageGiftSheet';
import { goSignIn } from '@/lib/signIn';
import { currencyAmount } from '@/lib/currency';
import { personHue } from '@/lib/hue';
import { getStoredUser } from '@/utils/authUser';
import { myHearts, saveHeart } from '@/lib/myHearts';

const MuxPlayer = dynamic(() => import('@mux/mux-player-react'), { ssr: false });

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

// Persist sound preference across reels + page reloads
let globalSoundOn = typeof window !== 'undefined' && localStorage.getItem('bewithme_sound') === 'on';

export interface ReelData {
  id: string;
  creatorId: string;
  /** The viewer already liked it. */
  liked?: boolean;
  videoUrl: string;
  muxPlaybackId?: string;
  thumbnailUrl?: string | null;
  caption?: string;
  musicTrackUrl?: string;
  musicTrackTitle?: string;
  hashtags: string[];
  likesCount: number;
  commentsCount: number;
  sharesCount: number;
  viewsCount: number;
  creator: { id: string; username: string; displayName: string; avatarUrl?: string } | null;
  /** Gift totals: present only once the reels payload carries them. */
  giftCount?: number;
  giftThreads?: number;
}

interface ReelCardProps {
  reel: ReelData;
  isActive: boolean;
  following: boolean;
  onFollow: () => void;
  onComment: () => void;
  /** Called after the viewer blocks this reel's creator, so the feed can drop their reels instantly. */
  onBlocked?: (creatorId: string) => void;
}

/** One clip, as on Home: the picture, and one strip of words and actions beneath it. */
export function ReelCard({ reel, isActive, following, onFollow, onComment, onBlocked }: ReelCardProps) {
  const router = useRouter();
  const cardRef = useRef<HTMLDivElement>(null);
  const [sheet, setSheet] = useState<'more' | 'report' | 'gift' | null>(null);
  // The feed keeps several cards alive at once: the gift sheet is only mounted
  // on the card where someone actually reached for it.
  const [giftMounted, setGiftMounted] = useState(false);
  const [liked, setLiked] = useState(() => myHearts()[reel.id] ?? !!reel.liked);
  const [likesCount, setLikesCount] = useState(() => reel.likesCount + (liked ? 1 : 0) - (reel.liked ? 1 : 0));
  const likedRef = useRef(liked); likedRef.current = liked;
  const [soundOn, setSoundOn] = useState(globalSoundOn);
  const [note, setNote] = useState<string | null>(null);
  const [own, setOwn] = useState(false);
  useEffect(() => setOwn(getStoredUser()?.id === reel.creator?.id), [reel.creator?.id]);
  const musicRef = useRef<HTMLAudioElement | null>(null);
  const [showHeart, setShowHeart] = useState(false);
  const [paused, setPaused] = useState(false);
  // A clip that cannot play (still processing, or broken) keeps its picture.
  const [videoFailed, setVideoFailed] = useState(false);
  const still = reel.thumbnailUrl || muxStill(reel.muxPlaybackId);
  // Sideways footage is shown whole on the ground colour, never cropped or blurred.
  const [wide, setWide] = useState(false);
  const measure = (w?: number, h?: number) => { if (w && h) setWide(w > h); };
  const [watchTimeMs, setWatchTimeMs] = useState(0);
  const watchStartMsRef = useRef(Date.now());
  const lastTapRef = useRef(0);
  const longPressRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!note) return;
    const t = setTimeout(() => setNote(null), 2400);
    return () => clearTimeout(t);
  }, [note]);

  // Track watch time for the membership line
  useEffect(() => {
    if (!isActive) { setWatchTimeMs(0); return; }
    watchStartMsRef.current = Date.now();
    const interval = setInterval(() => {
      setWatchTimeMs(Date.now() - watchStartMsRef.current);
    }, 5000);
    return () => clearInterval(interval);
  }, [isActive]);

  // Auto-apply sound preference when becoming active
  useEffect(() => {
    if (!isActive) return;
    setSoundOn(globalSoundOn);
    if (globalSoundOn) {
      // Small delay to let video mount
      const timer = setTimeout(() => applySound(true), 200);
      return () => clearTimeout(timer);
    }
  }, [isActive]);

  // A video that finishes loading after you've already swiped past it would
  // start playing off screen. Whenever one starts, stop it unless it is the
  // reel on screen.
  const isActiveRef = useRef(isActive);
  isActiveRef.current = isActive;
  // The reel on screen always plays. A neighbour is loaded ahead of time with
  // autoplay off, so it has to be started when you land on it (it used to sit
  // frozen on its first frame unless sound was on).
  function playIfOnScreen() {
    if (!isActiveRef.current) return;
    const card = cardRef.current;
    const video = card && findVideo(card);
    if (video && video.paused) video.play().catch(() => {});
  }
  useEffect(() => {
    if (!isActive) return;
    playIfOnScreen();
    const t1 = setTimeout(playIfOnScreen, 250);
    const t2 = setTimeout(playIfOnScreen, 900);
    return () => { clearTimeout(t1); clearTimeout(t2); };
  }, [isActive]);

  function stopIfOffScreen() {
    if (isActiveRef.current) return;
    const card = cardRef.current;
    const video = card && findVideo(card);
    if (video && !video.paused) video.pause();
  }

  // Pause off-screen videos
  useEffect(() => {
    if (!isActive) {
      const card = cardRef.current;
      musicRef.current?.pause();
      if (!card) return;
      const video = findVideo(card);
      if (video) video.pause();
    } else if (reel.musicTrackUrl && globalSoundOn) {
      const t = setTimeout(() => musicRef.current?.play().catch(() => {}), 200);
      return () => clearTimeout(t);
    }
  }, [isActive]);

  function findVideo(card: HTMLElement): HTMLVideoElement | null {
    return cardVideo(card);
  }

  // The phone kept it silent: the speaker says so, and waits for a tap.
  const refused = useRef(false);
  const heard = (ok: boolean) => { refused.current = !ok; if (!ok) setSoundOn(false); };

  function applySound(on: boolean) {
    const card = cardRef.current;
    if (!card) return;
    const video = findVideo(card);
    // Library music REPLACES original audio (TikTok semantics): the video
    // element stays muted forever; sound state drives the audio element.
    if (reel.musicTrackUrl && musicRef.current) {
      if (video) video.muted = true;
      const a = musicRef.current;
      a.muted = !on;
      if (on) playAloud(a).then(heard);
      return;
    }
    if (!video) return;
    if (on) {
      playAloud(video).then(heard);
    } else {
      video.muted = true;
    }
  }

  function toggleSound() {
    const next = !soundOn;
    globalSoundOn = next;
    setSoundOn(next);
    applySound(next);
    try { localStorage.setItem('bewithme_sound', next ? 'on' : 'off'); } catch {}
  }

  function handleLike() {
    const token = localStorage.getItem('token');
    if (!token) { goSignIn(); return; }
    const newLiked = !liked;
    setLiked(newLiked);
    setLikesCount(c => newLiked ? c + 1 : c - 1);
    saveHeart('reels', reel.id, newLiked).then((saved) => {
      if (saved === likedRef.current) return;
      setLiked(saved);
      setLikesCount(c => saved ? c + 1 : c - 1);
      setNote("Like didn't save. Try again.");
    });
    fetch(`${API_URL}/api/feed/event`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ contentId: reel.id, contentType: 'reel', creatorId: reel.creatorId, event: 'like' }),
    }).catch(() => {});
  }

  async function handleShare() {
    fetch(`${API_URL}/api/reels/${reel.id}/share`, { method: 'POST' }).catch(() => {});
    if (await shareLink(reel.caption || 'Be With Me', `https://bewithme.live/reels/${reel.id}`)) setNote('Link copied');
  }

  // Double-tap to like
  const handleDoubleTap = useCallback(() => {
    if (!liked) handleLike();
    setShowHeart(true);
    setTimeout(() => setShowHeart(false), 800);
  }, [liked, reel.id]);

  // Tap handler: single tap = nothing (let scroll work), double tap = like
  function handleTouchEnd(e: React.TouchEvent) {
    const now = Date.now();
    if (now - lastTapRef.current < 300) {
      handleDoubleTap();
      lastTapRef.current = 0;
    } else {
      lastTapRef.current = now;
    }
  }

  // Long press = pause/resume
  function handleTouchStart() {
    longPressRef.current = setTimeout(() => {
      const card = cardRef.current;
      if (!card) return;
      const video = findVideo(card);
      if (video) {
        if (video.paused) {
          video.play().catch(() => {});
          if (reel.musicTrackUrl && globalSoundOn) musicRef.current?.play().catch(() => {});
          setPaused(false);
        } else {
          video.pause();
          musicRef.current?.pause();
          setPaused(true);
        }
      }
    }, 500);
  }

  function handleTouchEndRelease() {
    if (longPressRef.current) {
      clearTimeout(longPressRef.current);
      longPressRef.current = null;
    }
  }

  function openGift() {
    if (!localStorage.getItem('token')) { goSignIn(); return; }
    setGiftMounted(true);
    setSheet('gift');
  }

  const name = reel.creator?.displayName || reel.creator?.username || 'Be With Me';
  const username = reel.creator?.username || '';
  const fit = wide ? 'object-contain' : 'object-cover';
  const onPlaying = (e: any) => {
    const host = e?.currentTarget ?? e?.target;
    const v = cardVideo(host);
    measure(v?.videoWidth, v?.videoHeight);
    // A player starts muted by itself: give the clip on screen the sound that was asked for.
    if (isActiveRef.current && globalSoundOn && !refused.current && v?.muted && !reel.musicTrackUrl) applySound(true);
    stopIfOffScreen();
  };

  return (
    <div ref={cardRef} className="relative h-full w-full bg-ground">
      {/* Its own frame: the Stage positions itself against this card. The sheets stay outside it. */}
      <div className="absolute inset-0" style={{ transform: 'translateZ(0)' }}>
      <Stage
        mode="watch"
        hue={personHue(username)}
        tabBar
        contain={wide}
        top={<span />}
        bottomScrim={videoFailed}
        media={
          <>
            {still && (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={still}
                alt=""
                draggable={false}
                onLoad={(e) => measure(e.currentTarget.naturalWidth, e.currentTarget.naturalHeight)}
                onError={(e) => { e.currentTarget.style.display = 'none'; }}
                className={`absolute inset-0 ${fit}`}
              />
            )}
            {!videoFailed && (reel.muxPlaybackId ? (
              <MuxPlayer
                playbackId={reel.muxPlaybackId}
                streamType="on-demand"
                minResolution="720p"
                autoPlay={isActive ? 'muted' : false}
                playsInline
                loop
                onPlaying={onPlaying}
                onCanPlay={playIfOnScreen}
                onError={() => setVideoFailed(true)}
                style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', '--media-object-fit': wide ? 'contain' : 'cover', '--controls': 'none', '--media-background-color': 'transparent', pointerEvents: 'none' } as any}
              />
            ) : (
              <video
                src={reel.videoUrl}
                poster={still || undefined}
                autoPlay={isActive}
                playsInline
                loop
                muted={!!reel.musicTrackUrl || !soundOn}
                onPlaying={onPlaying}
                onCanPlay={playIfOnScreen}
                onError={() => setVideoFailed(true)}
                className={`absolute inset-0 ${fit}`}
              />
            ))}
            {/* Library music replaces the clip's own sound; driven by the sound preference */}
            {reel.musicTrackUrl && (
              <audio ref={musicRef} src={reel.musicTrackUrl} loop preload="none" muted={!soundOn} />
            )}
            {/* Double-tap likes, a long press pauses. Both have a button or are optional. */}
            <div
              className="absolute inset-0"
              onTouchEnd={(e) => { handleTouchEndRelease(); handleTouchEnd(e); }}
              onTouchStart={handleTouchStart}
              onTouchMove={handleTouchEndRelease}
              onTouchCancel={handleTouchEndRelease}
            />
            {(showHeart || paused) && (
              <div aria-hidden className="pointer-events-none absolute inset-0 flex items-center justify-center">
                {showHeart ? <Heart className="h-20 w-20 fill-current text-live" strokeWidth={0} /> : <Pause className="h-16 w-16 fill-current text-[#fff]" strokeWidth={0} />}
              </div>
            )}
          </>
        }
        onPicture={
          <div className="flex items-end gap-3">
            {videoFailed && <p role="status" className="min-w-0 flex-1 text-body text-[#fff]">This video can&apos;t play right now</p>}
            {!videoFailed && <SoundButton on={soundOn} quiet={wide} onClick={toggleSound} />}
          </div>
        }
        apron={
          <ClipApron
            name={name}
            username={username}
            avatarUrl={reel.creator?.avatarUrl}
            line={reel.caption}
            notice={reel.creator && !own ? (
              <ReelSpendingPrompt
                creatorId={reel.creatorId}
                creatorName={name}
                creatorUsername={username}
                watchTimeMs={watchTimeMs}
                isActive={isActive}
                caption={reel.caption}
                onCaption={() => setSheet('more')}
              />
            ) : undefined}
            following={following}
            onFollow={reel.creator && !own ? onFollow : undefined}
            liked={liked}
            likes={likesCount}
            onLike={handleLike}
            gifts={reel.giftCount}
            onGift={reel.creator && !own ? openGift : undefined}
            comments={reel.commentsCount}
            onComment={onComment}
            onShare={own ? handleShare : undefined}
            onMore={() => setSheet('more')}
          />
        }
      />
      </div>

      <ClipMoreSheet
        open={sheet === 'more'}
        onClose={() => setSheet(null)}
        name={name}
        username={username}
        caption={reel.caption}
        hashtags={reel.hashtags}
        music={reel.musicTrackTitle}
        onGift={reel.creator && !own ? openGift : undefined}
        onShare={own ? undefined : handleShare}
        onReport={() => setSheet('report')}
      >
        {/* Public proof this clip was paid for, only when the server says so. */}
        {!!reel.giftCount && reel.giftCount > 0 && (
          <Row title={`${reel.giftCount} ${reel.giftCount === 1 ? 'gift' : 'gifts'} on this clip`} value={typeof reel.giftThreads === 'number' ? currencyAmount(reel.giftThreads) : undefined} />
        )}
      </ClipMoreSheet>
      <ReportSheet
        open={sheet === 'report'}
        onClose={() => setSheet(null)}
        targetCreatorId={reel.creatorId}
        targetReelId={reel.id}
        targetName={reel.creator?.username}
        onBlocked={({ creatorId }) => { if (creatorId) onBlocked?.(creatorId); }}
      />
      {reel.creator && giftMounted && (
        <OffStageGiftSheet
          open={sheet === 'gift'}
          onClose={() => setSheet(null)}
          creatorId={reel.creatorId}
          creatorUserId={reel.creator.id}
          creatorName={reel.creator.displayName} creatorUsername={reel.creator.username}
          creatorAvatarUrl={reel.creator.avatarUrl}
          surface="reel"
          postId={reel.id}
        />
      )}
      <Note>{note}</Note>
    </div>
  );
}
