import Stripe from 'stripe';

// ─── Stripe payload shapes ────────────────────────────────────────────────
//
// Each webhook endpoint is pinned to its own API version, so both the classic
// and the 2025 "basil" layouts arrive: basil moved current_period_end onto the
// subscription items, invoice.subscription under invoice.parent, and
// invoice.payment_intent into invoice.payments.

const idOf = (ref: any): string | undefined => (typeof ref === 'string' ? ref : ref?.id) || undefined;

export const stripeId = idOf;

export function subscriptionPeriodEnd(sub: any): Date | null {
  const ends = (sub?.items?.data ?? []).map((item: any) => item.current_period_end).filter(Boolean);
  const end = sub?.current_period_end ?? (ends.length ? Math.max(...ends) : null);
  return end ? new Date(end * 1000) : null;
}

export function invoiceSubscriptionId(invoice: any): string | undefined {
  return idOf(invoice?.subscription) ?? idOf(invoice?.parent?.subscription_details?.subscription);
}

/** The subscription's metadata as it was when the invoice was made. */
export function invoiceSubscriptionMetadata(invoice: any): Record<string, string> {
  return invoice?.subscription_details?.metadata ?? invoice?.parent?.subscription_details?.metadata ?? {};
}

/** The payment intent that paid (or tried to pay) this invoice. */
export function invoicePaymentKey(invoice: any): string | null {
  const direct = idOf(invoice?.payment_intent);
  if (direct) return direct;
  const payments: any[] = invoice?.payments?.data ?? [];
  const chosen = payments.find((p) => p.status === 'paid') ?? payments[0];
  return idOf(chosen?.payment?.payment_intent) ?? null;
}

/** The period this invoice pays for, in unix seconds. Proration lines end no later than the real one. */
export function invoicePeriod(invoice: any): { start: number; end: number | null } {
  const periods = (invoice?.lines?.data ?? []).map((line: any) => line.period).filter((p: any) => p?.end);
  const main = periods.sort((a: any, b: any) => b.end - a.end || b.start - a.start)[0];
  return {
    start: main?.start ?? invoice?.period_start ?? Math.floor(Date.now() / 1000),
    end: main?.end ?? invoice?.period_end ?? null,
  };
}

/** Same as a Checkout Session's money having arrived; delayed methods complete unpaid first. */
export const sessionIsPaid = (session: Stripe.Checkout.Session) => session.payment_status !== 'unpaid';

/** Our payment key for a one-time Checkout payment. */
export const sessionPaymentKey = (session: Stripe.Checkout.Session) => idOf(session.payment_intent) ?? session.id;
