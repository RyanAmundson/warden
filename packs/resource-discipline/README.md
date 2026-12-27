# Resource Discipline

## Configure the pack

On macOS, select watched projects in the daemon user's
'~/.warden/daemon/resource-discipline.json' (under WARDEN_HOME when set).
Use an absolute path to Python 3.10 or later with psutil available in isolated mode.

    {"projects":["context-manager","context-manager-plugins"],"python":"/usr/local/bin/python3"}

This is a machine capability. Adding the pack to a repository alone never
enables process inspection. The existing daemon checks these settings every
30 seconds. Remove the settings file to disable sampling. Paused projects
are excluded at the next sample. Published audits keep their signed scope.
Sampling uses the registered local roots and nested worktrees under
'.claude/worktrees/' or 'worktrees/'. Other checkouts need their own watched root.

## What the checks report

Run 'warden resources' for current advisories or 'warden resources --json'
for the last sample. The dashboard shows open project alerts. The daemon
keeps only the latest sample in memory. The report includes local paths,
process IDs, the nearest recognized agent ancestor when available and
physical footprint in MiB. It omits command lines and environment variables.
An ancestor can own multiple sessions. A parent PID alone does not identify a chat.

- Review root TypeScript configurations against the actual change. Explicit
  file checks and nested plugin configurations are excluded. The sampler
  cannot determine the intended scope from a command alone.
- Check for concurrent runs of the same root configuration or Storybook dev
  server in one checkout. Compare arguments and source before sharing results.
  Across checkouts, overlapping work can be necessary.
- Review multiple Electron test launches with the mock keychain flag.
  Direct Electron helpers contribute memory without counting as launches.
- Confirm ownership before closing a process with a missing working directory.
- During macOS warning or critical pressure, review concurrent measured work.
  The total covers selected processes, not every child or system memory user.
  Pressure alone cannot establish which process caused it.

Short jobs can finish between samples. Unrecognized launchers and inaccessible
processes can be missed. Check the sample time and skipped count. Sampling
errors preserve the previous sample with an unavailable status. Warden never
stops work or changes an agent's command.
