import { SeoLink } from './rich';

export function SeoGuideLinks() {
  return (
    <nav aria-label="Creator guides" style={{ marginTop: 32, paddingBottom: 16 }}>
      <ul style={{ listStyle: 'none', padding: 0, margin: 0 }}>
        <li><SeoLink className="flex min-h-[44px] items-center underline underline-offset-2" href="/live-streaming-app-that-pays-creators">How Be With Me pays creators</SeoLink></li>
        <li><SeoLink className="flex min-h-[44px] items-center underline underline-offset-2" href="/get-paid-to-go-live-with-few-followers">How to get paid to go live with few followers</SeoLink></li>
      </ul>
    </nav>
  );
}
