import { useState, useEffect, useRef } from 'react';
import { useRouter } from 'next/router';
import { useMonetizationEvents } from '@/hooks/useMonetizationEvents';
import { apiFetch } from '@/utils/api';
import { firstName } from '@/lib/shows';

interface Props {
  creatorId: string;
  creatorName: string;
  creatorUsername: string;
  watchTimeMs: number; // How long they've been watching this clip
  isActive: boolean;
  /** The line this one stands in for, and what a tap on it does. */
  caption?: string | null;
  onCaption?: () => void;
}

/**
 * The line under a clip. After 15 seconds with one clip, a signed-in viewer who
 * is not a member yet sees where the membership is, for 8 seconds, in place of
 * the caption. It never covers the picture.
 */
export function ReelSpendingPrompt({ creatorId, creatorName, creatorUsername, watchTimeMs, isActive, caption, onCaption }: Props) {
  const router = useRouter();
  const [prompt, setPrompt] = useState(false);
  const firedRef = useRef(false);
  const { track } = useMonetizationEvents();

  useEffect(() => {
    if (!isActive || firedRef.current || watchTimeMs < 15000) return;
    firedRef.current = true;
    if (!localStorage.getItem('token')) return;
    apiFetch(`/api/fan-subscriptions/check/${creatorId}`)
      .then((data) => {
        if (data?.subscription) return;
        setPrompt(true);
        track('vip_prompt_shown', { creatorId, source: 'reel' });
      })
      .catch(() => {});
  }, [watchTimeMs, isActive, creatorId, track]);

  useEffect(() => {
    if (!prompt) return;
    const timer = setTimeout(() => {
      setPrompt(false);
      track('vip_prompt_dismissed', { creatorId, source: 'reel', auto: true });
    }, 8000);
    return () => clearTimeout(timer);
  }, [prompt, creatorId, track]);

  const line = 'block w-full truncate text-left text-body active:opacity-60';
  if (prompt) {
    return (
      <button
        type="button"
        className={`${line} font-semibold text-primary`}
        onClick={() => {
          track('vip_prompt_clicked', { creatorId, source: 'reel' });
          router.push(`/profile/${creatorUsername}`);
        }}
      >
        See {firstName(creatorName)}&apos;s membership
      </button>
    );
  }
  return caption ? <button type="button" onClick={onCaption} className={`${line} text-secondary`}>{caption}</button> : null;
}
