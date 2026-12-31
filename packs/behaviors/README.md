# Behaviors and their tests

Some projects record what a person can see the software do, and which test proves each one. This pack reports a record that claims more than its tests show.

## Configure the pack

Select **Behavior Records and Their Tests** in the pack catalog. Alternatively, add this entry under `packs` in `.warden/config.yaml` and run `warden compile`.

```yaml
- id: behaviors
  paths: ["**/*"]
  settings:
    skipFolders: [archive]
```

`skipFolders` is optional. It names folders to leave out, such as an archive of old code. All findings are advisory.

## What it reads

- **Records:** each `behaviors` list in a `.feature.json` file, or in a JSON file directly inside a folder named `behaviors`.
- **Links:** `[bhv:<id>]` in the title of a test or group, or `@behavior <id>` in a comment directly above one.

Both checks compare the whole project, so a narrower `paths` entry doesn't limit them. Use `skipFolders` for that.

An id means the behavior in the nearest feature folder that holds the test, or else the only behavior with that id.

## What it reports

- **Claims hold** reports a behavior marked `tested` or `verified` that no test names, that only a skipped test names, that shares its id with the record its tests mean, or whose `testRef` gives the wrong file.
- **Names exist** reports a test that names a behavior nobody recorded, or one that several records share.

A test counts as skipped when it is marked `skip`, `todo`, or `fixme`, when it has no body, or when its group is skipped, empty, or holds only skipped tests. A skip that depends on a condition doesn't count.

A name shows what a test is about. It doesn't show that the test would fail if the behavior broke.
