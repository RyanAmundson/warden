import { h } from "../h.js";
import { PEG } from "./art.js";

const LOOP = { cx: 50, rx: 49 };
const BAND = { cy: -44, ry: 100, lean: -4, pitch: 112 };
const WALL = { cy: 218, ry: 164, lean: -26, pitch: 72 };
const HOLE = 12;
const GRIP = 16;
const COVER = 60;
const WIRE = 8.5;
const PEG_SIZE = 64;
const PEG_RADIUS = 14;

const mix = (from, to, share) => from + (to - from) * share;

const spreadOf = (count) => Math.min(0.75, 0.55 + 0.05 * Math.max(0, count - 4));

const stepOf = (count) => (2 * spreadOf(count)) / (Math.max(count, 3) - 1);

const widthFor = (pitch, count) => Math.round((pitch * 100) / (LOOP.rx * stepOf(count)));

export const pitchOf = (count) => LOOP.rx * stepOf(count);

export const loopShape = (count, docked = 1) => ({
  cy: mix(WALL.cy, BAND.cy, docked),
  ry: mix(WALL.ry, BAND.ry, docked),
  lean: mix(WALL.lean, BAND.lean, docked),
  wall: widthFor(WALL.pitch, count),
  width: widthFor(BAND.pitch, count),
});

export const hangingPoints = (count, shape) => {
  const step = stepOf(count);
  return Array.from({ length: count }, (_, i) => {
    const t = (i - (count - 1) / 2) * step;
    return { left: LOOP.cx + LOOP.rx * t, top: shape.cy + shape.ry * Math.sqrt(1 - t * t) - HOLE, lean: shape.lean * t };
  });
};

const Wire = ({ shape, shade, width, lift = 0 }) => h("ellipse", { cx: LOOP.cx, cy: shape.cy - lift, rx: LOOP.rx, ry: shape.ry, className: shade, strokeWidth: width, vectorEffect: "non-scaling-stroke" });

const Loop = ({ shape, className, style }) => {
  const height = shape.cy + shape.ry + WIRE;
  return h("svg", { className, style: { ...style, height }, viewBox: `0 0 100 ${height}`, preserveAspectRatio: "none", "aria-hidden": true },
    h(Wire, { shape, shade: "wire-edge", width: WIRE }),
    h(Wire, { shape, shade: "wire-body", width: 6.5 }),
    h(Wire, { shape, shade: "wire-shine", width: 1.8, lift: 1.4 }));
};

export const LoopBehind = ({ shape }) => h(Loop, { shape, className: "loop-wire" });

const clearOf = (gap) => `clamp(0px, ${gap}% - ${COVER}px, ${GRIP}px)`;

const gripOf = (order, count, front) => {
  if (order === front || (order === 0 && front < 0)) return `${GRIP}px`;
  return clearOf(pitchOf(count) * (order === 0 ? front : 1));
};

export const LoopThrough = ({ shape, count, front }) => {
  const windows = hangingPoints(count, shape).map(({ left }, order) => {
    const from = `calc(${left}% - ${gripOf(order, count, front)})`;
    return `transparent ${from}, #000 ${from}, #000 ${left}%, transparent ${left}%`;
  }).join(", ");
  const maskImage = `linear-gradient(90deg, ${windows || "transparent, transparent"})`;
  return h(Loop, { shape, className: "loop-wire loop-through", style: { maskImage, WebkitMaskImage: maskImage } });
};

export const Peg = ({ shape }) => h("img", { className: "peg", src: PEG, alt: "", style: { top: shape.cy - shape.ry + WIRE / 2 + PEG_RADIUS - PEG_SIZE / 2 } });
