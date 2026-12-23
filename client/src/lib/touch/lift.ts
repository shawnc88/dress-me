import { LIFT_CONE } from './constants';

/** Every direction turns the gift; this far up, and nearly straight, it comes off the table instead. */
export const LIFT_PX = 48;
export const lifts = (dx: number, dy: number) => -dy > LIFT_PX && (Math.atan2(Math.abs(dx), -dy) * 180) / Math.PI <= LIFT_CONE;
