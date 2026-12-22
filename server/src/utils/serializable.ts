import { prisma } from './prisma';
import { AppError } from '../middleware/error';
import type { Tx } from '../services/paymentLedger';

const MAX_ATTEMPTS = 5;

/** Postgres asked us to run the transaction again; nothing was written. */
function isSerializationConflict(err: any): boolean {
  return err?.code === 'P2034' || (err?.code === 'P2010' && ['40001', '40P01'].includes(err?.meta?.code));
}

/**
 * A transaction that retries when it loses a race. `fn` may run several
 * times, so it must keep its side effects inside `tx`.
 */
export async function retrying<T>(
  fn: (tx: Tx) => Promise<T>,
  isolationLevel: 'Serializable' | 'ReadCommitted',
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await prisma.$transaction(fn, { isolationLevel });
    } catch (err) {
      if (!isSerializationConflict(err)) throw err;
      if (attempt >= MAX_ATTEMPTS) {
        throw new AppError(503, 'That was busy for a moment. Please try again.').withCode('BUSY');
      }
      await new Promise((r) => setTimeout(r, attempt * 20 + Math.random() * 40));
    }
  }
}

export const serializable = <T>(fn: (tx: Tx) => Promise<T>): Promise<T> => retrying(fn, 'Serializable');
