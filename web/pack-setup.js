import { api } from "./dashboard-data.js";

const settingsOf = (data) => data?.checks ?? data?.layers?.packSettings;

export const packSetupRequests = (state, render) => {
  const { view } = state;
  let controller = new AbortController();
  const reset = () => {
    controller.abort();
    controller = new AbortController();
    view.packSetup = new Map();
  };
  const update = (pack, setup) => {
    view.packSetup = new Map(view.packSetup).set(pack, setup);
    render();
  };
  const invalidate = (loaded) => {
    const previous = settingsOf(state.data);
    if (previous && settingsOf(loaded)?.revision !== previous.revision) reset();
  };
  const requestSetup = async (pack) => {
    const { signal } = controller;
    const query = new URLSearchParams({ project: state.project, pack });
    const root = state.data.layers?.root;
    if (root) query.set("root", root);
    update(pack, { open: true, pending: true });
    const result = await api(`/api/project-pack-setup?${query}`, { signal })
      .then((detail) => ({ detail }), (cause) => ({ error: cause.message }));
    if (signal.aborted) return;
    const open = view.packSetup.get(pack).open;
    update(pack, open ? { open, ...result } : { open });
  };
  const toggle = async (pack) => {
    const previous = view.packSetup.get(pack);
    if (previous?.open || previous?.pending) {
      update(pack, { open: !previous.open, pending: previous.pending });
      return;
    }
    await requestSetup(pack);
  };
  return { reset, invalidate, toggle };
};
