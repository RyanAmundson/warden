import { signal } from "@angular/core";
import { firstValueFrom } from "rxjs";
import { httpResponse } from "../../../src/io/sources/http-response.ts";

const entries = new Map();

const failure = (status, body) => ({ status, error: body?.error ?? `The daemon answered ${status}.`, next: body?.next });

const unreachable = (cause) => ({ error: `The daemon could not be reached: ${cause.message}`, next: "run warden daemon install" });

const settle = (entry, outcome) => entry.state.update((held) => ({ ...held, ...outcome, loading: false }));

const fetchJson = async (path, options) => {
  const res = await firstValueFrom(httpResponse(path, { cache: "no-store", ...options }));
  const body = await res.json();
  if (!res.ok) throw Object.assign(new Error(body?.error ?? `The daemon answered ${res.status}.`), { reply: failure(res.status, body) });
  return body;
};

const load = (path, entry) => {
  if (entry.pending) return entry.pending;
  entry.pending = fetchJson(path).then(
    (data) => settle(entry, { data, error: undefined }),
    (cause) => settle(entry, { error: cause.reply ?? unreachable(cause) }),
  ).finally(() => { entry.pending = undefined; });
  return entry.pending;
};

const entryOf = (path) => {
  const held = entries.get(path);
  if (held) return held;
  const entry = { state: signal({ data: undefined, error: undefined, loading: true }), pending: undefined };
  entries.set(path, entry);
  void load(path, entry);
  return entry;
};

export const resource = (path) => entryOf(path).state;

export const refreshResource = (path) => load(path, entryOf(path));

export const refreshWhere = (matches) => {
  for (const [path, entry] of entries) if (matches(path)) void load(path, entry);
};

const projectOf = (path) => new URLSearchParams(path.split("?")[1] ?? "").get("project");

const CATALOGS = ["/api/pack-catalog", "/api/rule-catalog"];

const isCatalog = (path) => CATALOGS.some((catalog) => path.startsWith(catalog));

export const refreshProject = (project) => refreshWhere((path) => {
  if (isCatalog(path)) return false;
  const owner = projectOf(path);
  return owner === null || owner === project;
});

export const send = (path, body) => fetchJson(path, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});
