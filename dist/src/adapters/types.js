export function checkedTarget(violations, eligible, reason) {
    if (violations.length)
        return { status: "fail" };
    return eligible ? { status: "pass" } : { status: "not-applicable", problem: reason };
}
export const PARSE_ERROR = "warden:parse-error";
