import { homedir } from "node:os";
import { join, posix } from "node:path";
import { reviewError } from "./brief.js";
const SEVERITIES = new Map([
    ["Critical", "critical"], ["High", "important"], ["Medium", "important"], ["Low", "minor"],
]);
const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const object = (value) => (isObject(value) ? value : undefined);
const pathOf = (value) => {
    if (typeof value !== "string" || /[\r\n\0]/.test(value))
        return undefined;
    const path = posix.normalize(value);
    return path === "." || path === ".." || path.startsWith("../") || posix.isAbsolute(path) ? undefined : path;
};
const reviewedCommit = (reported, scope) => {
    if (typeof reported !== "string" || !/^[0-9a-f]{4,64}$/.test(reported))
        return "";
    if (reported === scope.head)
        return reported;
    try {
        return scope.resolveCommit?.(reported) ?? "";
    }
    catch {
        return "";
    }
};
const score = (value) => typeof value === "number" && value >= 0 && value <= 100;
const GROUPS = [..."ABCDEFGHIJKLMN"];
const FACET_COUNTS = new Map([
    ["atom", [5, 2, 7, 6, 3, 9, 5, 5, 7, 8, 6, 5, 4, 4]],
    ["molecule", [5, 2, 7, 6, 3, 9, 5, 5, 7, 8, 6, 5, 4, 4]],
    ["organism", [5, 3, 10, 6, 6, 9, 5, 5, 7, 8, 6, 5, 5, 4]],
    ["container", [5, 4, 10, 6, 7, 9, 5, 5, 7, 8, 6, 5, 5, 4]],
    ["page-shell", [5, 4, 10, 6, 7, 9, 5, 5, 7, 8, 6, 5, 5, 4]],
]);
const COUNTED = { applicable: "scored", "not-applicable": "notApplicable", unknown: "unknown" };
const indexGroups = (groups) => {
    const byGroup = new Map();
    for (const value of groups) {
        const group = object(value);
        if (typeof group?.id !== "string" || !GROUPS.includes(group.id) || byGroup.has(group.id))
            return undefined;
        byGroup.set(group.id, { group, scored: 0, notApplicable: 0, unknown: 0 });
    }
    return byGroup;
};
const knownFacet = (value, byGroup, ids) => {
    const facet = object(value);
    const counts = typeof facet?.group === "string" ? byGroup.get(facet.group) : undefined;
    if (counts === undefined || typeof facet?.id !== "string" || !/^[A-N][1-9]\d*$/.test(facet.id) || facet.id[0] !== facet.group || ids.has(facet.id))
        return undefined;
    ids.add(facet.id);
    return { facet, counts };
};
const statusOf = (facet) => {
    const { status } = facet;
    if (status === "applicable")
        return score(facet.score) ? "applicable" : undefined;
    if (status === "not-applicable" || status === "unknown")
        return status;
    return undefined;
};
const tallyFacets = (facets, byGroup) => {
    const ids = new Set();
    const tally = { applicable: 0, "not-applicable": 0, unknown: 0 };
    for (const value of facets) {
        const known = knownFacet(value, byGroup, ids);
        const status = known === undefined ? undefined : statusOf(known.facet);
        if (known === undefined || status === undefined)
            return undefined;
        known.counts[COUNTED[status]]++;
        tally[status]++;
    }
    return tally;
};
const groupMatches = (counts, expected) => {
    const { group, scored, notApplicable, unknown } = counts;
    return group.scored === scored && group.notApplicable === notApplicable && group.unknown === unknown &&
        scored + notApplicable + unknown === expected[GROUPS.indexOf(String(group.id))];
};
const matchesConfidence = (confidence, tally) => tally.applicable > 0 && confidence?.applicable === tally.applicable && confidence.unknown === tally.unknown;
const hasAuditEvidence = (report) => {
    const expected = typeof report.class === "string" ? FACET_COUNTS.get(report.class) : undefined;
    const { groups, facets } = report;
    if (expected === undefined || !Array.isArray(groups) || groups.length !== GROUPS.length || !Array.isArray(facets))
        return false;
    const byGroup = indexGroups(groups);
    if (byGroup === undefined)
        return false;
    const tally = tallyFacets(facets, byGroup);
    if (tally === undefined)
        return false;
    return matchesConfidence(object(report.confidence), tally) && [...byGroup.values()].every((counts) => groupMatches(counts, expected));
};
const RERUN = "run the Component Quality workflow on the requested component and commit, then pass its JSON sidecar to warden review triage.";
const INCOMPLETE = "The Component Quality sidecar contains an incomplete finding";
const INVALID_LOCATION = "The Component Quality sidecar contains an invalid finding location";
const invalid = (title, head = "") => reviewError(head, title, RERUN);
const rawFinding = (audit, details) => {
    const { n, title, severity, file, correction } = details;
    const prior = audit.scope.previous?.find((item) => item.title === title && item.file === file);
    return {
        n, title, severity, file, correction, spec: false, flaky: false, evidence: [audit.reportPath],
        reproducesOn: prior === undefined ? ["head"] : ["head", "previous"],
        ...(prior === undefined ? {} : { earlier: prior.n }),
    };
};
const titleOf = (item) => {
    const { title } = item;
    if (typeof title === "string" && title.trim() !== "")
        return title;
    return undefined;
};
const reportedOf = (value, component) => {
    const item = object(value);
    if (item === undefined)
        return undefined;
    const level = typeof item.severity === "string" ? item.severity : "";
    const severity = SEVERITIES.get(level);
    const file = item.file === undefined ? component : pathOf(item.file);
    const title = item.unverified === false ? titleOf(item) : undefined;
    if (severity === undefined || file === undefined || title === undefined)
        return undefined;
    return { title, level, severity, file, location: item.line };
};
const RANGE = /^([1-9]\d*)(?:-([1-9]\d*))?$/;
const orderedRange = (range) => {
    const start = Number(range[1]);
    const end = Number(range[2] ?? range[1]);
    return Number.isSafeInteger(start) && Number.isSafeInteger(end) && end >= start;
};
const rangesOf = (location) => {
    if (location === undefined)
        return [];
    if (typeof location !== "string" || location.trim() === "" || /[\r\n\0]/.test(location))
        return undefined;
    const ranges = location.split(",").map((part) => RANGE.exec(part.trim()));
    return ranges.every((range) => range === null || orderedRange(range)) ? ranges : undefined;
};
const singleOf = (ranges) => (ranges.length === 1 ? ranges[0] ?? null : null);
const linesOf = (ranges) => {
    const single = singleOf(ranges);
    if (single === null)
        return {};
    const line = Number(single[1]);
    const endLine = Number(single[2] ?? single[1]);
    return { line, ...(endLine === line ? {} : { endLine }) };
};
const correctionOf = (audit, reported, ranges) => singleOf(ranges) === null && typeof reported.location === "string"
    ? `Apply the recommendation for this finding in ${audit.reportPath} (reported location: ${reported.location}).`
    : `Apply the recommendation for this finding in ${audit.reportPath}.`;
const itemOf = (audit, value, n) => {
    const reported = reportedOf(value, audit.component);
    if (reported === undefined)
        return INCOMPLETE;
    const ranges = rangesOf(reported.location);
    if (ranges === undefined)
        return INVALID_LOCATION;
    const details = { n, title: reported.title, severity: reported.severity, file: reported.file, correction: correctionOf(audit, reported, ranges) };
    return { finding: { ...rawFinding(audit, details), ...linesOf(ranges) }, level: reported.level };
};
const verified = (audit) => {
    const { findings: items, findingCounts } = audit.report;
    const counts = object(findingCounts);
    if (!score(audit.report.score) || !hasAuditEvidence(audit.report) || !Array.isArray(items) || audit.report.unverifiedFindings !== 0 || counts === undefined)
        return undefined;
    return { counts, items };
};
const findingsOf = (audit, checked) => {
    const findings = [];
    const counted = new Map();
    for (const value of checked.items) {
        const item = itemOf(audit, value, findings.length + 1);
        if (typeof item === "string")
            return item;
        findings.push(item.finding);
        counted.set(item.level, (counted.get(item.level) ?? 0) + 1);
    }
    const mismatched = [...SEVERITIES.keys()].some((severity) => checked.counts[severity] !== (counted.get(severity) ?? 0));
    return mismatched ? "The Component Quality sidecar findings do not match its severity totals" : findings;
};
const notInApp = (audit) => {
    const { appCallSites, recommendation } = audit.report;
    if (audit.report.verdict !== "NOT-IN-APP" || appCallSites !== 0 || typeof recommendation !== "string" || recommendation.trim() === "")
        return undefined;
    const details = { n: 1, title: "The component has no app call sites", severity: "important", file: audit.component, correction: recommendation };
    return { verdict: "fail", reviewedHead: audit.head, findings: [rawFinding(audit, details)] };
};
const conclude = (audit, findings) => {
    const filed = [...findings];
    if (object(audit.report.confidence)?.unknown !== 0) {
        const [coverage] = invalid("The Component Quality audit has unmeasured facets and cannot establish a clean result", audit.head).findings;
        if (coverage !== undefined)
            filed.push({ ...coverage, n: filed.length + 1 });
    }
    return { verdict: filed.length === 0 ? "pass" : "fail", reviewedHead: audit.head, findings: filed };
};
const reviewAudit = (audit) => {
    const bare = notInApp(audit);
    if (bare !== undefined)
        return bare;
    const checked = verified(audit);
    if (checked === undefined)
        return invalid("The Component Quality sidecar does not contain a completed and verified audit", audit.head);
    const findings = findingsOf(audit, checked);
    if (typeof findings === "string")
        return invalid(findings, audit.head);
    return conclude(audit, findings);
};
const auditFor = (report, scope, head) => {
    const component = pathOf(report.componentPath);
    const reportPath = pathOf(report.reportPath);
    if (scope.component === undefined || report.component !== scope.component.name || component === undefined || reportPath === undefined)
        return undefined;
    return { report, scope, head, component, reportPath };
};
const normalize = (text, scope) => {
    let report;
    try {
        report = object(JSON.parse(text));
    }
    catch {
        return invalid("The Component Quality sidecar is not JSON");
    }
    if (report === undefined || report.schemaVersion !== 1)
        return invalid("The Component Quality sidecar has an unknown schema");
    const head = reviewedCommit(report.commit, scope);
    if (head !== scope.head)
        return invalid("The Component Quality sidecar does not name the requested commit", head);
    const audit = auditFor(report, scope, head);
    if (audit === undefined)
        return invalid("The Component Quality sidecar does not identify the requested component and its report", head);
    return reviewAudit(audit);
};
export const componentQualityReview = {
    id: "component-quality",
    invocation: (_rule, scope) => {
        if (scope.component === undefined)
            throw new Error("Component Quality requires a component and checkout");
        const scriptPath = join(homedir(), ".agents", "skills", "component-quality", "component-quality.js");
        const { base, head, requirements, upholds, component } = scope;
        return {
            task: "component-quality",
            input: { scriptPath, args: { component: component.name, repoPath: component.root } },
            scope: { base, head, requirements, upholds },
            instructions: [
                `Reserve the worktree at ${component.root} for this audit. Keep it at ${head} and keep other writers out until the review finishes.`,
                "Follow the component-quality rubric and verify the repository and component in the evidence. If you run the supplied workflow, verify its startup logs match the requested inputs.",
                `After the review, verify HEAD is still ${head} and that tracked files have no changes. Pass the JSON sidecar produced by this run to warden review triage.`,
            ],
        };
    },
    normalize,
};
