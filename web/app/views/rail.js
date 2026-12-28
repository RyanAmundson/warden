import { h } from "../h.js";
import { useSignal } from "../bridges/use-signal.js";
import { health, lastBeat, lost, currentTime } from "../store/live.js";
import { currentRoute } from "../store/route.js";
import { Link } from "./common.js";
import { capColor, projectNames, useDirectory } from "./ring.js";
import { CheckoutNav } from "./checkouts.js";

const MAIN = [["overview", "Ring"], ["projects", "Projects"], ["tamper", "Tamper"], ["determinism", "Determinism"]];

const QUIET = [["configuration", "Settings"], ["pack-catalog", "Pack catalog"], ["rule-catalog", "Rule catalog"], ["about", "About"]];

const PROJECT_PAGES = new Set(["project", "runs", "run", "failures", "violations", "rule-strength", "packs"]);

const current = (on) => (on ? { "aria-current": "page" } : {});

const NavList = ({ items, page, label }) => h("ul", { className: "rail-nav", "aria-label": label },
  items.map(([id, text]) => h("li", { key: id }, h(Link, { page: id, ...current(page === id) }, text))));

const ProjectItem = ({ entry, color, selected, root }) => h("li", null,
  h(Link, { page: "project", params: { project: entry.project }, ...current(selected && !root) },
    h("i", { className: "cap", style: { background: color }, "aria-hidden": true }),
    h("span", { className: "rail-project" }, entry.project),
    entry.openAlerts > 0 ? h("small", { className: "rail-count" }, entry.openAlerts) : null),
  selected ? h(CheckoutNav, { project: entry.project, selected: root }) : null);

const Projects = ({ at }) => {
  const directory = useDirectory();
  const projects = directory.data?.projects ?? [];
  const names = projectNames(projects);
  return h("div", { className: "rail-group" },
    h("h2", { className: "rail-label" }, "Projects"),
    h("ul", { className: "rail-nav", "aria-label": "Projects" }, projects.map((entry) => h(ProjectItem, {
      key: entry.project, entry, color: capColor(entry.project, names), selected: PROJECT_PAGES.has(at.page) && at.project === entry.project, root: at.params.get("root") ?? undefined,
    }))));
};

const ago = (seconds) => (seconds < 60 ? `${seconds} s ago` : seconds < 3600 ? `${Math.floor(seconds / 60)} min ago` : `${Math.floor(seconds / 3600)} h ago`);

const Heartbeat = () => {
  const state = useSignal(health);
  const isLost = useSignal(lost);
  const seconds = Math.max(0, Math.round((useSignal(currentTime) - useSignal(lastBeat)) / 1000));
  return h("div", { className: `beat${isLost ? " beat-lost" : ""}`, role: "status" },
    h("i", { "aria-hidden": true }),
    h("div", null, h("strong", null, isLost ? "Daemon not answering" : "Daemon live"),
      h("span", null, `Heartbeat ${ago(seconds)} · Warden ${state.data?.version ?? "–"}`)));
};

export const Rail = () => {
  const at = useSignal(currentRoute);
  return h("nav", { className: "rail", "aria-label": "Warden" },
    h(Link, { page: "overview", className: "brand" }, h("span", { className: "brand-mark", "aria-hidden": true }), "Warden"),
    h(NavList, { items: MAIN, page: at.page, label: "Dashboard" }),
    h(Projects, { at }),
    h("div", { className: "rail-foot" }, h(NavList, { items: QUIET, page: at.page, label: "Settings and reference" }), h(Heartbeat)));
};
