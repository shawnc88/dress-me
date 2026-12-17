// Appearance: 'auto' follows the phone, 'light' and 'dark' pin it.
// The class lands on <html> before first paint (see THEME_BOOT in _document),
// and this module keeps it in sync afterwards.

export type ThemeMode = 'auto' | 'light' | 'dark';
const KEY = 'bwm-theme';
const GROUND = { light: '#ffffff', dark: '#07060E' } as const;

export function getThemeMode(): ThemeMode {
  if (typeof window === 'undefined') return 'auto';
  try {
    const v = localStorage.getItem(KEY);
    return v === 'light' || v === 'dark' ? v : 'auto';
  } catch {
    return 'auto';
  }
}

export function resolveTheme(mode: ThemeMode): 'light' | 'dark' {
  if (mode !== 'auto') return mode;
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function applyTheme(mode: ThemeMode = getThemeMode()): void {
  const resolved = resolveTheme(mode);
  document.documentElement.classList.toggle('dark', resolved === 'dark');
  document.documentElement.style.colorScheme = resolved;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', GROUND[resolved]);
}

export function setThemeMode(mode: ThemeMode): void {
  try {
    if (mode === 'auto') localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, mode);
  } catch {}
  applyTheme(mode);
}

/** Re-apply when the phone flips between day and night (auto mode only). */
export function watchSystemTheme(): () => void {
  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  const on = () => { if (getThemeMode() === 'auto') applyTheme('auto'); };
  mq.addEventListener('change', on);
  return () => mq.removeEventListener('change', on);
}

/** Inline, render-blocking: sets the class before the first paint. */
export const THEME_BOOT = `(function(){try{var m=localStorage.getItem('${KEY}');var d=m==='dark'||(m!=='light'&&window.matchMedia('(prefers-color-scheme: dark)').matches);var e=document.documentElement;if(d)e.classList.add('dark');e.style.colorScheme=d?'dark':'light';var t=document.querySelector('meta[name="theme-color"]');if(t)t.setAttribute('content',d?'#07060E':'#ffffff');}catch(e){}})();`;
