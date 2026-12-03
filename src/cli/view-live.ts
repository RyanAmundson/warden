import { afterDelay, wallTime } from "../runner/sources/clock.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import type { Subscription } from "rxjs";
import { directoryChanges } from "../runner/sources/directory-changes.js";
import { runRecords } from "./runs.js";
import { renderLayers, renderViolations } from "./view-packs.js";
import { renderDeterminism } from "./view-determinism.js";
import { liveDeadline, render } from "./view-runs.js";
import type { Size } from "./view-text.js";
import type { Screen, ViewModel } from "./view.js";

export const LEAVE = "\x1b[?25h\x1b[?1049l";

const ENTER = "\x1b[?1049h\x1b[?25l";

const HOME = "\x1b[H\x1b[2J";

interface ViewInput {
  on(event: "data", listener: (chunk: Buffer) => void): unknown;
  off(event: "data", listener: (chunk: Buffer) => void): unknown;
  setRawMode?(on: boolean): unknown;
  resume(): unknown;
  pause(): unknown;
}

interface ViewOutput {
  columns?: number;
  rows?: number;
  write(chunk: string): boolean;
  on(event: "resize", listener: () => void): unknown;
  off(event: "resize", listener: () => void): unknown;
}

interface ViewIo {
  input: ViewInput;
  output: ViewOutput;
  watchDir: string;
  file: string;
  screen?: Screen;
  load: () => Promise<ViewModel>;
  rerun: () => void;
}

const SCREEN_KEYS = new Map<string, Screen>([
  ["l", "layers"],
  ["v", "violations"],
  ["d", "determinism"],
]);

class LiveSession {
  private readonly io: ViewIo;
  private readonly finish: (code: number) => void;
  private readonly failWith: (cause: unknown) => void;
  private model: ViewModel | undefined;
  private selected = 0;
  private screen: Screen;
  private closed = false;
  private watcher: Subscription | undefined;
  private timer: Subscription | undefined;
  private loading = false;
  private again = false;

  constructor(io: ViewIo, finish: (code: number) => void, failWith: (cause: unknown) => void) {
    this.io = io;
    this.finish = finish;
    this.failWith = failWith;
    this.screen = io.screen ?? "runs";
  }

  open(): void {
    process.once("exit", this.restore);
    process.once("SIGTERM", this.quit);
    process.once("SIGHUP", this.quit);
    this.io.output.write(ENTER);
    this.io.input.setRawMode?.(true);
    this.io.input.resume();
    this.io.input.on("data", this.key);
    this.io.output.on("resize", this.draw);
    this.watcher = directoryChanges(this.io.watchDir, false).subscribe({ next: ({ name }) => this.changed(name), error: this.fail });
    if (!this.closed) this.refresh();
  }

  private changed(filename: string | null): void {
    if (filename === null || filename === this.io.file || (this.screen === "determinism" && filename.endsWith(".jsonl"))) this.refresh();
  }

  private schedule(): void {
    this.timer?.unsubscribe();
    const at = this.model === undefined ? undefined : liveDeadline(this.model);
    if (at !== undefined) this.timer = afterDelay(Math.max(0, at - readSnapshot(wallTime())) + 1).subscribe(this.refresh);
  }

  private lines(model: ViewModel, size: Size): string[] {
    if (this.screen === "layers") return renderLayers(model, size);
    if (this.screen === "violations") return renderViolations(model, size);
    return this.screen === "determinism" ? renderDeterminism(model, size) : render(model, size, this.selected);
  }

  private move(key: string): boolean {
    const runs = this.model === undefined ? 0 : runRecords(this.model.evidence).length;
    if (key === "\x1b[A") this.selected = Math.max(0, this.selected - 1);
    else if (key === "\x1b[B") this.selected = Math.min(Math.max(0, runs - 1), this.selected + 1);
    else return false;
    return true;
  }

  private readonly restore = (): void => {
    if (this.closed) return;
    this.closed = true;
    this.watcher?.unsubscribe();
    this.timer?.unsubscribe();
    this.io.output.off("resize", this.draw);
    this.io.input.off("data", this.key);
    process.off("exit", this.restore);
    process.off("SIGTERM", this.quit);
    process.off("SIGHUP", this.quit);
    this.io.input.setRawMode?.(false);
    this.io.input.pause();
    this.io.output.write(LEAVE);
  };

  private readonly fail = (cause: unknown): void => {
    this.restore();
    this.failWith(cause instanceof Error ? cause : new Error(String(cause)));
  };

  private readonly quit = (): void => {
    this.restore();
    this.finish(0);
  };

  private readonly draw = (): void => {
    if (this.closed || this.model === undefined) return;
    try {
      const size = { cols: this.io.output.columns || 80, rows: this.io.output.rows || 24 };
      this.io.output.write(`${HOME}${this.lines(this.model, size).join("\n")}`);
    } catch (cause) {
      this.fail(cause);
    }
  };

  private readonly refresh = (): void => {
    if (this.loading) {
      this.again = true;
      return;
    }
    this.loading = true;
    this.io.load().then(
      (next) => {
        this.loading = false;
        if (this.again) {
          this.again = false;
          this.refresh();
          return;
        }
        this.model = next;
        this.draw();
        this.schedule();
      },
      this.fail,
    );
  };

  private readonly key = (chunk: Buffer): void => {
    const k = chunk.toString("utf8");
    if (k === "q" || k === "\x03") return this.quit();
    if (k === "r") return this.io.rerun();
    const to = SCREEN_KEYS.get(k);
    if (to !== undefined) {
      this.screen = this.screen === to ? "runs" : to;
      return this.draw();
    }
    if (!this.move(k)) return;
    this.draw();
  };
}

export function liveView(io: ViewIo): Promise<number> {
  return new Promise((resolve, reject) => {
    new LiveSession(io, resolve, reject).open();
  });
}
