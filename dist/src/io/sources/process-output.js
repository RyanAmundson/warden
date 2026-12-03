import { execFileSync, spawnSync } from "node:child_process";
import { defer, of } from "rxjs";
export const commandText = (file, args, options) => defer(() => of(execFileSync(file, args, options)));
export const commandBytes = (file, args, options) => defer(() => of(execFileSync(file, args, options)));
export const processText = (file, args, options) => defer(() => of(spawnSync(file, args, options)));
export const processResult = (file, args, options) => defer(() => of(spawnSync(file, args, options)));
export const shellResult = (command, options) => defer(() => of(spawnSync(command, options)));
