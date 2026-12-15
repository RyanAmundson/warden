import { request } from "./heartbeat.js";
export const api = async (path, options) => {
  const res = await request(path, { cache: "no-store", ...options }).catch((cause) => {
    throw Object.assign(cause, { network: true });
  });
  const body = await res.json();
  if (!res.ok) throw Object.assign(new Error(body.error), { status: res.status, body });
  return body;
};

export const q = (name) => encodeURIComponent(name);

const loadPolicy = async (read, project, edit, params) => {
  const query = new URLSearchParams({ project });
  if (edit) query.set("view", "settings");
  if (params.has("root")) query.set("root", params.get("root"));
  return { layers: await read(`/api/layers?${query}`) };
};

const loadConfiguration = async (read, projects, project, params) => {
  const watch = read("/api/watch");
  const audit = projects.find((entry) => entry.project === project)?.auditOnly;
  const policy = project && !audit
    ? loadPolicy(read, project, true, params).catch((cause) => {
        if (cause.network || cause.status === undefined) throw cause;
        return { layersError: { status: cause.status, ...cause.body } };
      })
    : {};
  const [settings, packs] = await Promise.all([watch, policy]);
  return { watch: settings, ...packs };
};

const loadCatalog = (state, path, key) => {
  let cached;
  return async (read) => {
    const startedAt = state.health?.startedAt;
    if (cached === undefined || cached.startedAt !== startedAt) cached = { startedAt, data: await read(path) };
    return { [key]: cached.data };
  };
};

export const pageLoaders = (state) => ({
  overview: (read) => read("/api/overview"),
  projects: async () => ({}),
  configuration: async (read) => ({ watch: await read("/api/watch") }),
  about: async () => ({}),
  "pack-catalog": loadCatalog(state, "/api/pack-catalog", "catalog"),
  "rule-catalog": loadCatalog(state, "/api/rule-catalog", "ruleCatalog"),
  project: async (read, ps, { project, params }, publish) => {
    const query = `project=${q(project)}${params.has("root") ? `&root=${q(params.get("root"))}` : ""}`;
    const editing = params.get("tab") === "checks";
    const signed = editing && ps.some((entry) => entry.project === project && entry.auditOnly);
    const checksRequest = read(`/api/project-checks?${query}${editing ? "&view=checks" : "&view=status"}`).then((checks) => ({ checks })).catch((cause) => {
        if (cause.status === undefined) throw cause;
        return { checksError: { status: cause.status, ...cause.body } };
      });
    if (!editing) {
      const alerts = read(`/api/project-alerts?${query}`).catch((cause) => ({ error: cause.message }));
      const [checks, status] = await Promise.all([
        checksRequest.then((value) => { publish(value); return value; }),
        alerts.then((value) => { publish({ alerts: value }); return value; }),
      ]);
      return { ...checks, alerts: status };
    }
    const [checks, signing, activation] = await Promise.all([
      checksRequest,
      signed ? read(`/api/enrollment-signing?${query}`).catch((cause) => ({ error: cause.message })) : undefined,
      signed ? read(`/api/pack-activation?${query}`).catch((cause) => ({ error: cause.message })) : undefined,
    ]);
    return { ...checks, signing, activation };
  },
  runs: async (read, ps, { project }) => ({ runs: await read(`/api/runs?project=${q(project)}&limit=100&view=list`) }),
  run: async (read, ps, { project, params }) => ({ runs: await read(`/api/runs?project=${q(project)}&limit=100&view=receipt${params.has("run") ? `&run=${q(params.get("run"))}` : "&detail=1"}`) }),
  failures: async (read, ps, { project }) => ({ failures: await read(`/api/failures?project=${q(project)}`) }),
  packs: (read, ps, { project, params }) => loadConfiguration(read, ps, project, params),
  "rule-strength": (read, ps, { project, params }) => loadPolicy(read, project, false, params),
  violations: async (read, ps, { project }) => {
    return { violations: await read(`/api/violations?project=${q(project)}`) };
  },
  determinism: async (read) => ({ determinism: await read("/api/determinism") }),
  tamper: async (read) => ({ tamper: await read("/api/tamper") }),
});

const pageProjects = async (read, { page, project, params }, directory) => {
  if (page === "projects") return (await read("/api/projects?view=cards")).projects;
  if (!project || !["project", "runs", "run"].includes(page)) return directory;
  if (page === "project" && params.get("tab") === "checks") return directory;
  const view = page === "project" ? "status" : "run-context";
  const { projects } = await read(`/api/projects?project=${q(project)}&view=${view}`);
  const summary = projects.find((entry) => entry.project === project);
  return directory.map((entry) => entry.project === project ? { ...entry, ...summary } : entry);
};

export const pageContents = (read, directory, destination, { publish, loaders }) => {
  const { page, params } = destination;
  return Promise.all([
    pageProjects(read, destination, directory).then((projects) => {
      if (page === "project" && params.get("tab") !== "checks") publish({ projects });
      return projects;
    }),
    (loaders[page] ?? loaders.overview)(read, directory, destination, publish),
  ]);
};

const receiptRefreshes = (type, params, data) => {
  if (type !== "evidence" || !params.has("run")) return true;
  return data?.runs?.runs.length === 0;
};

export const acceptsProjectUpdate = ({ type, data: body }, { page, params, project, data }) => {
  if (["overview", "projects", "determinism", "tamper"].includes(page)) return true;
  const changed = body ? JSON.parse(body).project : undefined;
  if (changed !== undefined && changed !== project) return false;
  if (page === "project") return params.get("tab") !== "checks";
  if (page === "run") return receiptRefreshes(type, params, data);
  return ["runs", "failures", "rule-strength", "violations"].includes(page);
};
