import { h } from "../h.js";
import { useResource } from "../bridges/use-resource.js";
import { Empty, Held, NextAction, PageHead, Section, Tag } from "./common.js";
import { DETAIL_TEXT, LOCK_KINDS, TRIGGERS, displayTime, pathTail, plural } from "../../dashboard-format.js";

const SUB = "The daemon compares each project's hooks, plugin, and records with its lock";

const REPO_WIDE = new Set(["hook-unwired", "unchecked-commit", "untrusted-trust"]);

const isRepositoryDetection = ({ detail, file }) => REPO_WIDE.has(detail) || (detail === "scan-error" && file === "git history");

const kindOf = (detail) => detail.split(" ")[0];

const repoTail = (repo) => pathTail(repo.replace(/\/\.git$/, ""));

const sameDetection = (d, e, repo) => {
  if (d.project !== e.project || d.file !== e.file || d.detail !== e.detail) return false;
  if (isRepositoryDetection(e)) return d.repo === repo;
  return d.root === e.root && (!repo || !d.repo || d.repo === repo);
};

export const detectionState = (open, e, reposByRoot) => {
  const repo = e.repo ?? reposByRoot.get(e.root);
  if (isRepositoryDetection(e) ? !repo : !e.root) return { cls: "idle", text: "Unknown" };
  return open.some((d) => sameDetection(d, e, repo)) ? { cls: "block", text: "Open" } : { cls: "pass", text: "Not open now" };
};

const reposOf = (projects) => new Map(projects.flatMap((p) => (p.repositories ?? []).flatMap((r) => r.roots.map((root) => [root, r.repo]))));

const Location = ({ root, repo }) => {
  const path = root ?? repo;
  if (!path) return h("div", { className: "muted" }, "Checkout unavailable");
  return h("div", { className: "muted mono loc", title: path }, root ? `…/${pathTail(root)}` : `Repo …/${repoTail(repo)}`);
};

const HistoryRow = ({ e, open, reposByRoot }) => h("tr", null,
  h("td", null, displayTime(e.at)),
  h("td", null, e.project, h(Location, e)),
  h("td", null, TRIGGERS[e.trigger] ?? "a check"),
  h("td", { className: "mono clip", title: e.file }, e.file ?? "–"),
  h("td", { className: "mono" }, e.detail ?? "–"),
  h("td", { className: "mono clip", title: e.next }, e.next ?? "–"),
  h("td", null, h(Tag, detectionState(open, e, reposByRoot))));

const HEAD = ["Time", "Project and checkout", "Found by", "File", "Kind", "Next action Warden gave", "Now"];

const History = ({ tamper, reposByRoot }) => h(Section, { id: "tp-hist", title: "Tamper records", aside: `${plural(tamper.recent.length, "record")}, newest first, from checks and the daemon` },
  tamper.recent.length === 0 ? h(Empty, null, "No tamper has been recorded.") : h("div", { className: "table-wrap" }, h("table", null,
    h("thead", null, h("tr", null, HEAD.map((label) => h("th", { key: label, scope: "col" }, label)))),
    h("tbody", null, tamper.recent.map((e, i) => h(HistoryRow, { key: `${e.at}-${e.file}-${i}`, e, open: tamper.open, reposByRoot }))))));

const LockArt = () => h("svg", { className: "lock-art", viewBox: "0 0 122 34", preserveAspectRatio: "xMinYMid meet", role: "img", "aria-label": "Illustration only: a key that no longer fits its lock" },
  h("rect", { x: 1, y: 4, width: 26, height: 24, rx: 7, className: "lock-bow" }),
  h("circle", { cx: 10, cy: 16, r: 3.5, className: "lock-hole" }),
  h("path", { className: "lock-expected", d: "M27 10 L112 10 L118 16.5 L112 23 L104 23 L100.5 12.75 L95.5 12.75 L88.5 24 L83.5 24 L76.5 16.5 L71.5 16.5 L64.5 14 L59.5 14 L52.5 21.5 L47.5 21.5 L40.5 21.5 L35.5 21.5 L32 24 L27 24 Z" }),
  h("path", { className: "lock-actual", d: "M27 10 L112 10 L118 16.5 L112 23 L104 23 L100.5 20.25 L95.5 20.25 L88.5 24 L83.5 24 L76.5 24 L71.5 24 L64.5 14 L59.5 14 L52.5 21.5 L47.5 21.5 L40.5 21.5 L35.5 21.5 L32 24 L27 24 Z" }),
  h("path", { className: "lock-mark", d: "M74 16.5 L74 24 M98 12.75 L98 20.25" }));

const Banner = ({ open }) => {
  const projects = [...new Set(open.map((d) => d.project))];
  const first = open[0];
  return h("section", { className: "alert-banner severe", role: "alert", "aria-labelledby": "tp-h" },
    h("div", { className: "banner-title" }, h(Tag, { cls: "tamper", text: "Tamper" }), h("h1", { id: "tp-h" }, `Tamper detected in ${projects.join(" and ")}`)),
    h("p", null, `${plural(open.length, "open detection")}. The first: ${first.detail} on ${first.file}. ${DETAIL_TEXT[kindOf(first.detail)] ?? ""}`),
    h(NextAction, { text: first.next }));
};

const Kinds = ({ kinds }) => h(Section, { id: "tp-kinds", title: "What was found" },
  h("dl", { className: "facts" }, kinds.flatMap((k) => [h("dt", { key: `t-${k}`, className: "mono" }, k), h("dd", { key: `d-${k}` }, DETAIL_TEXT[k] ?? "Reported by the daemon.")])));

const Found = ({ open }) => {
  const kinds = [...new Set(open.map((d) => kindOf(d.detail)))];
  const art = kinds.some((k) => LOCK_KINDS.has(k));
  return h("div", { className: art ? "tamper-split" : "stack" },
    art ? h(Section, { id: "tp-key", title: "The key no longer fits", aside: "illustration; the files that changed are listed below" }, h("div", { className: "pad" }, h(LockArt))) : null,
    h(Kinds, { kinds }));
};

const OpenRow = ({ d }) => h("tr", { className: "row-flag" },
  h("td", null, d.project, d.repo ? h("div", { className: "muted mono", title: d.repo }, `…/${repoTail(d.repo)}`) : null),
  h("td", { className: "mono" }, d.file),
  h("td", { className: "mono" }, d.detail),
  h("td", { className: "mono wrap" }, d.next));

const OpenNow = ({ open }) => h(Section, { id: "tp-open", title: `Open now · ${plural(open.length, "detection")}`, aside: "Each clears when the daemon's next scan no longer finds it" },
  h("div", { className: "table-wrap" }, h("table", null,
    h("thead", null, h("tr", null, ["Project", "File", "Kind", "Next action"].map((label) => h("th", { key: label, scope: "col" }, label)))),
    h("tbody", null, open.map((d, i) => h(OpenRow, { key: `${d.project}-${d.file}-${d.detail}-${i}`, d }))))));

const Clear = () => h("section", { className: "panel" }, h("div", { className: "pad banner-title" },
  h(Tag, { cls: "pass", text: "Clear" }), h("span", null, "No open tamper detections in any watched project.")));

const Report = ({ tamper, projects }) => {
  const reposByRoot = reposOf(projects);
  if (tamper.open.length === 0) return h("div", { className: "stack" }, h(PageHead, { title: "Tamper", sub: SUB }), h(Clear), h(History, { tamper, reposByRoot }));
  return h("div", { className: "stack" }, h(Banner, { open: tamper.open }), h(Found, { open: tamper.open }), h(OpenNow, { open: tamper.open }), h(History, { tamper, reposByRoot }));
};

const NoProjects = () => h("div", { className: "stack" }, h(PageHead, { title: "Tamper", sub: SUB }),
  h("section", { className: "panel" }, h(Empty, null, "No projects are watched yet. Run warden init in a project.")));

export const TamperPage = () => {
  const tamper = useResource("/api/tamper");
  const directory = useResource("/api/projects?view=directory");
  return h("div", { className: "page ref" }, h(Held, { state: directory, what: "projects" }, (dir) => dir.projects.length === 0
    ? h(NoProjects)
    : h(Held, { state: tamper, what: "tamper records" }, (data) => h(Report, { tamper: data, projects: dir.projects }))));
};
