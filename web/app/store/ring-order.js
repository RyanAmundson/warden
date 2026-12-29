import { notPassing } from "../../run-outcome.js";

export const needsYou = (p) => p.openAlerts > 0 || (p.unwired?.length ?? 0) > 0;

const rank = (p) => (needsYou(p) ? 0 : p.lastRun && notPassing(p.lastRun) ? 1 : 2);

export const ringOrder = (projects) => [...projects].sort((a, b) => rank(a) - rank(b) || a.project.localeCompare(b.project));
