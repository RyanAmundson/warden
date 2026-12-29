const STEP = 1 / 120;
const LONGEST_FRAME = 1 / 20;
const KEY = { pull: 46, drag: 1.7, widest: 0.42, fastest: 7 };
const LOOP = { pull: 17, drag: 1.5, widest: 0.02 };
const REACTION = 0.0016;
const CARRY = 5;
const TOUCHING = 0.17;
const BOUNCE = 0.55;
const STILL = { angle: 0.0006, speed: 0.004 };

const clamp = (value, limit) => Math.max(-limit, Math.min(limit, value));

const REST = { angle: 0, speed: 0 };

export const atRest = (names) => ({ loop: REST, keys: names.map((name) => ({ name, ...REST })) });

export const hangKeys = (state, names) => {
  const held = new Map(state.keys.map((key) => [key.name, key]));
  return { ...state, keys: names.map((name) => held.get(name) ?? { name, ...REST }) };
};

export const push = (state, name, speed) => ({
  loop: { ...state.loop, speed: state.loop.speed + speed * REACTION * 4 },
  keys: state.keys.map((key) => (key.name === name ? { ...key, speed: clamp(key.speed + speed, KEY.fastest) } : key)),
});

const swingLoop = ({ angle, speed }, keys) => {
  const load = keys.reduce((sum, key) => sum + key.angle, 0);
  const pace = -LOOP.pull * angle - LOOP.drag * speed + load * REACTION * KEY.pull;
  const next = speed + pace * STEP;
  return { pace, body: { angle: clamp(angle + next * STEP, LOOP.widest), speed: next } };
};

const swingKey = (key, index, pace) => {
  const pull = KEY.pull * (1 + 0.07 * Math.sin(index * 2.4));
  const speed = key.speed + (-pull * Math.sin(key.angle) - KEY.drag * key.speed - pace * CARRY) * STEP;
  return { ...key, speed, angle: clamp(key.angle + speed * STEP, KEY.widest) };
};

const knock = (keys) => {
  for (let i = 0; i + 1 < keys.length; i++) {
    const [left, right] = [keys[i], keys[i + 1]];
    const overlap = right.angle - left.angle - TOUCHING;
    if (overlap <= 0) continue;
    const closing = right.speed - left.speed;
    const swap = closing > 0 ? (closing * (1 + BOUNCE)) / 2 : 0;
    keys[i] = { ...left, angle: left.angle + overlap / 2, speed: left.speed + swap };
    keys[i + 1] = { ...right, angle: right.angle - overlap / 2, speed: right.speed - swap };
  }
  return keys;
};

const step = (state) => {
  const { pace, body } = swingLoop(state.loop, state.keys);
  return { loop: body, keys: knock(state.keys.map((key, index) => swingKey(key, index, pace))) };
};

export const advance = (state, seconds) => {
  const steps = Math.max(1, Math.round(Math.min(seconds, LONGEST_FRAME) / STEP));
  return Array.from({ length: steps }).reduce(step, state);
};

const quiet = ({ angle, speed }) => Math.abs(angle) < STILL.angle && Math.abs(speed) < STILL.speed;

export const isStill = (state) => quiet(state.loop) && state.keys.every(quiet);
