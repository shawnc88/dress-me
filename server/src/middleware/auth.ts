import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { env } from '../config/env';
import { AppError } from './error';
import { accountClosed, closedAccounts } from '../services/closedAccounts';
import { logger } from '../utils/logger';

export interface AuthPayload {
  userId: string;
  role: string;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthPayload;
    }
  }
}

/** Whose sign-in this is, or null when it isn't a good one. Says nothing about whether the account may still be used. */
export function readToken(token: unknown): AuthPayload | null {
  try {
    return jwt.verify(String(token), env.JWT_SECRET, { algorithms: ['HS256'] }) as AuthPayload;
  } catch {
    return null;
  }
}

/**
 * May this sign-in still be used? A sign-in lasts days and can't be taken back,
 * so a closed or deleted account is looked for each time (see closedAccounts).
 */
export async function signInState(userId: string): Promise<'open' | 'closed' | 'deleted'> {
  const accounts = await closedAccounts().catch((err) => {
    logger.error(`Closed accounts could not be read: ${err?.code || err?.name}`);
    // Not a 401: nobody is signed out because the database was away for a moment.
    throw new AppError(503, "That didn't work. Try again in a moment.");
  });
  return accounts.deleted.has(userId) ? 'deleted' : accounts.userIds.has(userId) ? 'closed' : 'open';
}

const bearer = (req: Request) => {
  const header = req.headers.authorization;
  return header?.startsWith('Bearer ') ? header.slice(7) : null;
};

const signedIn = (closedToo: boolean) => async (req: Request, _res: Response, next: NextFunction) => {
  const token = bearer(req);
  if (!token) return next(new AppError(401, 'Authentication required'));
  const payload = readToken(token);
  if (!payload) return next(new AppError(401, 'Invalid or expired token'));
  try {
    const state = await signInState(payload.userId);
    if (state === 'deleted') return next(new AppError(401, 'Invalid or expired token'));
    if (state === 'closed' && !closedToo) return next(accountClosed());
  } catch (err) {
    return next(err);
  }
  req.user = payload;
  next();
};

export const authenticate = signedIn(false);

/**
 * Lets the owner of a closed account in too. Only for deleting the account, and
 * for handing in an Apple purchase that is already paid for.
 */
export const authenticateEvenClosed = signedIn(true);

export async function optionalAuth(req: Request, _res: Response, next: NextFunction) {
  const payload = readToken(bearer(req));
  try {
    if (payload && (await signInState(payload.userId)) === 'open') req.user = payload;
    next();
  } catch (err) {
    next(err);
  }
}

export function requireRole(...roles: string[]) {
  return (req: Request, _res: Response, next: NextFunction) => {
    // An ADMIN is a creator too, so creator tools stay open to owners. Those
    // routes still check who owns the room or tier being changed.
    const allowed = !!req.user && (roles.includes(req.user.role) || (req.user.role === 'ADMIN' && roles.includes('CREATOR')));
    if (!allowed) {
      return next(new AppError(403, 'Insufficient permissions'));
    }
    next();
  };
}
