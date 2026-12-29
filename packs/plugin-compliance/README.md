# Plugin compliance

## Configure the pack

Set `settings.plugins` to the plugin folders. Configure shared code paths, host imports, and legacy imports to match the project.

## What the checks report

Warden checks plugin declarations, imports, external effects, and SDK boundaries. It also checks published contracts, their tests, and their documentation.

Enabling this pack asserts that the selected folders are SDK plugins. All 18 checks run. Missing entry points are findings. Source and document checks still inspect the available files.
