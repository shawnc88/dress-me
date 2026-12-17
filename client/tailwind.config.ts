import type { Config } from 'tailwindcss';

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
        base: 'var(--bg-base)',
        raised: 'var(--bg-raised)',
        sunken: 'var(--bg-sunken)',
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
        live: '#FF3040',      // luxury red for LIVE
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
      // One type scale, enforced. `micro` (11px) is the HARD floor — sub-11px
      // was a Guideline 4 App Review rejection; never go below it.
      fontSize: {
        display: ['32px', { lineHeight: '1.05', letterSpacing: '-0.02em', fontWeight: '800' }],
        title: ['22px', { lineHeight: '1.15', letterSpacing: '-0.01em', fontWeight: '700' }],
        'body-lg': ['17px', { lineHeight: '1.4', fontWeight: '500' }],
        body: ['15px', { lineHeight: '1.45', fontWeight: '400' }],
        label: ['13px', { lineHeight: '1.2', fontWeight: '600' }],
        micro: ['11px', { lineHeight: '1.2', letterSpacing: '0.08em', fontWeight: '600' }],
      },
      textColor: {
        primary: 'var(--text-primary)',
        secondary: 'var(--text-secondary)',
        tertiary: 'var(--text-tertiary)',
        decorative: 'var(--text-decorative)',
      },
      borderColor: {
        hairline: 'var(--border-hairline)',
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
        'pulse-glow': 'pulseGlow 2s ease-in-out infinite',
        'pulse-live': 'pulseLive 2s ease-in-out infinite',
        'shimmer': 'shimmer 2s linear infinite',
        'fade-in': 'fadeIn 0.3s ease-out',
        'scale-in': 'scaleIn 0.2s ease-out',
        'float': 'float 3s ease-in-out infinite',
        'ring-pulse': 'ringPulse 2s ease-in-out infinite',
        'glow-breathe': 'glowBreathe 3s ease-in-out infinite',
        // Couture Nightfall
        'aurora': 'auroraShift 18s ease-in-out infinite',
        'sheen': 'sheenSweep 6s ease-in-out infinite',
        'rise': 'riseIn 0.6s cubic-bezier(0.22,1,0.36,1) forwards',
        'blur-in': 'blurIn 0.7s cubic-bezier(0.22,1,0.36,1) forwards',
        'gold-shimmer': 'goldShimmer 4s linear infinite',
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
        pulseGlow: {
          '0%, 100%': { boxShadow: '0 0 5px rgba(255,106,61,0.5)' },
          '50%': { boxShadow: '0 0 20px rgba(255,106,61,0.8)' },
        },
        pulseLive: {
          '0%, 100%': { boxShadow: '0 0 4px rgba(255,48,64,0.4)' },
          '50%': { boxShadow: '0 0 16px rgba(255,48,64,0.8)' },
        },
        shimmer: {
          '0%': { backgroundPosition: '-200% 0' },
          '100%': { backgroundPosition: '200% 0' },
        },
        fadeIn: {
          '0%': { opacity: '0' },
          '100%': { opacity: '1' },
        },
        scaleIn: {
          '0%': { opacity: '0', transform: 'scale(0.9)' },
          '100%': { opacity: '1', transform: 'scale(1)' },
        },
        float: {
          '0%, 100%': { transform: 'translateY(0)' },
          '50%': { transform: 'translateY(-6px)' },
        },
        ringPulse: {
          '0%, 100%': { boxShadow: '0 0 0 2px rgba(255,48,64,0.4)' },
          '50%': { boxShadow: '0 0 0 4px rgba(255,48,64,0.7)' },
        },
        glowBreathe: {
          '0%, 100%': { filter: 'drop-shadow(0 0 4px rgba(245,192,68,0.3))' },
          '50%': { filter: 'drop-shadow(0 0 12px rgba(245,192,68,0.6))' },
        },
        // Couture Nightfall
        auroraShift: {
          '0%, 100%': { transform: 'translate3d(0,0,0) scale(1)', opacity: '0.55' },
          '33%': { transform: 'translate3d(4%,-3%,0) scale(1.08)', opacity: '0.8' },
          '66%': { transform: 'translate3d(-3%,2%,0) scale(1.04)', opacity: '0.65' },
        },
        sheenSweep: {
          '0%': { transform: 'translateX(-120%) skewX(-18deg)', opacity: '0' },
          '18%': { opacity: '0.55' },
          '40%, 100%': { transform: 'translateX(220%) skewX(-18deg)', opacity: '0' },
        },
        riseIn: {
          '0%': { opacity: '0', transform: 'translateY(22px)' },
          '100%': { opacity: '1', transform: 'translateY(0)' },
        },
        blurIn: {
          '0%': { opacity: '0', filter: 'blur(14px)', transform: 'translateY(10px)' },
          '100%': { opacity: '1', filter: 'blur(0)', transform: 'translateY(0)' },
        },
        goldShimmer: {
          '0%': { backgroundPosition: '0% 50%' },
          '100%': { backgroundPosition: '200% 50%' },
        },
      },
      backdropBlur: {
        xs: '2px',
      },
      boxShadow: {
        'glow-sm': '0 0 8px rgba(255,106,61,0.35)',
        'glow': '0 0 16px rgba(255,106,61,0.45)',
        'glow-lg': '0 0 32px rgba(255,106,61,0.55)',
        'glow-violet': '0 0 20px rgba(124,92,255,0.4)',
        'glow-live': '0 0 12px rgba(255,48,64,0.5)',
        'glass': '0 8px 32px rgba(0,0,0,0.4)',
        'glass-sm': '0 4px 16px rgba(0,0,0,0.3)',
        // Gold Hour — molten luminance + deep lift
        'gold-sm': '0 0 12px rgba(245,192,68,0.3)',
        'gold': '0 0 28px rgba(245,192,68,0.38)',
        'couture': '0 24px 70px -24px rgba(0,0,0,0.85), 0 2px 0 0 rgba(255,255,255,0.04) inset',
        'lift': '0 30px 80px -40px rgba(0,0,0,0.9)',
        // Neon celebration glows (universal accent spectrum)
        'glow-cyan': '0 0 20px rgba(34,224,214,0.5)',
        'glow-blue': '0 0 20px rgba(46,155,255,0.5)',
        'glow-green': '0 0 20px rgba(61,224,122,0.5)',
        'glow-amber': '0 0 20px rgba(255,176,32,0.5)',
        'glow-orange': '0 0 20px rgba(255,122,47,0.5)',
        'glow-magenta': '0 0 22px rgba(240,56,255,0.5)',
      },
    },
  },
  plugins: [],
};

export default config;
