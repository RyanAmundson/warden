# Project tool registration

## Configure the pack

List the package manifests under `settings.manifests` and standalone launcher folders under `settings.scriptFolders`. The defaults include `package.json` and `scripts`.

## What the checks report

Warden compares newly added scripts, executables, and launchers with the declared tool Capabilities and reports missing registrations.
