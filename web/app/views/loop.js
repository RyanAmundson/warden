import { h } from "../h.js";

const PITCH = 112;
const LOOP = { cx: 50, cy: -44, rx: 49, ry: 100, height: 64 };
const HOLE = 12;
const LEAN = -4;
const GRIP = 16;

const spreadOf = (count) => Math.min(0.75, 0.55 + 0.05 * Math.max(0, count - 4));

export const hangingPoints = (count) => {
  const spread = spreadOf(count);
  const step = (2 * spread) / (Math.max(count, 3) - 1);
  return {
    width: Math.round((PITCH * 100) / (LOOP.rx * step)),
    points: Array.from({ length: count }, (_, i) => {
      const t = (i - (count - 1) / 2) * step;
      return { left: LOOP.cx + LOOP.rx * t, top: LOOP.cy + LOOP.ry * Math.sqrt(1 - t * t) - HOLE, lean: LEAN * t };
    }),
  };
};

const Wire = ({ shade, width, lift = 0 }) => h("ellipse", { cx: LOOP.cx, cy: LOOP.cy - lift, rx: LOOP.rx, ry: LOOP.ry, className: shade, strokeWidth: width, vectorEffect: "non-scaling-stroke" });

const Loop = ({ className, style }) => h("svg", { className, style, viewBox: `0 0 100 ${LOOP.height}`, preserveAspectRatio: "none", "aria-hidden": true },
  h(Wire, { shade: "wire-edge", width: 8.5 }),
  h(Wire, { shade: "wire-body", width: 6.5 }),
  h(Wire, { shade: "wire-shine", width: 1.8, lift: 1.4 }));

export const LoopBehind = () => h(Loop, { className: "loop-wire" });

export const LoopThrough = ({ points }) => {
  const windows = points.map(({ left }) => `transparent calc(${left}% - ${GRIP}px), #000 calc(${left}% - ${GRIP}px), #000 ${left}%, transparent ${left}%`).join(", ");
  const maskImage = `linear-gradient(90deg, ${windows})`;
  return h(Loop, { className: "loop-wire loop-through", style: { maskImage, WebkitMaskImage: maskImage } });
};
