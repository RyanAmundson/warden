import { h } from "../h.js";
import { useResource } from "../bridges/use-resource.js";
import { useSignal } from "../bridges/use-signal.js";
import { currentTime } from "../store/live.js";
import { needsYou, ringOrder } from "../store/ring-order.js";
import { brush, sway } from "../store/sway.js";
import { Link } from "./common.js";
import { Key, TEETH, capColor } from "./key.js";
import { LoopBehind, LoopThrough, hangingPoints } from "./loop.js";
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

const when = (at, now) => (now - Date.parse(at) < DAY ? short(at) : shortDay(at));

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
  const runs = useResource(`/api/runs?project=${encodeURIComponent(entry.project)}&limit=${TEETH}&view=list`);
  const label = labelOf(entry);
  return h(Link, { page: "project", params: { project: entry.project }, className: "ring-key", "aria-label": label },
    h(Key, { color, runs: runs.data?.runs, label }),
    h(KeyPlate, { entry }),
    h(KeyTag, { entry }));
};

const place = ({ left, top, lean }, order) => ({ zIndex: `calc(var(--front) - ${order})`, left: `${left}%`, "--top": `${top}px`, "--lean": `${lean}deg` });

const HOLE = 12;
const BOW = 104;

const brushed = (project) => (event) => {
  const { top } = event.currentTarget.getBoundingClientRect();
  brush(project, event.movementX, Math.max(0.2, Math.min(1.4, (event.clientY - top - HOLE) / BOW)));
};

const radians = (angle) => `${angle.toFixed(4)}rad`;

const Hanger = ({ project, at, children }) => {
  const { loop, keys } = useSignal(sway);
  const angle = keys.find((key) => key.name === project)?.angle ?? 0;
  return h("li", { style: { ...at, "--swing": radians(angle - loop.angle) }, onPointerMove: brushed(project) }, children);
};

const Loop = ({ width, children }) => {
  const { loop } = useSignal(sway);
  return h("div", { className: "loop", style: { "--loop": `${width}px`, "--sway": radians(loop.angle) } }, children);
};

export const Ring = ({ compact }) => {
  const directory = useDirectory();
  const projects = directory.data?.projects ?? [];
  if (projects.length === 0) return null;
  const names = projectNames(projects);
  const { width, points } = hangingPoints(projects.length);
  return h("nav", { className: `ring${compact ? " ring-compact" : ""}`, "aria-label": "Project keys" },
    h(Loop, { width },
      h(LoopBehind),
      h("ul", null, ringOrder(projects).map((entry, i) => h(Hanger, { key: entry.project, project: entry.project, at: place(points[i], i) },
        h(RingKey, { entry, color: capColor(entry.project, names) })))),
      h(LoopThrough, { points })));
};
