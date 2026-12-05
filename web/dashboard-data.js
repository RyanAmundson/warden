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
const runsFor = (read, project, limit) => read(`/api/runs?project=${q(project)}&limit=${limit}`);
const runsOf = async (read, projects, limit) => Object.fromEntries(await Promise.all(projects.map(async (p) => [p.project, (await runsFor(read, p.project, limit)).runs])));

const loadPolicy = async (read, project, edit, params) => {
  const query = new URLSearchParams({ project });
  if (edit) query.set("edit", "1");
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
  project: async (read, ps, project, params) => {
    const query = `project=${q(project)}`;
    const editing = params.get("tab") === "checks";
    const signed = editing && ps.some((entry) => entry.project === project && entry.auditOnly);
    const [checks, alerts, signing, activation] = await Promise.all([
      read(`/api/project-checks?${query}`).then((checks) => ({ checks })).catch((cause) => {
        if (cause.status === undefined) throw cause;
        return { checksError: { status: cause.status, ...cause.body } };
      }),
      editing ? undefined : read(`/api/project-alerts?${query}`).catch((cause) => ({ error: cause.message })),
      signed ? read(`/api/enrollment-signing?${query}`).catch((cause) => ({ error: cause.message })) : undefined,
      signed ? read(`/api/pack-activation?${query}`).catch((cause) => ({ error: cause.message })) : undefined,
    ]);
    return { ...checks, alerts, signing, activation };
  },
  runs: async (read, ps, project) => ({ runs: await runsFor(read, project, 100) }),
  run: async (read, ps, project, params) => ({ runs: await read(`/api/runs?project=${q(project)}&limit=100${params.has("run") ? `&run=${q(params.get("run"))}` : "&detail=1"}`) }),
  failures: async (read, ps, project) => ({ failures: await read(`/api/failures?project=${q(project)}`) }),
  packs: loadConfiguration,
  "rule-strength": (read, ps, project, params) => loadPolicy(read, project, false, params),
  violations: async (read, ps, project) => {
    const query = `project=${q(project)}`;
    const [violations, layers, runs] = await Promise.all([read(`/api/violations?${query}`), read(`/api/layers?${query}`), runsFor(read, project, 50)]);
    return { violations, layers, runs };
  },
  determinism: async (read, ps) => {
    const [determinism, runs] = await Promise.all([read("/api/determinism"), runsOf(read, ps, 100)]);
    return { determinism, runs };
  },
  tamper: async (read) => ({ tamper: await read("/api/tamper") }),
});

export const pageProjects = async (read, page, project, directory) => {
  if (page === "projects") return (await read("/api/projects?view=cards")).projects;
  if (!project || !["project", "runs", "run"].includes(page)) return directory;
  const { projects } = await read(`/api/projects?project=${q(project)}`);
  const summary = projects.find((entry) => entry.project === project);
  return directory.map((entry) => entry.project === project ? summary ?? entry : entry);
};
