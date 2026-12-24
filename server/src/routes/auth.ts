import { Router, Request, Response, NextFunction } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import { z } from 'zod';
import { prisma } from '../utils/prisma';
import { env } from '../config/env';
import { AppError } from '../middleware/error';
import { scheduleWelcome } from '../services/welcome';
import { alertOwners } from '../services/ownerAlerts';
import { authenticate, signInState } from '../middleware/auth';
import { sendPasswordResetEmail } from '../services/email';
import { logger } from '../utils/logger';
import { birthDateForSignUp } from '../services/birthDate';
import { accountClosed } from '../services/closedAccounts';
import { readBirthDate } from './age';

export const authRouter = Router();

const registerSchema = z.object({
  email: z.string().email(),
  username: z.string().min(3).max(30).regex(/^[a-zA-Z0-9_]+$/),
  password: z.string().min(8),
  displayName: z.string().min(1).max(50),
  // First-touch attribution captured client-side (utm/referrer/invite) —
  // whitelisted keys only, values truncated, never trusted for anything
  // beyond "which creator or platform converts".
  attribution: z
    .object({
      source: z.string().max(200).optional(),
      medium: z.string().max(200).optional(),
      campaign: z.string().max(200).optional(),
      referrer: z.string().max(500).optional(),
      invite: z.string().max(60).optional(),
      landing: z.string().max(300).optional(),
      ts: z.string().max(40).optional(),
    })
    .optional(),
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string(),
});

authRouter.post('/register', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const data = registerSchema.parse(req.body);

    // Before anything is looked up or saved. An app from before the question sends no
    // date: that account is asked later. A date that is refused is never repeated or kept.
    let birth: ReturnType<typeof birthDateForSignUp> | null = null;
    if (req.body.birthDate !== undefined) {
      const { timeZone, sure, ...date } = readBirthDate(req.body.birthDate);
      birth = birthDateForSignUp(date, timeZone, sure);
    }

    const existing = await prisma.user.findFirst({
      where: { OR: [{ email: data.email.toLowerCase() }, { username: data.username }] },
    });
    // Usernames with test-purchase rights are set up by hand, never signed up
    // for: the account may have been deleted and its name freed.
    const reserved = env.APPLE_SANDBOX_USERNAMES.some((name) => name.toLowerCase() === data.username.toLowerCase());
    if (existing || reserved) {
      throw new AppError(409, 'Email or username already taken');
    }

    const passwordHash = await bcrypt.hash(data.password, 12);
    // Both or neither: an account never exists without the birthday given for it.
    const user = await prisma.$transaction(async (tx) => {
      const made = await tx.user.create({
        data: {
          email: data.email.toLowerCase(),
          username: data.username,
          passwordHash,
          displayName: data.displayName,
          signupAttribution: data.attribution ?? undefined,
        },
        select: { id: true, email: true, username: true, displayName: true, avatarUrl: true, bio: true, role: true, threadBalance: true },
      });
      if (birth) await tx.ageCheck.create({ data: { userId: made.id, ...birth } });
      return made;
    }).catch((err) => {
      // Prisma can quote the values it was given, so only the code gets out.
      if (err?.code === 'P2002') throw new AppError(409, 'Email or username already taken');
      logger.error(`Sign-up not saved: ${err?.code || err?.name}`);
      throw new AppError(503, "Your account wasn't made. Try again in a moment.");
    });

    const token = jwt.sign({ userId: user.id, role: user.role }, env.JWT_SECRET, {
      algorithm: 'HS256',
      expiresIn: env.JWT_EXPIRES_IN as any,
    });

    scheduleWelcome(user.id);

    const cameFrom = data.attribution?.invite
      ? `invited by ${data.attribution.invite}`
      : data.attribution?.source || data.attribution?.referrer;
    void alertOwners({
      type: 'owner_signup',
      title: `New sign-up: ${user.displayName}`,
      body: `@${user.username} just created an account.`,
      path: `/profile/${user.username}`,
      action: 'See their profile',
      details: cameFrom ? [`Came from: ${cameFrom}`] : [],
      aboutUserId: user.id,
    });

    res.status(201).json({ user, token });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/login', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const data = loginSchema.parse(req.body);

    const user = await prisma.user.findUnique({ where: { email: data.email.toLowerCase() } });
    if (!user || !(await bcrypt.compare(data.password, user.passwordHash))) {
      throw new AppError(401, 'Invalid email or password');
    }

    // The pass opens nothing while the account is closed, except deleting it.
    if ((await signInState(user.id)) === 'closed') {
      const pass = jwt.sign({ userId: user.id, role: user.role }, env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '30m' });
      throw accountClosed({ pass });
    }

    const token = jwt.sign({ userId: user.id, role: user.role }, env.JWT_SECRET, {
      algorithm: 'HS256',
      expiresIn: env.JWT_EXPIRES_IN as any,
    });

    res.json({
      user: {
        id: user.id,
        email: user.email,
        username: user.username,
        displayName: user.displayName,
        avatarUrl: user.avatarUrl,
        bio: user.bio,
        role: user.role,
        threadBalance: user.threadBalance,
      },
      token,
    });
  } catch (err) {
    next(err);
  }
});

// ─── POST /api/auth/forgot-password — request a reset link ──
// Always returns success to prevent email enumeration. Rate-limited by authLimiter.
authRouter.post('/forgot-password', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { email } = z.object({ email: z.string().email() }).parse(req.body);

    const user = await prisma.user.findUnique({ where: { email: email.toLowerCase() } });
    const genericResponse = { message: 'If that email is registered, a reset link has been sent.' };

    if (!user) return res.json(genericResponse);

    // Invalidate any existing unused tokens for this user
    await prisma.passwordResetToken.updateMany({
      where: { userId: user.id, usedAt: null, expiresAt: { gt: new Date() } },
      data: { usedAt: new Date() },
    });

    const rawToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
    const expiresAt = new Date(Date.now() + 60 * 60 * 1000); // 1 hour

    await prisma.passwordResetToken.create({
      data: { userId: user.id, tokenHash, expiresAt },
    });

    const resetLink = `${env.CLIENT_URL}/auth/reset-password?token=${rawToken}`;

    try {
      await sendPasswordResetEmail(user.email, resetLink, user.displayName);
    } catch (err) {
      // Email failure is logged inside the service. Still return success so we
      // don't leak whether an account exists. The token stays valid — user can
      // retry and get a fresh one, or ops can resolve provider outage.
      logger.error('[auth] sendPasswordResetEmail threw, continuing with generic response');
    }

    res.json(genericResponse);
  } catch (err) {
    next(err);
  }
});

// ─── POST /api/auth/reset-password — consume reset token + set new password ──
authRouter.post('/reset-password', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { token, password } = z.object({
      token: z.string().min(32),
      password: z.string().min(8),
    }).parse(req.body);

    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    const record = await prisma.passwordResetToken.findUnique({ where: { tokenHash } });

    if (!record || record.usedAt || record.expiresAt < new Date()) {
      throw new AppError(400, 'This reset link is invalid or has expired. Please request a new one.');
    }

    const passwordHash = await bcrypt.hash(password, 12);

    await prisma.$transaction([
      prisma.user.update({
        where: { id: record.userId },
        data: { passwordHash },
      }),
      prisma.passwordResetToken.update({
        where: { id: record.id },
        data: { usedAt: new Date() },
      }),
    ]);

    logger.info(`[auth] Password reset successful for user ${record.userId}`);
    res.json({ message: 'Password updated. You can now log in with your new password.' });
  } catch (err) {
    next(err);
  }
});

authRouter.get('/me', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const user = await prisma.user.findUnique({
      where: { id: req.user!.userId },
      select: {
        id: true,
        email: true,
        username: true,
        displayName: true,
        avatarUrl: true,
        bio: true,
        role: true,
        threadBalance: true,
        createdAt: true,
      },
    });
    if (!user) throw new AppError(404, 'User not found');
    res.json({ user });
  } catch (err) {
    next(err);
  }
});
