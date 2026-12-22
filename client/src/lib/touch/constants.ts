/** Every number the touch pieces share. Components may not define their own. */
export const EDGE_GUARD = 24; // px: touches starting here belong to swipe-back
export const SLOP = 6; // px: must beat the home pager, which claims at 8
export const SLOP_MOUSE = 3;
export const AXIS_RATIO = 1.2;
export const LIFT_CONE = 35; // degrees from straight up
export const TAP_MS = 250;
export const VEL_WINDOW = 80; // ms
export const VEL_STALE = 50; // ms without movement = standing still
export const V_MAX = 3; // px/ms
export const FLICK_V = 0.5; // px/ms
export const TURN_GAIN = 0.6; // degrees/px
export const TURN_TAU = 450; // ms
export const TURN_STOP = 0.003; // degrees/ms
export const PITCH_MAX = 35;
export const PITCH_REST = 8;
export const FLAT_TILT_MAX = 18;
export const SNAP_SPRING = { stiffness: 420, damping: 36, mass: 1 };
export const RUBBER = 0.35;
export const HIT_MIN = 44;
export const DT_MAX = 32; // ms
export const DOCK_MARGIN = 12;
export const DOCK_PROJECT = 180; // ms of travel used to pick a corner

export const LINE_FROM_BOTTOM = 72; // px above the picture's bottom edge
export const ARM_ABOVE = 24; // px the finger must clear the line by
export const ARM_MS = 120;
export const RELEASE_DOWN_V = 0.3; // px/ms downward = changed their mind
export const THROW_MAX_TOTAL = 1000;
export const THROW_MAX_QTY = 10;
export const SEND_TIMEOUT = 15000;

export const GRAVITY = 0.0022; // px/ms^2
export const RESTITUTION = 0.3;
export const FLOOR_TAU = 320; // ms: rolling slows down
export const LANDED_MAX = 8;
export const DISMISS_PX = 120;
export const SHEET_FRACTION = 0.3;
export const SHEET_MIN_FLICK = 40;
export const PULL_PX = 72;
export const CANVAS_IDLE = 10000; // ms
