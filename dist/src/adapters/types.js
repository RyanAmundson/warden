export function checkedTarget(violations, eligible, reason) {
    if (violations.length)
        return { status: "fail" };
    return eligible ? { status: "pass" } : { status: "not-applicable", problem: reason };
}
export const limitedByClock = (ctx) => ctx.unbudgeted !== true && ctx.cpuTime !== true;
export const PARSE_ERROR = "warden:parse-error";
