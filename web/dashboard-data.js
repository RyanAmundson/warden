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
const runsFor = (project, limit) => api(`/api/runs?project=${q(project)}&limit=${limit}`);
const runsOf = async (projects, limit) => Object.fromEntries(await Promise.all(projects.map(async (p) => [p.project, (await runsFor(p.project, limit)).runs])));

const loadPolicy = async (project, edit, params) => {
  const query = new URLSearchParams({ project });
  if (edit) query.set("edit", "1");
  if (params.has("root")) query.set("root", params.get("root"));
  return { layers: await api(`/api/layers?${query}`) };
};

const loadConfiguration = async (projects, project, params) => {
  const watch = api("/api/watch");
  const audit = projects.find((entry) => entry.project === project)?.auditOnly;
  const policy = project && !audit
    ? loadPolicy(project, true, params).catch((cause) => {
        if (cause.network || cause.status === undefined) throw cause;
        return { layersError: { status: cause.status, ...cause.body } };
      })
    : {};
  const [settings, packs] = await Promise.all([watch, policy]);
  return { watch: settings, ...packs };
};

const loadCatalog = (state, path, key) => {
  let cached;
  return async () => {
    const { startedAt } = state.health;
    if (cached === undefined || cached.startedAt !== startedAt) cached = { startedAt, data: await api(path) };
    return { [key]: cached.data };
  };
};

export const pageLoaders = (state) => ({
  overview: async (ps) => ({ tamper: await api("/api/tamper"), runs: await runsOf(ps, 50) }),
  projects: async () => ({}),
  configuration: async () => ({ watch: await api("/api/watch") }),
  about: async () => ({}),
  "pack-catalog": loadCatalog(state, "/api/pack-catalog", "catalog"),
  "rule-catalog": loadCatalog(state, "/api/rule-catalog", "ruleCatalog"),
  project: async (ps, project, params) => {
    const query = `project=${q(project)}`;
    const editing = params.get("tab") === "checks";
    const signed = editing && ps.some((entry) => entry.project === project && entry.auditOnly);
    const [checks, alerts, signing, activation] = await Promise.all([
      api(`/api/project-checks?${query}`).then((checks) => ({ checks })).catch((cause) => {
        if (cause.status === undefined) throw cause;
        return { checksError: { status: cause.status, ...cause.body } };
      }),
      editing ? undefined : api(`/api/project-alerts?${query}`).catch((cause) => ({ error: cause.message })),
      signed ? api(`/api/enrollment-signing?${query}`).catch((cause) => ({ error: cause.message })) : undefined,
      signed ? api(`/api/pack-activation?${query}`).catch((cause) => ({ error: cause.message })) : undefined,
    ]);
    return { ...checks, alerts, signing, activation };
  },
  runs: async (ps, project) => ({ runs: await runsFor(project, 100) }),
  run: async (ps, project, params) => ({ runs: await api(`/api/runs?project=${q(project)}&limit=100${params.has("run") ? `&run=${q(params.get("run"))}` : "&detail=1"}`) }),
  failures: async (ps, project) => ({ failures: await api(`/api/failures?project=${q(project)}`) }),
  packs: loadConfiguration,
  "rule-strength": (ps, project, params) => loadPolicy(project, false, params),
  violations: async (ps, project) => ({ violations: await api(`/api/violations?project=${q(project)}`), layers: await api(`/api/layers?project=${q(project)}`), runs: await runsFor(project, 50) }),
  determinism: async (ps) => ({ determinism: await api("/api/determinism"), runs: await runsOf(ps, 100) }),
  tamper: async () => ({ tamper: await api("/api/tamper") }),
});
