import * as Sentry from '@sentry/node';
import { env } from './env';

let initialized = false;

/** Birth dates, and what someone said to the studio helper, travel in these requests' bodies, so the body stays out of reports. */
export function withoutBirthDate<T extends { request?: { url?: string; data?: unknown } }>(event: T): T {
  if (/\/api\/age|\/birth-date|\/auth\/register|\/api\/helper/.test(event.request?.url ?? '')) delete event.request!.data;
  return event;
}

export function initSentry() {
  if (initialized) return;
  if (!env.SENTRY_DSN) return;

  Sentry.init({
    dsn: env.SENTRY_DSN,
    environment: env.NODE_ENV,
    tracesSampleRate: env.SENTRY_TRACES_SAMPLE_RATE,
    sendDefaultPii: false,
    beforeSend: withoutBirthDate,
    beforeSendTransaction: withoutBirthDate,
  });

  initialized = true;
}

export function isSentryEnabled() {
  return initialized;
}

export { Sentry };
