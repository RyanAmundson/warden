# Warden dashboard

```yaml
version: 1
slug: "web-index-html"
primary_target: "web/index.html"
related_targets: []
```

Scope: the whole daemon dashboard served at http://localhost:7419. Visitor mode: Operate.

Audience and job: Ryan, glancing between agent sessions, needs to know in one look which watched projects are healthy, which need him, and what is running now. Policy setup is rare and stays quiet.

## Direction contract

THESIS: Warden holds the keys. Every watched project is a key on one ring, and its tooth pattern (bitting) is cut from its own recent check runs, so a healthy project is a smooth, even key and a troubled one is visibly jagged. Refuses the category default of a grid of identical health cards with green and red badges.

OWN-WORLD: A locksmith's world. Shell rail in deep key-machine enamel green (#0F3B2E) over a cool nickel ground (#E6E8E3); blades drawn in brass (#C29A3F) and nickel (#A9AFAE). Each project owns one rubber key-cap colour (magenta #C2378B, blue #2F6FD6, yellow #F0B323, violet #6A3FB5, teal #1A8F86) used only for identity. State lives on the key tag: a signal-orange tag (#E2412A) with the open-alert count means it needs you, a tag swings when a new run arrives, no tag means quiet. Type is the system stack (SF Pro for UI, SF Mono for stamped codes, commit hashes, and durations). Dense, aligned tables; one 8px spacing rhythm.

STORY: Ryan sees the ring, reads which keys carry tags and which blades are jagged, watches new teeth cut as runs land, and opens a key to see the runs behind each tooth and each finding's next action.

FIRST VIEWPORT: Left rail: Warden mark, Ring, Activity, one entry per project with its cap colour, then Catalogs and Settings at the foot with the daemon heartbeat. Main, top third: the ring, every project key hanging from one ring line, sorted needs-you first, each key showing cap and name, a blade with the last 16 runs as teeth (depth by outcome: pass shallow, finding medium, error deep), and its tag. Below, two columns: live activity (runs as they land: cap chip, project, tier, trigger, outcome, duration, next action) and Needs you (open alerts with their next action). The signature move: when a run lands, a new tooth cuts in at the bow and the blade's teeth step toward the tip.

FORM: Pinned by Ryan on December 15, 2026 (key ring, one key per project, each with its own tooth structure); it replaced the rolled direction. Seed key c83acc5a.

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance

REVISION: Ryan, December 28, 2026, replaced the straight ring line with a janitor's key loop: "a loop coming out from the top, probably, which has the keys swinging on it", hung vertically, with the label on the bow, the lower half of each key hidden, and a splash in which the same loop drops in and slides up into place. Where the first viewport above differs, [the design system](../README.md) wins.

## Unresolved decisions

- None blocking. Build is code-led; key and splash art come from Blender.
