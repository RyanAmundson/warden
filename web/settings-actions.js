import { api, q } from "./dashboard-data.js";
import { focusSigning } from "./bridges/dashboard.js";

export const saveWatchChange = async (app, change) => {
  const { view, render, load, cancelRefresh } = app;
  if (view.watchSaving || view.packSaving || view.packDraft.size) return;
  view.watchSaving = true;
  cancelRefresh();
  render();
  try {
    const { project: changed, cancelled } = await api("/api/watch", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(change),
    });
    view.watchMessage = cancelled ? undefined : change.watching === false ? `Stopped watching ${changed}.` : `Watching ${changed}.`;
    view.watchSaving = false;
    await load();
  } catch (error) {
    view.watchSaving = false;
    view.watchMessage = error.message;
    render();
  }
};

export const changePublishedPack = async (app, endpoint, body, message) => {
  const { view, state, render, load, cancelRefresh, invalidateLoad } = app;
  const selected = state.project;
  const onChecks = () => state.page === "project" && view.tab === "checks" && state.project === selected;
  if (!onChecks() || view.activationWork) return;
  view.activationWork = { project: selected, message };
  view.activationError = undefined;
  cancelRefresh();
  invalidateLoad();
  render();
  try {
    await api(`/api/${endpoint}?project=${q(selected)}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch (error) {
    view.activationError = { project: selected, message: error.message };
  } finally {
    view.activationWork = undefined;
    if (onChecks()) {
      await load();
      if (onChecks()) focusSigning();
    } else render();
  }
};

const activationBlocked = (stage, { discard, stale }) => !stage || (!discard && (stale || (!stage.verified && !stage.canSign)));
const activationMessage = (stage, discard) => discard ? "Discarding the pending change…" : stage.verified
  ? "Applying the signed policy…" : "Approve the policy change in the local prompt.";
const submitActivation = async (app, e) => {
  const { state } = app;
  e.preventDefault();
  const { stage, change, stale } = state.data.activation;
  const discard = e.submitter?.value === "discard";
  if (activationBlocked(stage, { discard, stale })) return;
  const message = activationMessage(stage, discard);
  await changePublishedPack(app, "pack-activation", { revision: stage.revision, ...(discard ? { discard } : {}) },
    !discard && change.enabled ? `${message} Warden will run all four rules on the published branch.` : message);
};
const onChecksTab = (state, view, selected) => () => state.page === "project" && view.tab === "checks" && state.project === selected;
const signEnrollment = async (app, selected, onChecks, revision) => {
  const { view, state, render, load } = app;
  try {
    const signing = await api(`/api/enrollment-signing?project=${q(selected)}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ revision }),
    });
    if (onChecks()) state.data = { ...state.data, signing };
  } catch (error) {
    if (onChecks()) {
      view.signingNotice = { project: selected, message: error.message };
      await load();
    }
  } finally {
    view.signingProject = undefined;
    render();
  }
};
const submitEnrollment = async (app, e) => {
  const { view, state, render } = app;
  e.preventDefault();
  const selected = state.project;
  const onChecks = onChecksTab(state, view, selected);
  const stage = state.data?.signing?.stage;
  if (!onChecks() || !stage?.canSign || stage.verified || view.signingProject) return;
  const { revision } = stage;
  view.signingProject = selected;
  view.signingNotice = undefined;
  render();
  await signEnrollment(app, selected, onChecks, revision);
};
const savePackSettings = async (app) => {
  const { view, render, load } = app;
  if (view.packDraft.size === 0 || view.packSaving || view.watchSaving) return;
  view.packSaving = true;
  view.packMessage = undefined;
  render();
  try {
    const { project, root: checkout, revision } = view.packTarget;
    const query = new URLSearchParams({ project });
    if (checkout !== undefined) query.set("root", checkout);
    const saved = await api(`/api/packs?${query}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ revision, changes: [...view.packDraft].map(([id, enabled]) => ({ id, enabled })) }),
    });
    view.packDraft = new Map();
    view.packMessage = saved.changed ? "Pack settings saved. Run warden compile and sign the policy commit in the project repository." : "No changes to save.";
    const missing = [...new Set(Object.values(saved.waiting ?? {}))];
    if (missing.length) view.packMessage += " Missing inputs: " + missing.join("; ") + ".";
    view.packSaving = false;
    await load();
  } catch (error) {
    view.packSaving = false;
    view.packMessage = error.message;
    render();
  }
};

export const submitSettings = async (app, e) => {
  if (e.target.id === "pack-signing") return submitActivation(app, e);
  if (e.target.id === "enrollment-signing") return submitEnrollment(app, e);
  if (e.target.id === "watch-add") {
    e.preventDefault();
    return saveWatchChange(app, { choose: true });
  }
  if (e.target.id !== "pack-settings") return;
  e.preventDefault();
  await savePackSettings(app);
};
