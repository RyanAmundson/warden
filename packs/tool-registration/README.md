# Project tool registration

## Configure the pack

List the package manifests under `settings.manifests` and standalone launcher folders under `settings.scriptFolders`. The defaults include `package.json` and `scripts`.

## What the checks report

Boundary checks compare newly added npm scripts, npm binaries, and standalone launchers with the declared tool Capabilities. Boundary audits check every current tool in the configured manifests and script folders, including tools that predate the comparison base.
