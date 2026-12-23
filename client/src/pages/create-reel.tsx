import Head from 'next/head';
import { useRouter } from 'next/router';
import { useState, useRef, useEffect, ChangeEvent } from 'react';
import { Film, Pause, Play } from 'lucide-react';
import { Layout } from '@/components/layout/Layout';
import { GlassBottomSheet } from '@/components/ui/GlassBottomSheet';
import { Row } from '@/components/ui/Row';
import { CATEGORIES } from '@/lib/categories';
import { MUSIC_TRACKS, MUSIC_GENRES } from '@/lib/musicTracks';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

type UploadStep = 'select' | 'uploading' | 'processing' | 'details' | 'posting';

const chip = (on: boolean) => `min-h-[44px] flex-none rounded-full px-4 text-body font-medium active:opacity-60 ${on ? 'bg-[rgb(var(--fg))] text-ground' : 'bg-ink-800'}`;

export default function CreateReel() {
  const router = useRouter();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [step, setStep] = useState<UploadStep>('select');
  const [preview, setPreview] = useState<string | null>(null);
  const [caption, setCaption] = useState('');
  const [category, setCategory] = useState('');
  const [hashtags, setHashtags] = useState('');
  const [musicGenre, setMusicGenre] = useState(MUSIC_GENRES[0]);
  const [musicTrackId, setMusicTrackId] = useState('');
  const [previewingId, setPreviewingId] = useState('');
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [error, setError] = useState('');
  const [uploadProgress, setUploadProgress] = useState(0);
  // Post was tapped before the video was ready: it goes out by itself.
  const [queued, setQueued] = useState(false);

  // Mux upload state
  const [muxPlaybackId, setMuxPlaybackId] = useState('');
  const [muxAssetId, setMuxAssetId] = useState('');
  const [duration, setDuration] = useState<number | null>(null);
  // Each picked video is a run; picking another, or leaving, stops the last one.
  const run = useRef<{ stop: () => void } | null>(null);

  const previewAudioRef = useRef<HTMLAudioElement | null>(null);
  function stopMusic() { previewAudioRef.current?.pause(); setPreviewingId(''); }
  function togglePreview(trackId: string, url: string) {
    if (previewingId === trackId) { stopMusic(); return; }
    if (!previewAudioRef.current) previewAudioRef.current = new Audio();
    const a = previewAudioRef.current;
    a.src = url;
    a.loop = true;
    a.play().catch(() => setPreviewingId(''));
    setPreviewingId(trackId);
  }

  useEffect(() => {
    if (!localStorage.getItem('token')) { router.push('/auth/login'); return; }
    // Came here with a tap: open the phone's videos straight away. Browsers
    // refuse this without one, and then the page's own button does it.
    if ((navigator as any).userActivation?.isActive) fileInputRef.current?.click();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { previewAudioRef.current?.pause(); run.current?.stop(); }, []);
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);

  function handleFileChange(e: ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    e.target.value = ''; // so the same video can be picked again
    if (!f) return;
    if (!f.type.startsWith('video/')) { setError("That isn't a video. Pick another one."); return; }
    if (f.size > 200 * 1024 * 1024) { setError('That video is too large. Pick a shorter one.'); return; }
    setError('');
    setQueued(false);
    setMuxPlaybackId('');
    setPreview(URL.createObjectURL(f));
    startUpload(f);
  }

  async function startUpload(videoFile: File) {
    run.current?.stop();
    let stopped = false;
    let pollInterval: ReturnType<typeof setInterval> | undefined;
    const xhr = new XMLHttpRequest();
    run.current = { stop: () => { stopped = true; clearInterval(pollInterval); xhr.abort(); } };
    const fail = (err: unknown) => {
      console.error('[BeWithMe] Upload failed:', err);
      setError("Your video didn't upload. Pick it again to retry.");
      setQueued(false);
      setPreview(null);
      setStep('select');
    };

    setStep('uploading');
    setUploadProgress(0);
    try {
      const token = localStorage.getItem('token');
      if (!token) throw new Error('Not authenticated');

      // 1. Get Mux direct upload URL
      const uploadRes = await fetch(`${API_URL}/api/reels/upload`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!uploadRes.ok) throw new Error(`Upload URL: ${uploadRes.status}`);
      const { uploadUrl: url, uploadId: uid } = await uploadRes.json();
      if (stopped) return;

      // 2. Upload video directly to Mux via PUT
      xhr.open('PUT', url);
      xhr.setRequestHeader('Content-Type', videoFile.type);
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable) setUploadProgress(Math.round((e.loaded / e.total) * 100));
      };
      await new Promise<void>((resolve, reject) => {
        xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error(`Upload failed: ${xhr.status}`)));
        xhr.onerror = () => reject(new Error('Upload network error'));
        xhr.onabort = () => reject(new Error('Upload stopped'));
        xhr.send(videoFile);
      });
      if (stopped) return;
      setStep('processing');

      // 3. Poll for asset ready
      let attempts = 0;
      const maxAttempts = 60; // 5 minutes at 5s intervals
      pollInterval = setInterval(async () => {
        attempts++;
        try {
          const statusRes = await fetch(`${API_URL}/api/reels/upload/${uid}/status`, {
            headers: { Authorization: `Bearer ${token}` },
          });
          const status = await statusRes.json();
          if (stopped) return;
          if (status.playbackId) {
            clearInterval(pollInterval);
            setMuxPlaybackId(status.playbackId);
            setMuxAssetId(status.assetId || '');
            setDuration(status.duration);
            setStep('details');
            return;
          }
        } catch { /* a missed poll: the next one asks again */ }
        if (attempts >= maxAttempts && !stopped) {
          clearInterval(pollInterval);
          fail(new Error('Video processing timed out'));
        }
      }, 5000);
    } catch (err) {
      if (!stopped) fail(err);
    }
  }

  async function handlePost() {
    if (!muxPlaybackId) return;
    setQueued(false);
    setStep('posting');
    setError('');
    stopMusic();
    try {
      const token = localStorage.getItem('token');
      if (!token) throw new Error('Not authenticated');
      const tags = hashtags.split(/[,\s#]+/).filter((t) => t.trim().length > 0).map((t) => t.trim().toLowerCase());
      const res = await fetch(`${API_URL}/api/reels`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          videoUrl: `https://stream.mux.com/${muxPlaybackId}.m3u8`,
          muxPlaybackId,
          muxAssetId,
          caption: caption.trim() || undefined,
          category: category || undefined,
          musicTrackUrl: MUSIC_TRACKS.find((t) => t.id === musicTrackId)?.url || undefined,
          musicTrackTitle: MUSIC_TRACKS.find((t) => t.id === musicTrackId)?.title || undefined,
          hashtags: tags,
          duration,
        }),
      });
      if (!res.ok) throw new Error(`Post: ${res.status}`);
      router.push('/reels');
    } catch (err) {
      console.error('[BeWithMe] Post failed:', err);
      setError("Your clip didn't post. Try again.");
      setStep('details');
    }
  }
  useEffect(() => { if (queued && step === 'details') handlePost(); }, [queued, step]); // eslint-disable-line react-hooks/exhaustive-deps

  const track = MUSIC_TRACKS.find((t) => t.id === musicTrackId);
  const chosen = [CATEGORIES.find((c) => c.id === category)?.label, track?.title, hashtags.trim() && 'Hashtags'].filter(Boolean).join(', ');
  const busy = step === 'posting' || queued;
  const label = !busy ? 'Post clip'
    : step === 'uploading' ? `Posting, ${uploadProgress}% sent` : step === 'processing' ? 'Posting, almost ready' : 'Posting';

  return (
    <Layout
      title="Post a clip"
      footer={preview && (<>
        {error && <p role="alert" className="pb-3 text-body text-live">{error}</p>}
        {!error && queued && <p role="status" className="pb-3 text-body text-secondary">Keep this screen open until it&apos;s posted.</p>}
        <button type="button" data-guide="reel-submit" onClick={() => (step === 'details' ? handlePost() : setQueued(true))} aria-busy={busy || undefined} className="q-btn q-btn-gold q-btn-lg w-full tabular-nums">
          {label}
        </button>
      </>)}
    >
      <Head><title>Post a clip - Be With Me</title></Head>
      <div className="mx-auto max-w-[430px] px-4 pt-2">
        <input ref={fileInputRef} type="file" accept="video/*" onChange={handleFileChange} className="hidden" aria-label="Video" tabIndex={-1} />
        {!preview ? (
          <button type="button" data-guide="reel-video" onClick={() => fileInputRef.current?.click()}
            className="flex h-[min(56vh,440px)] w-full flex-col items-center justify-center gap-4 rounded-[28px] bg-ink-900 active:opacity-80">
            <Film aria-hidden className="h-9 w-9" strokeWidth={1.7} />
            <span className="t-h2">Choose a video</span>
          </button>
        ) : (
          <>
            <div className="relative mx-auto w-fit min-w-[140px] overflow-hidden rounded-[28px] bg-ink-900">
              <video src={preview} className="mx-auto block h-[min(42vh,380px)] max-w-full object-contain" autoPlay loop muted playsInline aria-label="The video you picked" />
              {step !== 'posting' && (
                <button type="button" onClick={() => fileInputRef.current?.click()} className="q-btn q-btn-video absolute bottom-3 right-3">Change</button>
              )}
            </div>
            <label htmlFor="caption" className="t-name block pb-2 pt-5">Caption</label>
            <textarea id="caption" rows={2} maxLength={500} value={caption} onChange={(e) => setCaption(e.target.value)} placeholder="Say something about it" className="input-field resize-none" />
            <Row title="Options" detail={chosen || 'Category, music, hashtags'} onClick={() => setOptionsOpen(true)} />
          </>
        )}
        {error && !preview && <p role="alert" className="pt-3 text-body text-live">{error}</p>}
      </div>

      <GlassBottomSheet open={optionsOpen} onClose={() => { stopMusic(); setOptionsOpen(false); }} title="Options" maxHeight="86vh" keepsText>
        <div className="space-y-6 pb-2">
          <fieldset>
            <legend className="t-name pb-2.5">Category</legend>
            <div className="flex flex-wrap gap-2">
              {CATEGORIES.map((c) => (
                <button key={c.id} type="button" aria-pressed={category === c.id} onClick={() => setCategory(category === c.id ? '' : c.id)} className={chip(category === c.id)}>{c.label}</button>
              ))}
            </div>
          </fieldset>
          <fieldset className="min-w-0">
            <legend className="t-name">Music</legend>
            <p className="pb-2.5 text-body text-secondary">It plays instead of your video&apos;s own sound.</p>
            <div className="scrollbar-hide -mx-4 flex gap-2 overflow-x-auto px-4">
              {MUSIC_GENRES.map((g) => (
                <button key={g} type="button" aria-pressed={musicGenre === g} onClick={() => setMusicGenre(g)} className={chip(musicGenre === g)}>{g}</button>
              ))}
            </div>
            <div className="pt-1">
              {MUSIC_TRACKS.filter((t) => t.genre === musicGenre).map((t) => (
                <div key={t.id} className="flex min-h-[60px] items-center gap-2 border-b border-hairline">
                  <button type="button" aria-label={previewingId === t.id ? `Stop ${t.title}` : `Listen to ${t.title}`} onClick={() => togglePreview(t.id, t.url)} className="top-action -ml-2.5 flex-none">
                    {previewingId === t.id ? <Pause className="h-5 w-5" fill="currentColor" /> : <Play className="h-5 w-5" fill="currentColor" />}
                  </button>
                  <span className="t-name min-w-0 flex-1 truncate">{t.title}</span>
                  <button type="button" aria-pressed={musicTrackId === t.id} aria-label={`Use ${t.title}`} onClick={() => setMusicTrackId(musicTrackId === t.id ? '' : t.id)} className="q-btn q-btn-sm q-btn-quiet">
                    {musicTrackId === t.id ? 'Remove' : 'Use'}
                  </button>
                </div>
              ))}
            </div>
          </fieldset>
          <div>
            <label htmlFor="hashtags" className="t-name block pb-2">Hashtags</label>
            <input id="hashtags" value={hashtags} onChange={(e) => setHashtags(e.target.value)} placeholder="cooking, family" autoCapitalize="none" className="input-field !bg-ink-800" />
          </div>
          <button type="button" onClick={() => { stopMusic(); setOptionsOpen(false); }} className="q-btn q-btn-quiet q-btn-lg w-full">Done</button>
        </div>
      </GlassBottomSheet>
    </Layout>
  );
}
