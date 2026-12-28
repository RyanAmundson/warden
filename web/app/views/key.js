import { useState } from "react";
import { snapshot } from "../../../src/io/bridges/snapshot.ts";
import { wallTime } from "../../../src/runner/sources/clock.ts";
import { h } from "../h.js";
import { outcome } from "../../run-outcome.js";
import { displayTime, trigger } from "../../dashboard-format.js";
import { BLADE, BLADE_LENGTH, BOWS } from "./art.js";

export const TEETH = 16;

const CAPS = ["#C2378B", "#2F6FD6", "#F0B323", "#6A3FB5", "#1A8F86"];

const PITCH = 11;
const BLADE_X = 46;
const BLADE_BOTTOM = 32;

const UNKNOWN_CAP = "#A9AFAE";

export const capColor = (project, names) => {
  const index = [...names].sort().indexOf(project);
  return index < 0 ? UNKNOWN_CAP : CAPS[index % CAPS.length];
};

export const toothDepth = (run) => {
  if (run.outcome === "tampered" || run.alert !== undefined) return 4;
  if (run.outcome === "empty") return 1;
  if (run.outcome !== "ran") return 3;
  if (run.result === "fail") return 2;
  return run.result === "pass" ? 1 : 0;
};

const toothLabel = (run) => `${outcome(run).text} · ${trigger(run)} · ${displayTime(run.at)}`;

const Tooth = ({ run, slot, fresh }) => {
  const depth = toothDepth(run);
  const lift = depth === 0 ? 2 : depth * 5;
  const points = `0,${BLADE_BOTTOM + 0.5} ${PITCH / 2},${BLADE_BOTTOM - lift} ${PITCH},${BLADE_BOTTOM + 0.5}`;
  return h("g", { className: `tooth depth-${depth}${fresh ? " fresh" : ""}`, style: { transform: `translateX(${BLADE_X + 4 + slot * PITCH}px)` } },
    h("title", null, toothLabel(run)),
    h("polygon", { points }));
};

const bladeEnd = (count) => BLADE_X + 8 + Math.max(count, 3) * PITCH;

const Blade = ({ count }) => {
  const tip = bladeEnd(count) + 10;
  return h("svg", { className: "blade", x: BLADE_X, y: 0, width: tip + 2 - BLADE_X, height: 42 },
    h("image", { href: BLADE, x: tip - BLADE_LENGTH - BLADE_X, y: 0, width: BLADE_LENGTH, height: 42 }));
};

const Bow = ({ color }) => h("image", { className: "bow", href: BOWS[color] ?? BOWS[UNKNOWN_CAP], x: 0, y: 0, width: 50, height: 42 });

export const useMountedAt = () => useState(() => snapshot(wallTime()))[0];

const arrivedSince = (run, mountedAt) => Date.parse(run.at) > mountedAt;

export const Key = ({ color, runs, label }) => {
  const mountedAt = useMountedAt();
  const teeth = runs.slice(0, TEETH);
  const width = bladeEnd(teeth.length) + 12;
  return h("svg", { className: "key", viewBox: `0 0 ${width} 42`, width, height: 42, role: "img", "aria-label": label },
    h(Blade, { count: teeth.length }),
    teeth.map((run, slot) => h(Tooth, { key: run.run ?? `${run.at}-${slot}`, run, slot, fresh: arrivedSince(run, mountedAt) })),
    h(Bow, { color }));
};
