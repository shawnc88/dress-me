import './instrument';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import * as Sentry from '@sentry/node';
import Stripe from 'stripe';
import { createServer } from 'http';
import { Server as SocketServer } from 'socket.io';
import { env } from './config/env';
import { prisma } from './utils/prisma';
import { errorHandler } from './middleware/error';
import { authRouter } from './routes/auth';
import { userRouter } from './routes/users';
import { streamRouter } from './routes/streams';
import { subscriptionRouter } from './routes/subscriptions';
import { threadRouter } from './routes/threads';
import { giveawayRouter } from './routes/giveaways';
import { creatorRouter } from './routes/creators';
import { recommendationRouter } from './routes/recommendations';
import { muxWebhookRouter } from './routes/muxWebhook';
import { livekitRouter } from './routes/livekit';
import { raffleRouter } from './routes/raffle';
import { postRouter } from './routes/posts';
import { feedRouter } from './routes/feed';
import { moderationRouter } from './routes/moderation';
import { viralRouter } from './routes/viral';
import { notificationRouter } from './routes/notifications';
import { adminRouter } from './routes/admin';
import { engagementRouter } from './routes/engagement';
import { growthRouter } from './routes/growth';
import { storyRouter } from './routes/stories';
import { reelRouter } from './routes/reels';
import { searchRouter } from './routes/search';
import { personalizedFeedRouter } from './routes/personalizedFeed';
import { smartPushRouter } from './routes/smartPush';
import { creatorGrowthRouter } from './routes/creatorGrowth';
import { messageRouter } from './routes/messages';
import { creatorTierRouter } from './routes/creatorTiers';
import { fanSubscriptionRouter } from './routes/fanSubscriptions';
import { plusRouter } from './routes/plus';
import { membershipRouter } from './routes/memberships';
import { poolRouter } from './routes/pools';
import { pinRouter } from './routes/pins';
import { replayRouter, streamReplayRouter } from './routes/replays';
import { suiteRouter } from './routes/suite';
import { monetizationRouter } from './routes/monetization';
import { noteRouter } from './routes/notes';
import { fanClubRouter } from './routes/fanClub';
import { playbookRouter } from './routes/playbook';
import { callRouter } from './routes/calls';
import { sweepIdChecks } from './services/payoutIdCheck';
import { ageRouter } from './routes/age';
import { helperRouter } from './routes/helper';
import { sweepWelcomes } from './services/welcome';
import { sweepHouseChannels } from './services/houseChannels';
import { setupChatSocket } from './services/streaming/chat';
import { setupSuiteSocket } from './services/suite/suiteSocket';
import { startSubscriptionExpiryJob } from './services/subscriptionExpiry';
import { runPlusGrantSweep } from './services/plusGifts';
import { recoverOpenPools } from './services/pools';
import { notifyShowsStartingSoon } from './services/smartPush';
import { sweepSocialImports } from './services/socialImport';
import { bumpMissedRecurringShows } from './services/recurrence';
import { openAllowedShows, sweepClosedAccounts } from './services/birthDate';
import { sweepViewerCounts } from './services/presence';
import { CAMERA_CHECK_MS, sweepCameras } from './services/cameraWatch';
import { sweepGuests } from './services/suite/guests';
import rateLimit from 'express-rate-limit';
import { logger } from './utils/logger';

const app = express();
const httpServer = createServer(app);

// Refunding an unclaimed gift needs a Stripe client; the sweep degrades to
// "mark EXPIRED, no refund" (and logs it) when Stripe isn't configured.
const stripeForJobs = env.STRIPE_SECRET_KEY
  ? new Stripe(env.STRIPE_SECRET_KEY, { apiVersion: '2025-03-31.basil' as any })
  : null;

// Bound how long a single HTTP request may hold a connection open. Without this
// a slow/stuck request (e.g. a hung DB query) keeps its socket alive forever,
// and under load those pile up and starve the server. 45s is well above any
// normal API call or Socket.IO long-poll but kills truly stuck requests.
httpServer.requestTimeout = 45_000;
httpServer.headersTimeout = 50_000;

// CORS origins (support multiple for prod + dev)
const allowedOrigins = [env.CLIENT_URL, 'https://bewithme.live', 'https://www.bewithme.live', 'https://dressmeapp.me', 'https://www.dressmeapp.me', 'https://client-gold-two-81.vercel.app', 'http://localhost:3000'].filter(Boolean) as string[];

// Vercel preview deployments for this project (client-git-<branch>-…, client-<hash>-…).
// Scoped to our Vercel team slug so arbitrary *.vercel.app origins are NOT allowed.
const previewOriginRegex = /^https:\/\/[a-z0-9-]+-shawnc88s-projects\.vercel\.app$/;

// Shared origin check for both HTTP + Socket.IO. Allows no-origin requests
// (native app / curl / server-to-server), the static list, and project previews.
function corsOrigin(
  origin: string | undefined,
  cb: (err: Error | null, allow?: boolean) => void,
) {
  if (!origin || allowedOrigins.includes(origin) || previewOriginRegex.test(origin)) {
    return cb(null, true);
  }
  return cb(null, false);
}

// Socket.IO for real-time chat
const io = new SocketServer(httpServer, {
  cors: {
    origin: corsOrigin,
    methods: ['GET', 'POST'],
  },
});

// Trust proxy for correct client IP behind reverse proxies (Render, etc.)
app.set('trust proxy', 1);

// Webhooks — MUST be registered BEFORE express.json() (need raw body)
app.use('/api/mux/webhook', muxWebhookRouter);
app.use('/api/threads/webhook', express.raw({ type: 'application/json' }), threadRouter);
app.use('/api/fan-subscriptions/webhook', express.raw({ type: 'application/json' }), fanSubscriptionRouter);

// Middleware
app.use(helmet());
app.use(cors({ origin: corsOrigin, credentials: true }));
app.use(morgan('combined'));
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));

// Health check (both paths for compatibility) — verifies DB connectivity
app.get('/health', async (_req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.json({ status: 'ok', db: 'connected', timestamp: new Date().toISOString() });
  } catch {
    res.status(503).json({ status: 'unhealthy', db: 'disconnected', timestamp: new Date().toISOString() });
  }
});
app.get('/healthz', async (_req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.json({ status: 'ok', db: 'connected', timestamp: new Date().toISOString() });
  } catch {
    res.status(503).json({ status: 'unhealthy', db: 'disconnected', timestamp: new Date().toISOString() });
  }
});

// Strict rate limiter on credential routes (login/register/forgot/reset —
// all POSTs). GET /api/auth/me is identity hydration: every app boot calls
// it, so it must not share the 10/min credential bucket (429s there read as
// random logouts, and NAT'd users share the IP bucket).
const authLimiter = rateLimit({
  windowMs: 60_000,
  max: 10,
  message: { error: 'Too many attempts, try again later' },
  skip: (req) => req.method === 'GET',
});

// API Routes
app.use('/api/auth', authLimiter, authRouter);
app.use('/api/users', userRouter);
app.use('/api/streams', streamRouter);
app.use('/api/subscriptions', subscriptionRouter);
app.use('/api/threads', threadRouter);
app.use('/api/giveaways', giveawayRouter);
app.use('/api/creators', creatorRouter);
app.use('/api/recommendations', recommendationRouter);
app.use('/api/livekit', livekitRouter);
app.use('/api/raffle', raffleRouter);
app.use('/api/posts', postRouter);
app.use('/api/feed', feedRouter);
app.use('/api/moderation', moderationRouter);
// Invites: creating and claiming can pay coins; opening a link stays free.
const inviteLimiter = rateLimit({
  windowMs: 10 * 60_000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: { message: 'Too many invite requests. Please try again in a few minutes.' } },
  skip: (req) => req.method !== 'POST',
});
app.use('/api/viral/referral', inviteLimiter);
app.use('/api/viral', viralRouter);
app.use('/api/notifications', notificationRouter);
app.use('/api/admin', adminRouter);
app.use('/api/engagement', engagementRouter);
app.use('/api/growth', growthRouter);
app.use('/api/stories', storyRouter);
app.use('/api/reels', reelRouter);
app.use('/api/search', searchRouter);
// personalizedFeedRouter defines '/personalized' itself — mounting it at
// '/api/feed/personalized' double-pathed the launch feed to
// /api/feed/personalized/personalized, 404ing the ranked home feed (client
// silently fell back to raw /api/streams). feedRouter (above) is mounted
// first, so its /event and /following keep winning as before.
app.use('/api/feed', personalizedFeedRouter);
app.use('/api/push', smartPushRouter);
app.use('/api/creators/growth', creatorGrowthRouter);
app.use('/api/messages', messageRouter);
app.use('/api/creator-tiers', creatorTierRouter);
app.use('/api/monetization', monetizationRouter);
app.use('/api/notes', noteRouter);
app.use('/api/fan-club', fanClubRouter);
app.use('/api/creators/playbook', playbookRouter);
app.use('/api/calls', callRouter);
app.use('/api/age', ageRouter);
app.use('/api/helper', helperRouter);

// Rate-limited subscription endpoints
const checkoutLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 10, // 10 requests per minute per IP
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: { message: 'Too many checkout attempts. Please try again in a minute.' } },
});
const webhookLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 100,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: { message: 'Webhook rate limit exceeded' } },
  // Stripe sends renewals in bursts from a few addresses, and the signature
  // check already turns away anyone else. Same as /api/threads/webhook.
  skip: (req) => req.path.startsWith('/stripe'),
});
app.use('/api/fan-subscriptions/checkout', checkoutLimiter);
app.use('/api/fan-subscriptions/webhook', webhookLimiter);
app.use('/api/fan-subscriptions', fanSubscriptionRouter);

// Be With Me Plus — same checkout rate limit as the membership rail.
// Plus webhooks ride the existing fan-subscription webhook routes.
app.use('/api/plus/checkout', checkoutLimiter);

// The gift rails mount a PURCHASE and a READ under the same path prefix
// (`POST /gift` + `GET /gift/recipients`, `POST /gift` + `GET /gift/quote`),
// and the recipient picker is a typeahead — so the bucket skips GETs, the
// same way authLimiter does for /api/auth/me.
const giftPurchaseLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: { message: 'Too many checkout attempts. Please try again in a minute.' } },
  skip: (req) => req.method !== 'POST',
});
app.use('/api/plus/gift', giftPurchaseLimiter);
app.use('/api/plus', plusRouter);

// Sponsor a seat (gifted creator membership) — one-time Stripe payment.
app.use('/api/memberships/gift', giftPurchaseLimiter);
app.use('/api/memberships', membershipRouter);

// Club pools ("send as club"). Chipping in spends Threads, so it is rate
// limited like a checkout rather than like a read.
app.use('/api/pools', poolRouter);

// Plus replay library.
app.use('/api/replays', replayRouter);

app.use('/api/streams', suiteRouter);
// Both of these define '/:id/...' sub-paths only, so they cannot shadow
// streamRouter's '/:id' (mounted first) — same pattern as suiteRouter.
app.use('/api/streams', pinRouter);
app.use('/api/streams', streamReplayRouter);

// Sentry error handler must come before any custom error middleware
Sentry.setupExpressErrorHandler(app);

// Error handler (must be last)
app.use(errorHandler);

// Expose io on app locals so REST routes can emit realtime events
app.locals.io = io;

// Socket.IO chat + suite events
setupChatSocket(io);
setupSuiteSocket(io);

// Start server
httpServer.listen(env.PORT, () => {
  logger.info(`Be With Me API running on port ${env.PORT}`);
  logger.info(`Environment: ${env.NODE_ENV}`);

  // Start background jobs
  startSubscriptionExpiryJob();

  // Welcome message from the house account: catch up shortly after boot, then hourly.
  setTimeout(() => { sweepWelcomes().catch(() => {}); }, 60 * 1000);
  setInterval(() => { sweepWelcomes().catch(() => {}); }, 60 * 60 * 1000);

  // House channels post their scheduled clips; checked every 15 minutes.
  setTimeout(() => { sweepHouseChannels().catch(() => {}); }, 3 * 60 * 1000);
  setInterval(() => { sweepHouseChannels().catch(() => {}); }, 15 * 60 * 1000);

  // Accounts closed for being under 18: finish whatever was missed.
  const closedSweep = () => { sweepClosedAccounts().catch((err) => logger.error(`Closed accounts check failed: ${err?.message || err}`)); };
  setTimeout(closedSweep, 30 * 1000);
  setInterval(closedSweep, 60 * 60 * 1000);

  // Imported YouTube uploads: refresh every 30 minutes (and once shortly after boot)
  setInterval(() => { sweepSocialImports().catch(() => {}); }, 30 * 60 * 1000);
  setTimeout(() => { sweepSocialImports().catch(() => {}); }, 60 * 1000);

  // T-15 show reminders — appointment viewing is the retention loop
  setInterval(() => {
    notifyShowsStartingSoon().catch(() => {});
    // Missed weekly shows roll themselves forward, RSVPs intact
    bumpMissedRecurringShows().catch(() => {});
    openAllowedShows().catch(() => {});
  }, 5 * 60 * 1000);

  // ID checks: what a lost message from Stripe or a restart left undone.
  setInterval(() => { sweepIdChecks().catch(() => {}); }, 60 * 60 * 1000);

  // People who close the app without leaving drop out of the viewer counts.
  setInterval(() => { sweepViewerCounts().catch(() => {}); }, 15 * 1000);

  // A host whose camera stopped and did not come back: end the show.
  setInterval(() => { sweepCameras().catch(() => {}); }, CAMERA_CHECK_MS);

  // Guests on camera: free the places of people who dropped out, and never let
  // guests keep a show on air once the host is gone.
  setInterval(() => { sweepGuests().catch(() => {}); }, 15 * 1000);

  // Gifted-Plus clock: the 2nd..Nth monthly drop of a multi-month gift, the
  // monthly drop a YEARLY member is owed between invoices, the 90-day expiry
  // + refund of unclaimed gifts, and retiring a gift whose months ran out.
  // Boot + every 24 h: a missed drop or an unrefunded gift is real money, and
  // Render restarts more often than once a day. Every step is idempotent.
  const DAILY_SWEEP_MS = 24 * 60 * 60 * 1000;
  const runGrantSweep = () =>
    runPlusGrantSweep(stripeForJobs).catch((err) =>
      logger.error(`Plus grant sweep failed: ${err?.message || err}`),
    );
  setTimeout(runGrantSweep, 20_000);
  setInterval(runGrantSweep, DAILY_SWEEP_MS);

  // A deploy mid-pool must never strand escrowed Threads: resolve the pools
  // that died while we were down, re-arm the ones still inside their window.
  recoverOpenPools().catch((err) =>
    logger.error(`Pool recovery failed: ${err?.message || err}`),
  );
});

// Graceful shutdown — actually wait for HTTP + socket drain before exiting so
// in-flight requests finish cleanly instead of getting terminated mid-flight.
const gracefulShutdown = async (signal: string) => {
  logger.info(`Received ${signal}. Shutting down gracefully...`);
  // Force-exit if shutdown hangs (e.g., long-lived socket never closes)
  const forceExit = setTimeout(() => {
    logger.error('Shutdown took too long; force-exiting');
    process.exit(1);
  }, 15_000);
  try {
    await new Promise<void>((resolve, reject) => {
      httpServer.close((err) => (err ? reject(err) : resolve()));
    });
    logger.info('HTTP server closed');
    await new Promise<void>((resolve) => io.close(() => resolve()));
    logger.info('Socket.IO closed');
    await prisma.$disconnect();
    logger.info('Prisma disconnected');
    clearTimeout(forceExit);
    process.exit(0);
  } catch (err: any) {
    logger.error(`Shutdown error: ${err?.message || err}`);
    clearTimeout(forceExit);
    process.exit(1);
  }
};

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

export { app, httpServer, io };
