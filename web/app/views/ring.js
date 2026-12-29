import { h } from "../h.js";
import { useResource } from "../bridges/use-resource.js";
import { useSignal } from "../bridges/use-signal.js";
import { currentTime } from "../store/live.js";
import { needsYou, ringOrder } from "../store/ring-order.js";
import { currentRoute } from "../store/route.js";
import { held, hold, release } from "../store/held.js";
import { scene, splash } from "../store/splash.js";
import { brush, sway } from "../store/sway.js";
import { Link } from "./common.js";
import { Key, TEETH, capColor } from "./key.js";
import { LoopBehind, LoopThrough, Peg, hangingPoints, loopShape, pitchOf } from "./loop.js";
import { outcome, outcomeWord } from "../../run-outcome.js";
import { plural, short, shortDay } from "../../dashboard-format.js";

export { capColor } from "./key.js";
export { needsYou, ringOrder } from "../store/ring-order.js";

const DIRECTORY = "/api/projects?view=cards";

export const useDirectory = () => useResource(DIRECTORY);

export const projectNames = (projects) => projects.map((p) => p.project);

const KeyTag = ({ entry }) => {
  if (!needsYou(entry)) return null;
  const count = entry.openAlerts || entry.unwired.length;
  return h("span", { className: "key-tag", title: plural(count, "open alert") }, count);
};

const DAY = 86_400_000;

const when = (at, now) => (now - Date.parse(at) < DAY ? short(at) : shortDay(at).replace(" ", "\u00A0"));

const plateStatus = (run, now) => {
  if (!run) return { cls: "idle", text: "No runs yet" };
  const { cls } = outcome(run);
  return { cls, text: `${outcomeWord(run)} ${when(run.at, now)}` };
};

const KeyPlate = ({ entry }) => {
  const now = useSignal(currentTime);
  const { cls, text } = plateStatus(entry.lastRun, now);
  return h("span", { className: "key-plate" },
    h("strong", null, entry.project),
    h("small", { className: `plate-${cls}` }, text));
};

const labelOf = (entry) => `${entry.project}: ${needsYou(entry) ? plural(entry.openAlerts || entry.unwired.length, "open alert") : "no open alerts"}`;

const RingKey = ({ entry, color }) => {
  const here = useSignal(currentRoute).project === entry.project;
  const runs = useResource(`/api/runs?project=${encodeURIComponent(entry.project)}&limit=${TEETH}&view=list`);
  const label = labelOf(entry);
  return h(Link, { page: "project", params: { project: entry.project }, className: "ring-key", "aria-label": label, ...(here ? { "aria-current": "true" } : {}) },
    h("span", { className: "ring-swing" },
      h(Key, { color, runs: runs.data?.runs, label }),
      h(KeyPlate, { entry }),
      h(KeyTag, { entry })));
};

const place = ({ left, top, lean }, order) => ({ zIndex: `calc(var(--front) - ${order})`, left: `${left}%`, "--top": `${top}px`, "--lean": `${lean}deg` });

const HOLE = 12;
const BOW = 104;

const brushed = (project) => (event) => {
  const { top } = event.currentTarget.getBoundingClientRect();
  brush(project, event.movementX, Math.max(0.2, Math.min(1.4, (event.clientY - top - HOLE) / BOW)));
};

const radians = (angle) => `${angle.toFixed(4)}rad`;

const holding = (project) => ({ onPointerEnter: () => hold(project), onPointerLeave: () => release(project), onFocus: () => hold(project), onBlur: () => release(project) });

const Hanger = ({ project, order, count, children }) => {
  const front = useSignal(held) === project;
  const { loop, keys } = useSignal(sway);
  const { docked } = useSignal(scene);
  const angle = keys.find((key) => key.name === project)?.angle ?? 0;
  const point = hangingPoints(count, loopShape(count, docked))[order];
  return h("li", { className: front ? "held" : undefined, ...holding(project), style: { ...place(point, order), "--swing": radians(angle - loop.angle) }, onPointerMove: brushed(project) }, children);
};

const HangingLoop = ({ names, children }) => {
  const count = names.length;
  const front = names.indexOf(useSignal(held));
  const { loop } = useSignal(sway);
  const { drop, docked } = useSignal(scene);
  const shape = loopShape(count, docked);
  const turn = { "--sway": radians(loop.angle), "--drop": `${drop}px`, "--pivot": `${docked < 1 ? shape.cy - shape.ry : shape.cy}px` };
  return h("div", { className: "loop-place", style: { "--loop": `${shape.width}px`, "--wall": `${shape.wall}px`, "--pitch": `${pitchOf(count)}cqw` } },
    docked < 1 ? h(Peg, { shape }) : null,
    h("div", { className: "loop", style: turn },
      h(LoopBehind, { shape }),
      children,
      h(LoopThrough, { shape, count, front })));
};

export const Ring = ({ compact }) => {
  const directory = useDirectory();
  const opening = useSignal(splash);
  const projects = directory.data?.projects ?? [];
  if (projects.length === 0 && !opening) return null;
  const names = projectNames(projects);
  const hung = ringOrder(projects);
  return h("nav", { className: `ring${compact ? " ring-compact" : ""}`, "aria-label": "Project keys" },
    h(HangingLoop, { names: projectNames(hung) },
      h("ul", null, hung.map((entry, order) => h(Hanger, { key: entry.project, project: entry.project, order, count: projects.length },
        h(RingKey, { entry, color: capColor(entry.project, names) }))))));
};
