import type { Config } from 'tailwindcss';

// ── The Stage (2026-12) ─────────────────────────────────────────────────────
// Older screens name colours by hue (text-brand-300, bg-accent-violet/10,
// from-amber-400 ...). Rather than chase every use, each property resolves
// those names to its flat role: text reads as text, fills are quiet, borders
// are the one hairline and leftover gradients turn flat.
const SHADES = ['50', '100', '200', '300', '400', '500', '600', '700', '800', '900', '950'];
const TEXT_1 = 'rgb(var(--fg) / <alpha-value>)';
const CONTROL = 'rgb(var(--ink-800) / <alpha-value>)';
const GOLD = 'rgb(245 192 68 / <alpha-value>)';
// A function, so an opacity modifier (border-brand-500/40) still gives the hairline.
const HAIRLINE = (() => 'var(--border-hairline)') as unknown as string;
const HUES = ['pink', 'magenta', 'violet', 'indigo', 'blue', 'orange'];
const each = (keys: string[], value: string) => Object.fromEntries(keys.map((k) => [k, value]));

const config: Config = {
  content: ['./src/**/*.{js,ts,jsx,tsx,mdx}'],
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        // `white` is the theme foreground: white at night, indigo-black by
        // day. It is what lets ~1,600 existing `text-white` / `bg-white/N`
        // uses follow the theme. `paper` is literal white.
        white: 'rgb(var(--fg) / <alpha-value>)',
        paper: '#ffffff',
        // GOLD HOUR — brand is EMBER now (the action heat), not pink.
        brand: {
          50: '#fff4ee',
          100: '#ffe7db',
          200: '#ffcdb5',
          300: '#ffa983',
          400: '#ff8a5c',
          500: '#FF6A3D', // ember primary
          600: '#f04e1f',
          700: '#c93d15',
          800: '#a33413',
          900: '#7e2b12',
          950: '#45150a',
        },
        // Couture Nightfall — layered ink canvas (near-black → warm charcoal)
        // Values live in globals.css :root as layer-1 tokens; <alpha-value>
        // keeps every existing /NN opacity modifier working unchanged.
        ink: {
          950: 'rgb(var(--ink-950) / <alpha-value>)',
          900: 'rgb(var(--ink-900) / <alpha-value>)',
          800: 'rgb(var(--ink-800) / <alpha-value>)',
          700: 'rgb(var(--ink-700) / <alpha-value>)',
          600: 'rgb(var(--ink-600) / <alpha-value>)',
        },
        // Layer-2 semantic roles — new work references THESE, not raw hues.
        // `ground`, never `base`: a colour called base makes `text-base` paint
        // text in the page colour. globals.css keeps bg-base / from-base alive.
        ground: 'var(--bg-base)',
        raised: 'var(--bg-raised)',
        sunken: 'var(--bg-sunken)',
        // Color: whatever `data-hue` is set here or above. See globals.css.
        hue: { field: 'var(--hue-field)', deep: 'var(--hue-deep)', tint: 'var(--hue-tint)' },
        // Layer-3 tier tokens (supporter/vip/inner are the ONLY tier colors)
        tier: {
          supporter: 'var(--tier-supporter)',
          vip: 'var(--tier-vip)',
          inner: 'var(--tier-inner)',
        },
        surface: {
          DEFAULT: '#F8F8F8',
          dark: 'rgb(var(--ink-950) / <alpha-value>)', // the page ground (white by day, indigo night)
        },
        charcoal: 'rgb(var(--ink-900) / <alpha-value>)',
        glass: {
          DEFAULT: 'rgb(var(--fg) / 0.08)',
          light: 'rgb(var(--fg) / 0.12)',
          medium: 'rgb(var(--fg) / 0.16)',
        },
        // Molten gold — the signature metal of a gifting economy
        gold: {
          100: '#fff3d6',
          200: 'rgb(var(--gold-200) / <alpha-value>)',
          300: 'rgb(var(--gold-300) / <alpha-value>)', // molten highlight at night, gold ink by day
          400: '#f5c044', // gold base
          500: '#e8a81c',
          600: '#c4880f',
        },
        rose: {
          gold: '#F5C044',    // legacy alias — now true gold
        },
        violet: {
          deep: '#7C5CFF',    // deep violet accent
        },
        // Live red: the fill carries white text (5.1:1); the dot is brighter.
        live: { DEFAULT: '#D9182B', dot: '#FF3040' },
        // Universal neon celebration spectrum — tuned for the dark ink base.
        // For ALL creator types (gaming/music/talk/IRL), gifts, confetti, tags.
        accent: {
          pink: '#FF4FA3',    // energy / love (== brand-500)
          magenta: '#F038FF', // hot / hype
          violet: '#7C5CFF',  // premium / depth
          indigo: '#5A7CFF',
          blue: '#2E9BFF',    // cool / gaming
          sky: 'rgb(var(--acc-sky) / <alpha-value>)',
          cyan: 'rgb(var(--acc-cyan) / <alpha-value>)',    // fresh / live
          teal: 'rgb(var(--acc-teal) / <alpha-value>)',
          green: 'rgb(var(--acc-green) / <alpha-value>)',   // go / money / success
          lime: 'rgb(var(--acc-lime) / <alpha-value>)',
          yellow: 'rgb(var(--acc-yellow) / <alpha-value>)',  // spotlight / reward
          amber: 'rgb(var(--acc-amber) / <alpha-value>)',   // vip / gold energy
          orange: '#FF7A2F',  // hype / fire
          red: '#FF3B4E',     // urgent / live
        },
      },
      fontFamily: {
        sans: ['var(--font-inter)', 'Inter', 'system-ui', '-apple-system', 'sans-serif'],
        // ONE display face with character: Bricolage Grotesque (variable —
        // opsz 12–96, wdth 75–100, wght 200–800). A grotesque with a hand in
        // its curves, so it reads editorial rather than sports-poster, and it
        // is not an AI default. Retired Playfair Display here; the legacy
        // `--font-playfair` variable is aliased to `--font-display` in
        // _app.tsx so nothing that still reads it breaks.
        display: ['var(--font-display)', 'Bricolage Grotesque', 'Inter', 'system-ui', 'sans-serif'],
      },
      // One type scale. 13px is the floor for real text; `micro` is for tab
      // labels only. The big display settings are the .t-* classes in globals.css.
      fontSize: {
        display: ['34px', { lineHeight: '36px', letterSpacing: '-0.02em', fontWeight: '750' }],
        title: ['22px', { lineHeight: '26px', letterSpacing: '-0.012em', fontWeight: '700' }],
        'body-lg': ['17px', { lineHeight: '22px', fontWeight: '500' }],
        chat: ['16px', { lineHeight: '22px', fontWeight: '400' }],
        body: ['15px', { lineHeight: '20px', fontWeight: '400' }],
        label: ['13px', { lineHeight: '18px', fontWeight: '600' }],
        micro: ['11px', { lineHeight: '13px', fontWeight: '600' }],
      },
      textColor: {
        primary: 'var(--text-primary)',
        secondary: 'var(--text-secondary)',
        tertiary: 'var(--text-tertiary)',
        decorative: 'var(--text-decorative)',
        'on-gold': 'var(--on-gold)',
        // The fill red is too dark for small text on the ground.
        live: { DEFAULT: '#FF5A66', dot: '#FF3040' },
        brand: each(SHADES, TEXT_1),
        accent: { ...each(HUES, TEXT_1), red: '#FF5A66' },
      },
      backgroundColor: {
        brand: each(SHADES, CONTROL),
        accent: { ...each(HUES, CONTROL), red: '#D9182B' },
      },
      borderColor: {
        hairline: 'var(--border-hairline)',
        brand: each(SHADES, HAIRLINE),
        accent: { ...each(HUES, HAIRLINE), red: '#D9182B' },
      },
      ringColor: { brand: each(SHADES, GOLD) },
      gradientColorStops: {
        brand: each(SHADES, CONTROL),
        accent: each([...HUES, 'sky', 'cyan', 'teal', 'green', 'lime', 'yellow', 'amber', 'red'], CONTROL),
        gold: each(SHADES, CONTROL),
        rose: { ...each(SHADES, CONTROL), gold: CONTROL },
        violet: { ...each(SHADES, CONTROL), deep: CONTROL },
        live: { DEFAULT: CONTROL, dot: CONTROL },
        ...Object.fromEntries(
          ['amber', 'purple', 'pink', 'orange', 'yellow', 'fuchsia', 'indigo'].map((h) => [h, each(SHADES, CONTROL)]),
        ),
      },
      letterSpacing: {
        tightest: '-0.04em',
        editorial: '-0.03em',
      },
      borderRadius: {
        '2xl': '16px',
        '3xl': '20px',
        '4xl': '24px',
        '5xl': '28px',
      },
      animation: {
        'gift-float': 'giftFloat 2s ease-out forwards',
        'slide-up': 'slideUp 0.3s ease-out',
        // Nothing loops.
        'pulse': 'none',
        'ping': 'none',
        'pulse-glow': 'none',
        'pulse-live': 'none',
        'shimmer': 'none',
        'fade-in': 'fadeIn 0.3s ease-out',
        'scale-in': 'scaleIn 0.2s ease-out',
        'float': 'none',
        'ring-pulse': 'none',
        'glow-breathe': 'none',
        'aurora': 'none',
        'sheen': 'none',
        'rise': 'riseIn 120ms ease-out forwards',
        'blur-in': 'riseIn 120ms ease-out forwards',
        'gold-shimmer': 'none',
      },
      keyframes: {
        giftFloat: {
          '0%': { opacity: '1', transform: 'translateY(0) scale(1)' },
          '100%': { opacity: '0', transform: 'translateY(-200px) scale(1.5)' },
        },
        slideUp: {
          '0%': { opacity: '0', transform: 'translateY(20px)' },
          '100%': { opacity: '1', transform: 'translateY(0)' },
        },
        fadeIn: {
          '0%': { opacity: '0' },
          '100%': { opacity: '1' },
        },
        scaleIn: {
          '0%': { opacity: '0', transform: 'scale(0.9)' },
          '100%': { opacity: '1', transform: 'scale(1)' },
        },
        riseIn: {
          '0%': { opacity: '0' },
          '100%': { opacity: '1' },
        },
      },
      boxShadow: each(
        ['glow-sm', 'glow', 'glow-lg', 'glow-violet', 'glow-live', 'glass', 'glass-sm', 'gold-sm', 'gold', 'couture', 'lift', 'glow-cyan', 'glow-blue', 'glow-green', 'glow-amber', 'glow-orange', 'glow-magenta'],
        'none',
      ),
    },
  },
  // Nothing is blurred: surfaces are opaque.
  corePlugins: { backdropBlur: false, backdropFilter: false },
  plugins: [],
};

export default config;
