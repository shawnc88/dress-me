import { z } from 'zod';
import dotenv from 'dotenv';

dotenv.config();

// A paste error in the Render dashboard shipped STRIPE_SECRET_KEY as the whole
// "STRIPE_SECRET_KEY=sk_live_…" line with stray whitespace. Newlines in the value
// make Node reject Stripe's Authorization header, surfacing as an opaque
// "connection to Stripe" error — so sanitize pasted secrets at the boundary.
const pastedSecret = (name: string) =>
  z
    .string()
    .optional()
    .transform((raw) => {
      if (!raw) return undefined;
      let value = raw.trim();
      if (value.startsWith(`${name}=`)) value = value.slice(name.length + 1).trim();
      if (/^(['"]).*\1$/.test(value)) value = value.slice(1, -1).trim();
      if (value !== raw) {
        console.warn(`[env] ${name} contained stray characters — sanitized in code; fix the raw value in the Render dashboard`);
      }
      return value || undefined;
    });

/** A whole number. Left empty in the dashboard means the usual one, not zero. */
const limit = (usual: number) =>
  z.preprocess((raw) => (typeof raw === 'string' && !raw.trim() ? undefined : raw), z.coerce.number().int().min(0).default(usual));

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().default(3001),

  // Database
  DATABASE_URL: z.string(),
  REDIS_URL: z.string().default('redis://localhost:6379'),

  // Auth
  JWT_SECRET: z.string().min(32),
  JWT_EXPIRES_IN: z.string().default('7d'),

  // Stripe (optional until configured)
  STRIPE_SECRET_KEY: pastedSecret('STRIPE_SECRET_KEY'),
  // One signing secret per endpoint, comma-separated — see stripeWebhookSecrets().
  STRIPE_WEBHOOK_SECRET: pastedSecret('STRIPE_WEBHOOK_SECRET'),

  // ID check before a creator's first payout (services/payoutIdCheck.ts, docs/PAYOUT-ID-CHECK.md).
  // Off unless this is the literal 'true' and there is a STRIPE_SECRET_KEY. Each
  // check costs money, so both limits are kept in the database.
  PAYOUT_ID_CHECK_ENABLED: z.string().optional().transform((raw) => raw?.trim()),
  PAYOUT_ID_CHECK_MONTHLY_MAX: limit(25),
  PAYOUT_ID_CHECK_MAX_TRIES: limit(3),
  // Optional restricted key (rk_). Only it can read the age on an ID.
  STRIPE_IDENTITY_KEY: pastedSecret('STRIPE_IDENTITY_KEY'),

  // Fraction of gross Apple remits to us. Flip to 0.85 the day Small
  // Business Program is approved — no deploy needed.
  APPLE_STORE_RATE: z.coerce.number().min(0.5).max(1).default(0.7),

  // Streaming
  RTMP_SERVER_URL: z.string().default('rtmp://localhost:1935/live'),
  CDN_URL: z.string().optional(),

  // Mux Video Streaming
  MUX_TOKEN_ID: z.string().optional(),
  MUX_TOKEN_SECRET: z.string().optional(),
  MUX_WEBHOOK_SECRET: z.string().optional(),
  MUX_SIGNING_KEY_ID: z.string().optional(),
  MUX_SIGNING_KEY_SECRET: z.string().optional(),

  // LiveKit (WebRTC browser streaming)
  LIVEKIT_API_KEY: z.string().optional(),
  LIVEKIT_API_SECRET: z.string().optional(),
  LIVEKIT_WS_URL: z.string().optional(),
  // How a show's picture is laid out on its way to Mux. 'grid' is LiveKit's
  // built-in layout. 'page' is our own /egress page, and turns on guests on
  // camera: set it only after a private show has gone out through it.
  BROADCAST_LAYOUT: z.string().default('grid'),

  // AI Services
  ANTHROPIC_API_KEY: z.string().optional(),
  OPENAI_API_KEY: z.string().optional(),
  // The studio helper's paid second reader. A key alone never turns it on:
  // this has to be the literal 'true' as well. Both limits are kept in the
  // database. Without it the helper works on the phone, at no cost.
  HELPER_AI_ENABLED: z.string().optional().transform((raw) => raw?.trim()),
  HELPER_AI_MONTHLY_USD: z.coerce.number().min(0).max(1000).default(10),
  HELPER_AI_DAILY_LIMIT: z.coerce.number().int().min(0).default(20),

  // Push Notifications (VAPID)
  VAPID_PUBLIC_KEY: z.string().optional(),
  VAPID_PRIVATE_KEY: z.string().optional(),
  VAPID_SUBJECT: z.string().default('mailto:admin@bewithme.live'),

  // App
  CLIENT_URL: z.string().default('http://localhost:3000'),
  API_URL: z.string().default('http://localhost:3001'),

  // Observability
  SENTRY_DSN: z.string().optional(),
  SENTRY_TRACES_SAMPLE_RATE: z.coerce.number().min(0).max(1).default(0.1),

  // Email (Resend). Without RESEND_API_KEY, emails log to console (dev mode).
  RESEND_API_KEY: z.string().optional(),
  EMAIL_FROM: z.string().default('Be With Me <noreply@bewithme.live>'),
  // Where user reports/blocks are sent for developer review (App Store Guideline 1.2).
  MODERATION_ALERT_EMAIL: z.string().default('safety@bewithme.live'),

  // iOS bundle ID — Apple purchases made in any other app are refused.
  IOS_BUNDLE_ID: z
    .string()
    .optional()
    .transform((raw) => raw?.trim() || 'me.bewithmeapp.app'),
  // App Review and TestFlight buy in Apple's sandbox against production. Only
  // these usernames (comma list, exact case) may use those purchases there.
  // Listed names cannot be registered; create the account before adding it.
  APPLE_SANDBOX_USERNAMES: z
    .string()
    .default('ava_live,appreviewer')
    .transform((raw) => raw.split(',').map((name) => name.trim()).filter(Boolean)),

  // ─── Be With Me Plus ───────────────────────────────────────────────
  // PLUS_SALES_ENABLED is the kill switch: anything but the literal
  // 'false' leaves the sale on. The spec holds the Plus sale until
  // gifting has a pulse, so Render sets it to 'false' until then.
  PLUS_SALES_ENABLED: z.string().default('true'),
  PLUS_PRICE_CENTS: z.coerce.number().int().min(0).default(799),
  PLUS_YEARLY_CENTS: z.coerce.number().int().min(0).default(7999),
  // 500 Threads = $2.38 of payout liability per member per month. This is
  // the only perk with a hard recurring cost — never raise it casually.
  PLUS_DROP_THREADS: z.coerce.number().int().min(0).default(500),
  // Off-live gifts are withdrawable only after this hold (anti-laundering).
  OFFLIVE_HOLD_DAYS: z.coerce.number().int().min(0).default(14),
  // Same hold for gifts sent in a live room or by a club pool.
  LIVE_HOLD_DAYS: z.coerce.number().int().min(0).default(14),
});

export const env = envSchema.parse(process.env);
export type Env = z.infer<typeof envSchema>;

/** Every configured Stripe signing secret; a webhook tries each in turn. */
export function stripeWebhookSecrets(raw = env.STRIPE_WEBHOOK_SECRET): string[] {
  return (raw ?? '').split(',').map((secret) => secret.trim()).filter(Boolean);
}
