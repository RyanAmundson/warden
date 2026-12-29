import { useId, useState } from "react";
import { snapshot } from "../../../src/io/bridges/snapshot.ts";
import { wallTime } from "../../../src/runner/sources/clock.ts";
import { h } from "../h.js";
import { outcome } from "../../run-outcome.js";
import { displayTime, trigger } from "../../dashboard-format.js";
import { BLADE, BLADE_LENGTH, BOWS } from "./art.js";

export const TEETH = 16;

const CAPS = ["#C2378B", "#2F6FD6", "#F0B323", "#6A3FB5", "#1A8F86"];

const PITCH = 11;
const BOW = { width: 96, height: 104 };
const BLADE_BOX = { x: 30, y: 96, width: 36 };
const FIRST_CUT = 14;
const TIP = 16;
const FEWEST = 3;
const CUTS = [1.5, 4.5, 10, 16, 22];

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
  const edge = BLADE_BOX.width + 1;
  const floor = BLADE_BOX.width - CUTS[depth];
  return h("g", { className: `tooth depth-${depth}${fresh ? " fresh" : ""}`, style: { transform: `translateY(${FIRST_CUT + slot * PITCH}px)` } },
    h("polygon", { points: `${edge},0 ${floor},3 ${floor},8 ${edge},${PITCH}` }));
};

const Notch = ({ run, slot }) => h("rect", { x: 0, y: FIRST_CUT + slot * PITCH, width: BLADE_BOX.width, height: PITCH, fill: "transparent" },
  h("title", null, toothLabel(run)));

const slots = (runs) => (runs === undefined ? TEETH : Math.max(Math.min(runs.length, TEETH), FEWEST));

const bladeLength = (runs) => FIRST_CUT + slots(runs) * PITCH + TIP;

const Blade = ({ runs, mountedAt }) => {
  const cuts = useId();
  const teeth = (runs ?? []).slice(0, TEETH);
  const length = bladeLength(runs);
  const box = { width: BLADE_BOX.width, height: length };
  return h("svg", { className: "blade", x: BLADE_BOX.x, y: BLADE_BOX.y, ...box },
    h("mask", { id: cuts, maskUnits: "userSpaceOnUse", x: 0, y: 0, ...box },
      h("rect", { ...box, fill: "#FFFFFF" }),
      teeth.map((run, slot) => h(Tooth, { key: run.run ?? `${run.at}-${slot}`, run, slot, fresh: arrivedSince(run, mountedAt) }))),
    h("image", { href: BLADE, x: 0, y: length - BLADE_LENGTH, width: BLADE_BOX.width, height: BLADE_LENGTH, mask: `url(#${cuts})` }),
    teeth.map((run, slot) => h(Notch, { key: run.run ?? `${run.at}-${slot}`, run, slot })));
};

const useMountedAt = () => useState(() => snapshot(wallTime()))[0];

const arrivedSince = (run, mountedAt) => Date.parse(run.at) > mountedAt;

const pose = (lying, length) => lying
  ? { viewBox: `0 0 ${length} ${BOW.width}`, width: length, height: BOW.width, turn: `translate(0 ${BOW.width}) rotate(-90)` }
  : { viewBox: `0 0 ${BOW.width} ${length}`, width: BOW.width, height: length, turn: undefined };

export const Key = ({ color, runs, label, lying = false }) => {
  const mountedAt = useMountedAt();
  const { turn, ...size } = pose(lying, BLADE_BOX.y + bladeLength(runs));
  return h("svg", { className: "key", ...size, role: "img", "aria-label": label },
    h("g", { transform: turn },
      h(Blade, { runs, mountedAt }),
      h("image", { href: BOWS[color] ?? BOWS[UNKNOWN_CAP], x: 0, y: 0, ...BOW })));
};
