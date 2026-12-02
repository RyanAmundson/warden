import { watch } from "node:fs";
import { runRecords } from "./runs.js";
import { renderLayers, renderViolations } from "./view-packs.js";
import { renderDeterminism } from "./view-determinism.js";
import { liveDeadline, render } from "./view-runs.js";
export const LEAVE = "\x1b[?25h\x1b[?1049l";
const ENTER = "\x1b[?1049h\x1b[?25l";
const HOME = "\x1b[H\x1b[2J";
const SCREEN_KEYS = new Map([
    ["l", "layers"],
    ["v", "violations"],
    ["d", "determinism"],
]);
class LiveSession {
    io;
    finish;
    failWith;
    model;
    selected = 0;
    screen;
    closed = false;
    watcher;
    timer;
    loading = false;
    again = false;
    constructor(io, finish, failWith) {
        this.io = io;
        this.finish = finish;
        this.failWith = failWith;
        this.screen = io.screen ?? "runs";
    }
    open() {
        process.once("exit", this.restore);
        process.once("SIGTERM", this.quit);
        process.once("SIGHUP", this.quit);
        this.io.output.write(ENTER);
        this.io.input.setRawMode?.(true);
        this.io.input.resume();
        this.io.input.on("data", this.key);
        this.io.output.on("resize", this.draw);
        try {
            this.watcher = watch(this.io.watchDir, (_event, filename) => this.changed(filename));
        }
        catch (cause) {
            this.fail(cause);
            return;
        }
        this.refresh();
    }
    changed(filename) {
        if (filename === null || filename === this.io.file || (this.screen === "determinism" && filename.endsWith(".jsonl")))
            this.refresh();
    }
    schedule() {
        clearTimeout(this.timer);
        const at = this.model === undefined ? undefined : liveDeadline(this.model);
        if (at !== undefined)
            this.timer = setTimeout(this.refresh, Math.max(0, at - Date.now()) + 1);
    }
    lines(model, size) {
        if (this.screen === "layers")
            return renderLayers(model, size);
        if (this.screen === "violations")
            return renderViolations(model, size);
        return this.screen === "determinism" ? renderDeterminism(model, size) : render(model, size, this.selected);
    }
    move(key) {
        const runs = this.model === undefined ? 0 : runRecords(this.model.evidence).length;
        if (key === "\x1b[A")
            this.selected = Math.max(0, this.selected - 1);
        else if (key === "\x1b[B")
            this.selected = Math.min(Math.max(0, runs - 1), this.selected + 1);
        else
            return false;
        return true;
    }
    restore = () => {
        if (this.closed)
            return;
        this.closed = true;
        this.watcher?.close();
        clearTimeout(this.timer);
        this.io.output.off("resize", this.draw);
        this.io.input.off("data", this.key);
        process.off("exit", this.restore);
        process.off("SIGTERM", this.quit);
        process.off("SIGHUP", this.quit);
        this.io.input.setRawMode?.(false);
        this.io.input.pause();
        this.io.output.write(LEAVE);
    };
    fail = (cause) => {
        this.restore();
        this.failWith(cause instanceof Error ? cause : new Error(String(cause)));
    };
    quit = () => {
        this.restore();
        this.finish(0);
    };
    draw = () => {
        if (this.closed || this.model === undefined)
            return;
        try {
            const size = { cols: this.io.output.columns || 80, rows: this.io.output.rows || 24 };
            this.io.output.write(`${HOME}${this.lines(this.model, size).join("\n")}`);
        }
        catch (cause) {
            this.fail(cause);
        }
    };
    refresh = () => {
        if (this.loading) {
            this.again = true;
            return;
        }
        this.loading = true;
        this.io.load().then((next) => {
            this.loading = false;
            if (this.again) {
                this.again = false;
                this.refresh();
                return;
            }
            this.model = next;
            this.draw();
            this.schedule();
        }, this.fail);
    };
    key = (chunk) => {
        const k = chunk.toString("utf8");
        if (k === "q" || k === "\x03")
            return this.quit();
        if (k === "r")
            return this.io.rerun();
        const to = SCREEN_KEYS.get(k);
        if (to !== undefined) {
            this.screen = this.screen === to ? "runs" : to;
            return this.draw();
        }
        if (!this.move(k))
            return;
        this.draw();
    };
}
export function liveView(io) {
    return new Promise((resolve, reject) => {
        new LiveSession(io, resolve, reject).open();
    });
}
