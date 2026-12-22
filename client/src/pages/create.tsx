import Head from 'next/head';
import { useRouter } from 'next/router';
import { useState, useRef, useEffect, ChangeEvent } from 'react';
import { ImagePlus } from 'lucide-react';
import { Layout } from '@/components/layout/Layout';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

export default function CreatePost() {
  const router = useRouter();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [caption, setCaption] = useState('');
  const [posting, setPosting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!localStorage.getItem('token')) { router.push('/auth/login'); return; }
    // Came here with a tap: open the phone's photos straight away. Browsers
    // refuse this without one, and then the page's own button does it.
    if ((navigator as any).userActivation?.isActive) fileInputRef.current?.click();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);

  function handleFileChange(e: ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    e.target.value = ''; // so the same photo can be picked again
    if (!f) return;
    if (f.size > 40 * 1024 * 1024) { setError('That photo is too large. Pick a smaller one.'); return; }
    setFile(f);
    setError('');
    setPreview(URL.createObjectURL(f));
  }

  /**
   * Phone photos are often 5 to 12 MB. Shrink to a 1600px JPEG in the browser
   * first: the upload is fast on cellular and never hits the size limit.
   * Falls back to the original file if the browser cannot decode it.
   */
  async function shrink(original: File): Promise<Blob> {
    if (original.type === 'image/gif') return original;
    try {
      const bitmap = await createImageBitmap(original, { imageOrientation: 'from-image' } as ImageBitmapOptions);
      const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(bitmap.width * scale);
      canvas.height = Math.round(bitmap.height * scale);
      canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.86));
      return blob && blob.size < original.size ? blob : original;
    } catch {
      return original;
    }
  }

  async function handlePost() {
    if (!file || posting) return;
    setPosting(true);
    setError('');
    try {
      const token = localStorage.getItem('token');
      if (!token) { router.push('/auth/login'); return; }

      const formData = new FormData();
      const image = await shrink(file);
      formData.append('image', image, image === file ? file.name : 'photo.jpg');
      if (caption.trim()) formData.append('caption', caption.trim());

      const res = await fetch(`${API_URL}/api/posts`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: formData,
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        throw new Error((res.status < 500 && data?.error?.message) || '');
      }
      // Land where the new post is visible.
      router.push('/profile');
    } catch (err: any) {
      setError(err?.name === 'Error' && err.message ? err.message : "Your photo didn't post. Try again.");
      setPosting(false);
    }
  }

  return (
    <Layout
      title="Post a photo"
      footer={preview && (<>
        {error && <p role="alert" className="pb-3 text-body text-live">{error}</p>}
        <button type="button" onClick={handlePost} data-guide="post-submit" aria-busy={posting || undefined} className="q-btn q-btn-gold q-btn-lg w-full">
          {posting ? 'Posting' : 'Post photo'}
        </button>
      </>)}
    >
      <Head><title>Post a photo - Be With Me</title></Head>
      <div className="mx-auto max-w-[430px] px-4 pt-2">
        <input ref={fileInputRef} type="file" accept="image/jpeg,image/png,image/webp,image/gif" onChange={handleFileChange} className="hidden" aria-label="Photo" tabIndex={-1} />
        {!preview ? (
          <button type="button" data-guide="post-photo" onClick={() => fileInputRef.current?.click()}
            className="flex h-[min(56vh,440px)] w-full flex-col items-center justify-center gap-4 rounded-[28px] bg-ink-900 active:opacity-80">
            <ImagePlus aria-hidden className="h-9 w-9" strokeWidth={1.7} />
            <span className="t-h2">Choose a photo</span>
          </button>
        ) : (
          <>
            <div className="relative mx-auto w-fit min-w-[140px] overflow-hidden rounded-[28px] bg-ink-900">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={preview} alt="The photo you picked" className="mx-auto block max-h-[46vh] max-w-full" />
              {!posting && (
                <button type="button" onClick={() => fileInputRef.current?.click()} className="q-btn q-btn-video absolute bottom-3 right-3">Change</button>
              )}
            </div>
            <label htmlFor="caption" className="t-name block pb-2 pt-5">Caption</label>
            <textarea id="caption" rows={3} maxLength={2200} value={caption} onChange={(e) => setCaption(e.target.value)} placeholder="Say something about it" className="input-field resize-none" />
          </>
        )}
        {error && !preview && <p role="alert" className="pt-3 text-body text-live">{error}</p>}
      </div>
    </Layout>
  );
}
