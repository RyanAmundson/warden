const HIGH = 760;
const FALL = 0.42;
const HOLD = 0.6;
const DOCK = 1;
const BOUNCE = { height: 11, fade: 7, period: 0.17 };

export const LANDS = FALL;
export const DOCKS = FALL + HOLD;
export const ENDS = DOCKS + DOCK;
export const SETTLES = ENDS - 0.35;

const clamp = (value) => Math.max(0, Math.min(1, value));

const ease = (t) => (t < 0.5 ? 4 * t ** 3 : 1 - (2 - 2 * t) ** 3 / 2);

const dropAt = (seconds) => {
  if (seconds < FALL) return -HIGH * (1 - (seconds / FALL) ** 2);
  const since = seconds - FALL;
  return -BOUNCE.height * Math.exp(-BOUNCE.fade * since) * Math.abs(Math.sin((Math.PI * since) / BOUNCE.period));
};

export const sceneAt = (seconds) => ({ drop: dropAt(seconds), docked: ease(clamp((seconds - DOCKS) / DOCK)) });

export const DOCKED = { drop: 0, docked: 1 };
