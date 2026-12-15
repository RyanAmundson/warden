import { useState } from "react";
import { h } from "../h.js";
import { useResource } from "../bridges/use-resource.js";
import { refreshWhere, send } from "../store/resources.js";
import { Empty, Held, PageHead, Problem, Section } from "./common.js";
import { useDirectory } from "./ring.js";

const failureOf = (error) => error.reply ?? { error: error.message };

const watchNotice = ({ project, cancelled }, body) => {
  if (cancelled) return undefined;
  return { text: body.watching === false ? `Stopped watching ${project}.` : `Watching ${project}.` };
};

const watched = (path) => path === "/api/watch" || path === "/api/overview" || path.startsWith("/api/projects");

export const useWatch = () => {
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState(undefined);
  const change = async (body, blocked) => {
    if (saving || blocked) return;
    setSaving(true);
    try {
      setNotice(watchNotice(await send("/api/watch", body), body));
      refreshWhere(watched);
    } catch (error) {
      setNotice({ error: failureOf(error) });
    } finally {
      setSaving(false);
    }
  };
  return { saving, notice, change };
};

const statusOf = (paused, entry) => {
  if (paused) return "Stopped";
  if (entry?.auditOnly) return "Published audit";
  return entry ? "Watching" : "Project folder unavailable";
};

const watchRows = (projects, watch) => {
  const active = new Map(projects.map((entry) => [entry.project, entry]));
  const names = [...new Set([...active.keys(), ...watch.added.map(({ project }) => project), ...watch.paused])].sort();
  return names.map((project) => {
    const paused = watch.paused.includes(project);
    return { project, paused, status: statusOf(paused, active.get(project)) };
  });
};

const WatchRow = ({ row, busy, onChange }) => {
  const action = row.paused ? "Resume watching" : "Stop watching";
  return h("li", null,
    h("strong", null, row.project),
    h("span", { className: "muted" }, row.status),
    h("button", { type: "button", className: "btn", "aria-disabled": busy, "aria-label": `${action} ${row.project}`, onClick: () => onChange({ project: row.project, watching: row.paused }) }, action));
};

const WatchList = ({ watch, busy, onChange }) => {
  const directory = useDirectory();
  const rows = watchRows(directory.data?.projects ?? [], watch);
  if (rows.length === 0) return h(Empty, null, "No watched projects yet.");
  return h("ul", { className: "watch-list" }, rows.map((row) => h(WatchRow, { key: row.project, row, busy, onChange })));
};

const watchStatus = (watch, blocked) => {
  if (watch.saving) return "Updating watched projects…";
  if (blocked) return "Save or discard your pack changes before you change watched projects.";
  return watch.notice?.text ?? "";
};

const WatchAdd = ({ watch, blocked, onChange }) => h("div", { className: "watch-add" },
  h("button", { type: "button", className: "btn btn-primary", "aria-disabled": watch.saving || blocked, onClick: () => onChange({ choose: true }) }, "Choose project folder"),
  h("p", { className: "muted" }, "Choose the root folder of a Git project set up with ", h("code", null, "warden init"), ". Stopping a watch pauses daemon checks and scheduled audits. Git hooks and recorded runs stay in place."),
  h("p", { role: "status", className: "watch-status" }, watchStatus(watch, blocked)),
  h(Problem, { error: watch.notice?.error }));

export const WatchPanel = ({ watch, blocked = false }) => {
  const state = useResource("/api/watch");
  const onChange = (body) => watch.change(body, blocked);
  return h(Section, { id: "watch-heading", title: "Watched projects" },
    h(WatchAdd, { watch, blocked, onChange }),
    h(Held, { state, what: "watched projects" }, (data) => h(WatchList, { watch: data, busy: watch.saving || blocked, onChange })));
};

export const SettingsPage = () => {
  const watch = useWatch();
  return h("div", { className: "page" },
    h(PageHead, { title: "Settings", sub: "Manage the projects Warden watches." }),
    h(WatchPanel, { watch }));
};
