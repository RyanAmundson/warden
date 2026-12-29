# Design System: Warden dashboard

[Product](product/README.md) · [Dashboard direction](dashboard/README.md)

```yaml
name: Warden dashboard
description: The Warden daemon's face, a locksmith's key ring where every watched project is a key cut from its own check runs.
colors:
  enamel: "#0F3B2E"
  enamel-hover: "#164A3A"
  enamel-current: "#1E5A47"
  enamel-ink: "#DCE9E2"
  enamel-muted: "#9DB8AB"
  ground: "#E6E8E3"
  band: "#D8DCD5"
  surface: "#F5F6F3"
  row-hover: "#ECEEE9"
  next-wash: "#EEF1EC"
  ink: "#16201C"
  muted: "#4C5A54"
  line: "#C3CAC4"
  rule: "#DCE0DA"
  link: "#135C45"
  brass: "#C29A3F"
  brass-edge: "#8A6820"
  brass-wash: "#EFE3C2"
  nickel: "#A9AFAE"
  signal: "#E2412A"
  signal-ink: "#FFFFFF"
  notch-alarm: "#F0C9C0"
  pass-bg: "#D8EADF"
  pass-ink: "#1D5A37"
  err-bg: "#F8E1D3"
  err-ink: "#85300F"
  idle-bg: "#E2E5E0"
  idle-ink: "#4C5A54"
  cap-magenta: "#C2378B"
  cap-blue: "#2F6FD6"
  cap-yellow: "#F0B323"
  cap-violet: "#6A3FB5"
  cap-teal: "#1A8F86"
typography:
  headline:
    fontFamily: "-apple-system, BlinkMacSystemFont, \"SF Pro Text\", system-ui, sans-serif"
    fontSize: "24px"
    fontWeight: 700
    lineHeight: "30px"
    letterSpacing: "-0.01em"
  title-lg:
    fontFamily: "-apple-system, BlinkMacSystemFont, \"SF Pro Text\", system-ui, sans-serif"
    fontSize: "16px"
    fontWeight: 650
    lineHeight: "22px"
  title:
    fontFamily: "-apple-system, BlinkMacSystemFont, \"SF Pro Text\", system-ui, sans-serif"
    fontSize: "14px"
    fontWeight: 650
    lineHeight: "18px"
  body:
    fontFamily: "-apple-system, BlinkMacSystemFont, \"SF Pro Text\", system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 400
    lineHeight: "18px"
    fontFeature: "\"tnum\" 1"
  small:
    fontFamily: "-apple-system, BlinkMacSystemFont, \"SF Pro Text\", system-ui, sans-serif"
    fontSize: "12px"
    fontWeight: 400
    lineHeight: "18px"
  label:
    fontFamily: "-apple-system, BlinkMacSystemFont, \"SF Pro Text\", system-ui, sans-serif"
    fontSize: "11px"
    fontWeight: 600
    lineHeight: "18px"
    letterSpacing: "0.05em"
  mono:
    fontFamily: "ui-monospace, \"SF Mono\", Menlo, monospace"
    fontSize: "12px"
    fontWeight: 400
    lineHeight: "17px"
rounded:
  notch: "3px"
  tag: "4px"
  control: "6px"
  inset: "8px"
  panel: "10px"
  pill: "9px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  gutter: "18px"
  page: "32px"
  page-narrow: "16px"
components:
  button:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    padding: "6px 12px"
  button-primary:
    backgroundColor: "{colors.enamel}"
    textColor: "{colors.signal-ink}"
    rounded: "{rounded.control}"
    padding: "6px 12px"
  button-primary-hover:
    backgroundColor: "{colors.enamel-hover}"
  button-primary-disabled:
    backgroundColor: "{colors.idle-bg}"
    textColor: "{colors.muted}"
  button-quiet:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    padding: "3px 8px"
  tag-pass:
    backgroundColor: "{colors.pass-bg}"
    textColor: "{colors.pass-ink}"
    rounded: "{rounded.tag}"
    padding: "2px 8px"
  tag-error:
    backgroundColor: "{colors.err-bg}"
    textColor: "{colors.err-ink}"
    rounded: "{rounded.tag}"
    padding: "2px 8px"
  tag-idle:
    backgroundColor: "{colors.idle-bg}"
    textColor: "{colors.idle-ink}"
    rounded: "{rounded.tag}"
    padding: "2px 8px"
  tag-tamper:
    backgroundColor: "{colors.signal}"
    textColor: "{colors.signal-ink}"
    rounded: "{rounded.tag}"
    padding: "2px 8px"
  panel:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.panel}"
    padding: "12px 16px"
  input:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    padding: "6px 8px"
  rail:
    backgroundColor: "{colors.enamel}"
    textColor: "{colors.enamel-ink}"
    width: "232px"
    padding: "16px 12px"
  rail-item-current:
    backgroundColor: "{colors.enamel-current}"
    textColor: "{colors.signal-ink}"
    padding: "7px 8px"
  rail-count:
    backgroundColor: "{colors.signal}"
    textColor: "{colors.signal-ink}"
    rounded: "{rounded.pill}"
    padding: "1px 6px"
  next-action:
    backgroundColor: "{colors.next-wash}"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    padding: "8px 10px"
  ring-band:
    backgroundColor: "{colors.band}"
    padding: "18px 32px 14px"
  key-tag:
    backgroundColor: "{colors.signal}"
    textColor: "{colors.signal-ink}"
    padding: "7px 5px 3px"
```

## Overview

**Creative North Star: "The Locksmith's Ring"**

Warden holds the keys. Every watched project hangs as one key on a single nickel ring line, and its blade is cut from its own last 16 check runs: a healthy project is a smooth, even brass key, and a troubled one is visibly jagged. State that needs the operator hangs on the key as a signal-orange tag carrying the open-alert count; a key with no tag is quiet. Everything else on the page is the bench around the ring: dense, aligned tables and panels on a cool nickel ground, under a deep key-machine enamel rail.

The product owner pinned the form on December 15, 2026: a key ring with one key per project, each with its own tooth structure. That decision replaced the rolled direction, so no concept roll record exists for this world; the direction contract (`.impeccable/surfaces/web-index-html.md`, seed key `c83acc5a`) is the only record of it. This file records how that world landed in the shipped build, which wins where it diverges from the contract. Two divergences are deliberate and recorded here: the brass drew lighter in the build (`{colors.brass}`) than the contract's #B98A2E, and tooth depth has five steps rather than the contract's three.

The surface is for operating, not browsing. It is read in glances of a few seconds between agent sessions, so density is high (13 px body, 7 px to 12 px row padding), numbers are tabular, and colour is spent almost entirely on state and identity rather than decoration.

**Key Characteristics:**
- One ring, one key per project, sorted needs-you first, then not-passing, then by name.
- Tooth depth encodes outcome; the cap colour encodes identity only; the tag encodes need.
- Flat, tonal surfaces; depth comes from the ring band, panel borders, and fills, not shadows.
- One system type stack for UI and one mono stack for stamped values.
- Motion only for news: a tooth cuts and a tag swings when a run arrives after the key is on screen.

## Colors

A cool nickel-and-enamel workshop palette with brass for the keys, one signal orange for need, and five rubber cap colours reserved for project identity.

### Primary
- **Key-Machine Enamel** (`enamel`): the rail background, the primary button, the selected segment, the checked toggle, the active tab underline, and the determinism bar segment. It is the house colour and the frame around everything. Its two steps, **Enamel Hover** (`enamel-hover`) and **Enamel Current** (`enamel-current`), are rail hover and rail current-page fills; **Enamel Ink** (`enamel-ink`) and **Enamel Muted** (`enamel-muted`) are the rail's text and its quiet labels.

### Secondary
- **Key Brass** (`brass`): the blade of every key, the brand mark, the current-page bar in the rail, focus outlines, and the judged bar segment. **Brass Edge** (`brass-edge`) hangs the tag string. A hovered key or project row brightens its rendered blade by 10%. **Brass Wash** (`brass-wash`) highlights the current row and a linked catalog or pack entry.
- **Nickel** (`nickel`): the ring line, the key loops, a no-result tooth, the unknown-project cap, and the probed bar segment.

### Tertiary
- **Signal Orange** (`signal`): need, and nothing else. The key tag, the rail alert count, the tamper tag, the open count beside an alert, a lost heartbeat, a failed checklist mark, and new violations. **Notch Alarm** (`notch-alarm`) is the pale fill of a depth 3 or depth 4 notch so a deep cut reads as trouble even at 30 px.
- **Cap colours** (`cap-magenta`, `cap-blue`, `cap-yellow`, `cap-violet`, `cap-teal`): one rubber key cap per project, assigned by the project's position in the alphabetically sorted project list, cycling after five. A project outside the list gets **Nickel**. Caps appear on the key bow, the rail entry, and the 10 px chip beside a project name in tables.

### Neutral
- **Nickel Ground** (`ground`): the page background.
- **Ring Band** (`band`): the sticky ring strip, the big key's plate, and the colour of the notches cut into a blade and of the bow hole (the notches are holes in the brass, so they take the colour behind the key).
- **Bench Surface** (`surface`): panels, buttons, inputs, and the project list.
- **Row Hover** (`row-hover`) and **Next Wash** (`next-wash`): table-row hover and the next-action box.
- **Ink** (`ink`), **Muted** (`muted`), **Line** (`line`), **Rule** (`rule`), **Link Green** (`link`): text, secondary text and labels, control and panel borders, row dividers, and underlined links.
- **Outcome pairs** (`pass-bg` / `pass-ink`, `err-bg` / `err-ink`, `idle-bg` / `idle-ink`): the run outcome tags. They are the only red-green in the system and live inside tags, never as card fills.

### Named Rules
**The Identity-Only Cap Rule.** A cap colour says which project, never how it is doing. Don't tint a cap, a chip, or a row by health; health lives in the teeth and the tag.

**The One Signal Rule.** Signal orange means "this needs you". Use it for open alerts, tamper, lost daemon, and new violations only; never for emphasis, links, or decoration.

**The Brass Is Metal Rule.** Brass is the material of keys and the brand mark, plus the focus ring and current markers that point at them. It never becomes a text colour or a large fill.

## Typography

**Body Font:** the system UI stack (`-apple-system`, `"SF Pro Text"`, `system-ui`)
**Label/Mono Font:** the system mono stack (`ui-monospace`, `"SF Mono"`, Menlo)

**Character:** a native, instrument-panel voice: the Mac's own UI face for reading and SF Mono for anything stamped, so the dashboard sits quietly beside terminals and agent sessions. The system has no display face; it is a working UI ramp only.

### Hierarchy
- **Headline** (700, 24 px, 30 px line height, -0.01em): the page title, one per page. Alert pages use a 20 px variant inside the banner.
- **Title Large** (650, 16 px): band headings on the checks page and About sections.
- **Title** (650, 14 px): panel headings, pack and catalog entry names, project names in the project list.
- **Body** (400, 13 px, 18 px line height, tabular numerals): everything else, including table cells. Prose blocks cap at 68ch to 80ch.
- **Small** (12 px): tags, secondary meta, the repeat line under a time ("×4 since 15:43"), the legend.
- **Label** (600, 11 px, 0.05em, uppercase, Muted): table column headers, field labels, definition terms, the "Next action" label, and rail group labels. A label names the field directly below or beside it; it never sits above a heading as a decorative tagline.
- **Mono** (12 px): commit hashes, durations, rule ids, file paths, commands, and the key-tag count (700, 11 px).

### Named Rules
**The Stamped Value Rule.** Anything a machine stamped (a hash, a duration, a command, a path) is set in mono; anything a person reads as a sentence is set in the UI face. Inline code inside prose gets a 3 px-radius wash so it can be copied by eye.

**The Tabular Rule.** Body text runs `tabular-nums` everywhere, and duration and count columns align right, so numbers stack in columns.

## Layout

A two-column shell: a 232 px sticky enamel rail and a fluid main column. The main column opens with the sticky ring band (18 px top, 32 px sides), then the page at 20 px top and 32 px sides with 18 px gaps between blocks. Panels pad 12 px by 16 px; table cells pad 7 px or 8 px by 12 px. The rhythm is a 4 px and 8 px base with 12, 16, and 32 px steps; 18 px is the gutter between panels and page blocks.

On the overview, live activity and Needs you sit side by side at 1.75 to 1 above 1360 px; below it they stack and Needs you moves first. Split pages (tamper, catalogs) stack below 1080 px. Below 820 px the rail becomes a sticky top bar (brand, then nav items in one scrolling row, heartbeat at the end without its detail line), the current item moves its brass bar from the left edge to the bottom edge, the ring loses its stickiness, and the keys sit two per row at 32 px tall. Below 640 px findings collapse to one column, table cells pad 8 px horizontally, and columns marked narrow-hide drop out. Wide tables scroll inside their panel rather than squeezing.

## Elevation & Depth

The system is flat and tonal. Depth comes from three planes of neutral (ground, ring band, bench surface), 1 px Line borders on panels and controls, and 1 px Rule dividers between rows. The ring band reads as a shelf because it is darker than the ground and carries a bottom border, not because it casts a shadow.

### Shadow Vocabulary
- **Hang** (`filter: drop-shadow(0 1px 1px #0000002E)`): keys and the key tag, the objects that hang from the ring.
- **Pending bar lift** (`box-shadow: 0 -4px 12px #16201C14`): the sticky unsaved-changes pack bar, so it reads above scrolled content.
- **Toggle knob** (`box-shadow: 0 1px 2px #16201C33`): the switch knob.
- **Inset markers** (`box-shadow: inset 2px 0 0` and `inset 0 -3px 0` in brass): current-item bars in the rail and the checkout list. These are lines, not elevation.

### Named Rules
**The Flat Bench Rule.** Panels, cards, and rows never cast shadows. A shadow is allowed only on something that physically hangs or floats over scrolling content.

## Shapes

Soft, machined corners in a small graduated set: 3 px on caps, chips, and inline code; 4 px on tags; 6 px on buttons, inputs, and the next-action box; 8 px on notices and the heartbeat; 10 px on panels and the project list; 9 px pills for counts. The key itself is the system's signature silhouette: a rounded rubber bow (11 px corner) with a punched hole, a straight brass blade ending in a pointed tip, and triangular notches cut up from the blade's bottom edge. The key tag is a small card with clipped top corners and a punched hole, hung on a brass-edge string. The rail current item squares its left corners where the brass bar sits.

## Components

### Buttons
- **Shape:** gently rounded (`{rounded.control}`), 1 px Line border, weight 550.
- **Default:** Bench Surface fill, Ink text, 6 px by 12 px. Hover darkens the border to Muted.
- **Primary:** Enamel fill and border, white text; hover steps to Enamel Hover. Disabled primary turns Idle with Muted text.
- **Quiet:** 3 px by 8 px at 12 px type, used for Copy beside a next action.
- **Focus:** a 2 px brass outline offset 2 px, everywhere.

### Tags
- **Style:** 4 px radius, 2 px by 8 px, 12 px at 600. Outcome pairs: pass (green), error and block (rust), idle (grey), tamper (solid signal). A verdict tag is outlined on Bench Surface.

### Cards / Containers
- **Corner Style:** `{rounded.panel}`.
- **Background:** Bench Surface on Nickel Ground.
- **Shadow Strategy:** none (see The Flat Bench Rule).
- **Border:** 1 px Line, with a Rule divider under the panel head.
- **Internal Padding:** 12 px by 16 px; the panel head pairs a 14 px title with a muted aside on the right.

### Inputs / Fields
- **Style:** Bench Surface, 1 px Line, 6 px radius, 13 px UI type, under an 11 px uppercase label.
- **Focus:** the shared brass outline.
- **Segmented control:** joined buttons in a 7 px-radius frame; the pressed segment fills with Enamel.
- **Toggle:** a 30 by 18 px switch, Line when off and Enamel when on.

### Navigation
- **Rail:** enamel, 232 px. Items pad 7 px by 8 px at weight 500; hover fills Enamel Hover; the current page fills Enamel Current with a 2 px brass bar on its left edge. Project entries lead with their cap and end with a signal pill when alerts are open. Settings, catalogs, and About sit quieter at the foot above the heartbeat (a green dot that turns signal orange when the daemon stops answering).
- **Tabs:** muted 550-weight links; the current tab is Enamel with a 2 px Enamel underline.
- **Mobile:** the rail becomes a scrolling top bar; see Layout.

### Next action
Every finding ends in a next action: a Next Wash box with a 6 px radius, an uppercase "Next action" label, the text with commands and paths set in mono, and a quiet Copy button. A detected command stays whole as one code span.

### The Key (signature)
- **Construction:** an SVG that places Blender renders of the bow (enamel in the project's cap colour, set in a brass bezel with a collar) and the brushed brass blade, then cuts one SVG notch per run for the last 16 runs, newest at the bow. The ring's rod and each key's link are Blender renders too. `scripts/render-keys.py` renders all of them into `web/app/views/art.js`; re-run it after changing a cap colour or the brass.
- **Tooth depth by outcome:** no result 0 (a 2 px nub filled Nickel), pass or no changes 1, findings or failure 2, error 3, open alert or tamper 4. Each step cuts 5 px deeper. Depths 3 and 4 fill Notch Alarm.
- **Sizes:** 58 px tall on the ring, 30 px on the compact ring, 32 px on the phone ring, 34 px in the project list, 64 px on the project page plate.
- **Hover:** the blade lights to Brass Lit and the name underlines.
- **Each notch** carries a title with outcome, trigger, and time.

### The Ring and the Key Tag (signature)
- **Ring:** a sticky band with a 3 px Nickel line across the top; each key hangs from it on a 2 px Nickel loop. Keys sort needs-you first.
- **Tag:** shown only when a project has open alerts or unwired setup. A signal card with the count in 11 px bold mono, hung on a brass-edge string.
- **Motion:** a tooth for a run that arrives after the key mounted cuts in (scale from 0, 0.7 s), the other teeth step along (0.6 s), and the tag swings to rest (1.2 s). All use `cubic-bezier(.16, 1, .3, 1)`. Runs already present at mount never animate. Under `prefers-reduced-motion: reduce`, every animation and transition stops.

## Do's and Don'ts

### Do:
- **Do** put every project on the one ring as a key, with depth by outcome as above, before adding any other per-project summary.
- **Do** assign cap colours through the shared sorted-list assignment so a project keeps its colour on the ring, the rail, and every table chip.
- **Do** end every finding, alert, and problem with a next action and a Copy button.
- **Do** keep tables dense and aligned: 11 px uppercase headers, 7 px by 12 px cells, right-aligned mono durations.
- **Do** animate only arrivals after mount, and honour reduced motion.
- **Do** use the 2 px brass outline for every focus state.

### Don't:
- **Don't** build a grid of identical health cards with green and red badges; that is the category default this world replaced.
- **Don't** use a cap colour to signal health, and don't use signal orange for anything but need.
- **Don't** add shadows to panels, cards, or rows.
- **Don't** animate on page load or on re-render; a key that is already cut stays still.
- **Don't** set prose in mono or machine-stamped values in the UI face.
