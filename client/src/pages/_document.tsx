import { Html, Head, Main, NextScript } from 'next/document';

// The first screen always talks to the API and to Mux. Opening those
// connections while the page itself is still downloading saves the handshake
// (several round trips on a phone network) off the first feed request.
function originOf(url: string | undefined): string | null {
  try { return url ? new URL(url).origin : null; } catch { return null; }
}
const API_ORIGIN = originOf(process.env.NEXT_PUBLIC_API_URL);

export default function Document() {
  return (
    <Html lang="en" className="dark" style={{ colorScheme: 'dark' }}>
      <Head>
        {/* iOS web app meta */}
        <meta name="apple-mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
        <meta name="apple-mobile-web-app-title" content="Be With Me" />
        <meta name="format-detection" content="telephone=no" />

        {/* Theme color for iOS status bar */}
        <meta name="theme-color" content="#07060E" />

        {/* PWA — manifest + icons (installable on Android/desktop; a no-op
            inside the iOS Capacitor webview, which ignores web manifests) */}
        <link rel="manifest" href="/manifest.webmanifest" />
        <link rel="icon" type="image/png" sizes="192x192" href="/icon-192.png" />
        <link rel="apple-touch-icon" href="/apple-touch-icon.png" />

        {API_ORIGIN && <link rel="preconnect" href={API_ORIGIN} crossOrigin="anonymous" />}
        <link rel="preconnect" href="https://image.mux.com" />
        <link rel="preconnect" href="https://stream.mux.com" crossOrigin="anonymous" />

        {/* Prevent iOS text size adjustment */}
        <meta name="x-apple-disable-message-reformatting" />

        {/* NOTE: the viewport meta lives ONLY in _app.tsx. A second viewport tag
            here (even one that only adds viewport-fit) is applied wholesale by
            WebKit as the LAST-seen viewport, dropping width=device-width and
            scaling the whole page down on iPad — the App Store "small text"
            (Guideline 4) cause. _app.tsx already sets viewport-fit=cover. */}
      </Head>
      <body>
        <Main />
        <NextScript />
      </body>
    </Html>
  );
}
