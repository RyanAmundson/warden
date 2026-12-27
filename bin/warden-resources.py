import ctypes
import json
import os
import re
import sys
from collections import defaultdict
from os.path import basename, dirname, join, normpath, relpath


def classify(name, argv, cwd, root):
    if name == "Electron":
        if "--use-mock-keychain" in argv and not any(a.startswith("--type=") for a in argv):
            return "Electron", "test app"
        return
    args = argv if name != "node" else argv[1:]
    while args and args[0].startswith("--"):
        args = args[1:]
    if not args:
        return
    tool = basename(args[0])
    if tool == "storybook" and args[1:2] == ["dev"]:
        return "Storybook", "dev"
    if tool not in ("tsc", "tsc.js", "tsgo"):
        return
    config = None
    for i, arg in enumerate(args[1:], 1):
        if arg.lower() in ("-p", "--project", "-b", "--build"):
            config = args[i+1] if i+1 < len(args) and not args[i+1].startswith("-") else "."
            break
        if arg.lower().startswith("--project="):
            config = arg.split("=", 1)[1]
            break
    if config is None and any(re.search(r"\.[cm]?[jt]sx?$", a) for a in args[1:]):
        return
    path = normpath(join(cwd, config or "."))
    if not path.endswith(".json"):
        path = join(path, "tsconfig.json")
    if dirname(path) == root and re.fullmatch(r"tsconfig[\w.-]*\.json", basename(path)):
        return "TypeScript", basename(path)


def location(cwd, roots):
    for root in sorted(roots, key=len, reverse=True):
        if cwd == root or cwd.startswith(root + "/"):
            match = re.match(r"(?:\.claude/)?worktrees/[^/]+", relpath(cwd, root))
            return roots[root], join(root, match[0]) if match else root


def findings(rows, pressure):
    alerts = []
    groups = defaultdict(list)

    def report(kind, members, action):
        total = sum(r["mib"] for r in members)
        for project in sorted({r["project"] for r in members}):
            local = [r for r in members if r["project"] == project]
            labels = [f'{r["tool"]} {r["target"]} PID {r["pid"]} ({r["mib"]} MiB, {r["owner"]}, {r["root"]})' for r in local]
            alerts.append(dict(project=project, root=local[0]["root"], repo=local[0]["root"],
                               detail=kind, file=f'{total} MiB total · ' + " · ".join(labels),
                               pids=[r["pid"] for r in members], next=action))

    for r in rows:
        if r["missing"]:
            report("Missing working directory", [r], "Confirm the process still belongs to the removed checkout and close it from its owner.")
        if r["tool"] == "TypeScript":
            report("Review root TypeScript scope", [r], "Check the changed files. For one plugin, use its scoped check and affected tests.")
        groups[r["project"], r["tool"]].append(r)
    for (_, tool), members in groups.items():
        if len(members) < 2:
            continue
        if tool == "Electron":
            report("Parallel test apps", members, "Close finished test apps from their owning sessions. Keep active isolated work separate.")
        else:
            by_root = defaultdict(list)
            for r in members:
                by_root[r["root"], r["target"]].append(r)
            for same in by_root.values():
                if len(same) > 1:
                    report("Possible duplicate work", same, "Check the snapshot, options and environment before reusing an existing run.")
            if len({r["root"] for r in members}) > 1:
                report("Overlapping work across checkouts", members, "Scope each run to its changes. Different checkouts can require separate results.")
    if pressure in ("warning", "critical") and len(rows) > 1:
        report("Concurrent work under " + pressure + " memory pressure", rows,
               "Review the largest checks across selected projects and defer unrelated work until pressure clears.")
    return alerts


def footprint(lib, pid):
    usage = (ctypes.c_uint64 * 64)()
    if lib.proc_pid_rusage(pid, 2, ctypes.byref(usage)):
        raise ProcessLookupError(pid)
    return usage[9] // 1048576


def owner(process):
    for parent in process.parents():
        name = parent.name().lower()
        if name in ("claude", "codex", "claude-code", "antigravity"):
            return f"{name} PID {parent.pid}"
    return f"parent PID {process.ppid()}, session unknown"


def sample(roots):
    import psutil
    lib = ctypes.CDLL("/usr/lib/libproc.dylib")
    level = ctypes.c_int()
    size = ctypes.c_size_t(ctypes.sizeof(level))
    if lib.sysctlbyname(b"kern.memorystatus_vm_pressure_level", ctypes.byref(level), ctypes.byref(size), None, 0):
        raise OSError("Memory pressure unavailable")
    pressure = {1: "normal", 2: "warning", 4: "critical"}[level.value]
    rows, helpers = [], defaultdict(list)
    skipped = 0
    for p in psutil.process_iter(["name"]):
        name = p.info["name"] or ""
        if name not in ("node", "tsc", "tsgo", "Electron") and not name.startswith("Electron Helper"):
            continue
        try:
            if p.uids().real != os.getuid():
                continue
            if name.startswith("Electron Helper"):
                helpers[p.ppid()].append(p.pid)
                continue
            cwd = p.cwd()
            found = location(cwd, roots)
            if not found:
                continue
            project, root = found
            kind = classify(name, p.cmdline(), cwd, root)
            if not kind:
                continue
            try:
                os.stat(cwd)
                missing = False
            except FileNotFoundError:
                missing = True
            rows.append(dict(project=project, root=root, tool=kind[0], target=kind[1], pid=p.pid,
                             owner=owner(p), missing=missing, mib=footprint(lib, p.pid)))
        except (psutil.NoSuchProcess, ProcessLookupError):
            continue
        except (psutil.AccessDenied, OSError):
            skipped += 1
    for row in rows:
        if row["tool"] == "Electron":
            for pid in helpers[row["pid"]]:
                try:
                    row["mib"] += footprint(lib, pid)
                except ProcessLookupError:
                    continue
    rows.sort(key=lambda r: r["pid"])
    return dict(pressure=pressure, skipped=skipped, processes=rows, alerts=findings(rows, pressure))


if __name__ == "__main__":
    print(json.dumps(sample(json.load(sys.stdin))))
