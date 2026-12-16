import { h } from "../h.js";
import { useResource } from "../bridges/use-resource.js";
import { useSignal } from "../bridges/use-signal.js";
import { arrivals } from "../store/live.js";
import { Link } from "./common.js";
import { Key, TEETH, capColor, useMountedAt } from "./key.js";
import { LINK, ROD } from "./art.js";
import { notPassing } from "../../run-outcome.js";
import { plural } from "../../dashboard-format.js";

export { capColor } from "./key.js";

const DIRECTORY = "/api/projects?view=cards";

export const useDirectory = () => useResource(DIRECTORY);

export const needsYou = (p) => p.openAlerts > 0 || (p.unwired?.length ?? 0) > 0;

const rank = (p) => (needsYou(p) ? 0 : p.lastRun && notPassing(p.lastRun) ? 1 : 2);

export const ringOrder = (projects) => [...projects].sort((a, b) => rank(a) - rank(b) || a.project.localeCompare(b.project));

export const projectNames = (projects) => projects.map((p) => p.project);

const KeyTag = ({ entry, arrivedAt, mountedAt }) => {
  if (!needsYou(entry)) return null;
  const count = entry.openAlerts || entry.unwired.length;
  const swing = arrivedAt !== undefined && arrivedAt > mountedAt;
  return h("span", { key: swing ? arrivedAt : "tag", className: `key-tag${swing ? " swing" : ""}`, title: plural(count, "open alert") },
    h("span", { className: "key-tag-card" }, count));
};

const RingKey = ({ entry, color, compact }) => {
  const runs = useResource(`/api/runs?project=${encodeURIComponent(entry.project)}&limit=${TEETH}&view=list`);
  const arrivedAt = useSignal(arrivals).get(entry.project);
  const mountedAt = useMountedAt();
  const label = `${entry.project}: ${needsYou(entry) ? plural(entry.openAlerts, "open alert") : "no open alerts"}`;
  return h(Link, { page: "project", params: { project: entry.project }, className: `ring-key${compact ? " compact" : ""}`, "aria-label": label },
    h(Key, { color, runs: runs.data?.runs ?? [], label }),
    h("span", { className: "ring-name" }, entry.project),
    h(KeyTag, { entry, arrivedAt, mountedAt }));
};

export const Ring = ({ compact }) => {
  const directory = useDirectory();
  const projects = directory.data?.projects ?? [];
  if (projects.length === 0) return null;
  const names = projectNames(projects);
  return h("nav", { className: `ring${compact ? " ring-compact" : ""}`, "aria-label": "Project keys", style: { "--rod": `url(${ROD})`, "--link": `url(${LINK})` } },
    h("ul", null, ringOrder(projects).map((entry) => h("li", { key: entry.project },
      h(RingKey, { entry, color: capColor(entry.project, names), compact })))));
};
