import { spawn, type ChildProcess, type ChildProcessByStdio } from "node:child_process";
import { Socket } from "node:net";
import { defer, of, type Observable } from "rxjs";

interface Pipes {
  proc: ChildProcessByStdio<Socket, null, Socket>;
  guard: ChildProcess;
  replies: Socket;
}

const GUARD = 'process.stdin.on("end", () => { try { process.kill(Number(process.argv[1]), "SIGKILL"); } catch {} process.exit(0); }); process.stdin.resume();';

const isPiped = (proc: ChildProcess): proc is ChildProcessByStdio<Socket, null, Socket> => proc.stdin instanceof Socket && proc.stderr instanceof Socket;

export const sandboxPipes = (dirs: Set<string>, childPath: string): Observable<Pipes> => defer(() => {
  const child = spawn(process.execPath, ["--permission", "--no-experimental-sqlite", ...[...dirs].map((d) => `--allow-fs-read=${d}`), childPath], { stdio: ["pipe", "ignore", "pipe", "pipe"], env: {} });
  const replies = child.stdio[3];
  if (!isPiped(child) || !(replies instanceof Socket)) {
    child.kill("SIGKILL");
    throw new Error("Warden could not open the sandbox reply pipe");
  }
  const proc = child;
  const guard = spawn(process.execPath, ["-e", GUARD, String(proc.pid)], { stdio: ["pipe", "ignore", "ignore"], env: {} });
  guard.unref();
  if (guard.stdin instanceof Socket) guard.stdin.unref();
  guard.stdin.on("error", () => undefined);
  return of({ proc, guard, replies });
});
