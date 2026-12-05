import { rm, writeFile } from "../io/sinks/files.js";
import { createTempDir, readFileText } from "../io/sources/async-files.js";
import { firstValueFrom } from "rxjs";
import { commandReply } from "../io/sources/command-reply.js";
import { hostEnvironment } from "../io/sources/host.js";
import { join } from "node:path";
import { isFields } from "../records/load.js";
import type { Route } from "../glossary/routes.js";

interface Request { cwd: string; prompt: string; timeout: number; env: NodeJS.ProcessEnv }

function invoke(command: string, args: string[], { cwd, prompt, timeout, env }: Request): Promise<string> {
  return firstValueFrom(commandReply(command, args, {
    cwd, timeout, killSignal: "SIGKILL", maxBuffer: 2 * 1024 * 1024,
    env,
  }, prompt)).then(({ stdout }) => stdout, (error: NodeJS.ErrnoException & { signal?: string }) => {
    throw new Error(`${command} reviewer failed (${error.signal ?? error.code}). Check the CLI login, model access, and quota.`);
  });
}

export async function structuredReview(route: Route, { instructions, payload, schema }: { instructions: string; payload: string; schema: string }, timeout = 90000): Promise<unknown> {
  const host = await firstValueFrom(hostEnvironment());
  const cwd = await firstValueFrom(createTempDir(join(host.temp, "warden-review-")));
  try {
    const request = { cwd, env: { ...host.env, WARDEN_GLOSSARY_REVIEWER: "1" }, prompt: instructions + "\n" + payload, timeout };
    if (route.command) return JSON.parse(await invoke(route.command, [], request));
    const output = join(cwd, "findings.json");
    const format = join(cwd, "schema.json");
    await writeFile(format, schema);
    const claudeArgs = ["-p", "--setting-sources", "", "--settings", '{"disableAllHooks":true}', "--strict-mcp-config",
      "--mcp-config", '{"mcpServers":{}}', "--tools", "", "--disable-slash-commands", "--no-session-persistence",
      "--system-prompt", instructions, "--output-format", "json", "--json-schema", schema];
    const codexArgs = ["--no-daemon", "exec", "--ignore-user-config", "--ephemeral", "--skip-git-repo-check",
      "-s", "read-only", "--disable", "hooks", "--disable", "shell_tool", "--disable", "unified_exec",
      "--config", 'web_search="disabled"', "--output-schema", format, "-o", output, "-"];
    const args = route.provider === "codex" ? codexArgs : claudeArgs;
    const stdout = route.account
      ? await invoke("agent-pool", ["run", "--provider", route.provider, "--account", route.account, "--", ...args], request)
      : await invoke(route.provider, args, request);
    if (route.provider === "codex") return JSON.parse(await firstValueFrom(readFileText(output, "utf8")));
    const result: unknown = JSON.parse(stdout);
    if (!isFields(result) || result.is_error || !isFields(result.structured_output)) throw new Error("The selected reviewer returned no structured review. Check agent availability.");
    return result.structured_output;
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}
