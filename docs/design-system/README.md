# Design System: Warden dashboard

[Product](product/README.md) · [Dashboard direction](dashboard/README.md)

```yaml
name: Warden dashboard
description: The Warden daemon's face, a janitor's key loop where every watched project is a key cut from its own check runs.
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
  next-action:
    backgroundColor: "{colors.next-wash}"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    padding: "8px 10px"
  ring-band:
    backgroundColor: "{colors.band}"
    height: "190px"
  key-tag:
    backgroundColor: "{colors.signal}"
    textColor: "{colors.signal-ink}"
    padding: "8px 6px 4px"
```

## Overview

**Creative North Star: "The Locksmith's Ring"**

Warden holds the keys. Every watched project hangs as one key on a nickel janitor's loop that drops in from the top of the page, and its blade is cut from its own last 16 check runs: a healthy project is a smooth, even brass key, and a troubled one is visibly jagged. The key's label plate carries the project's name and last result. State that needs the operator sits on the key as a signal-orange tag carrying the open-alert count; a key with no tag is quiet. Everything else on the page is the bench around the ring: dense, aligned tables and panels on a cool nickel ground, under a deep key-machine enamel rail.

The product owner pinned the form on December 15, 2026: a key ring with one key per project, each with its own tooth structure. That decision replaced the rolled direction, so no concept roll record exists for this world; the direction contract (`.impeccable/surfaces/web-index-html.md`, seed key `c83acc5a`) is the only record of it. This file records how that world landed in the shipped build, which wins where it diverges from the contract. Two divergences are deliberate and recorded here: the brass drew lighter in the build (`{colors.brass}`) than the contract's #B98A2E, and tooth depth has five steps rather than the contract's three.

On December 28, 2026, the product owner replaced the straight ring line and sideways keys with the loop: keys hang vertically and stay small, the page hides the lower half of each blade, and a splash opens the dashboard.

The surface is for operating, not browsing. It is read in glances of a few seconds between agent sessions, so density is high (13 px body, 7 px to 12 px row padding), numbers are tabular, and colour is spent almost entirely on state and identity rather than decoration.

**Key Characteristics:**
- One ring, one key per project, sorted needs-you first, then not-passing, then by name.
- Tooth depth encodes outcome; the cap colour encodes identity only; the tag encodes need.
- Flat, tonal surfaces; depth comes from the ring band, panel borders, and fills, not shadows.
- One system type stack for UI and one mono stack for stamped values.
- Motion for news and touch: a tooth cuts and its key swings when a run arrives, and the pointer brushes the keys. The splash is the one motion on load.

## Colors

A cool nickel-and-enamel workshop palette with brass for the keys, one signal orange for need, and five rubber cap colours reserved for project identity.

### Primary
- **Key-Machine Enamel** (`enamel`): the rail background, the primary button, the selected segment, the checked toggle, the active tab underline, and the determinism bar segment. It is the house colour and the frame around everything. Its two steps, **Enamel Hover** (`enamel-hover`) and **Enamel Current** (`enamel-current`), are rail hover and rail current-page fills; **Enamel Ink** (`enamel-ink`) and **Enamel Muted** (`enamel-muted`) are the rail's text and its quiet labels.

### Secondary
- **Key Brass** (`brass`): the blade of every key, the brand mark, the current-page bar in the rail, focus outlines, and the judged bar segment. **Brass Edge** (`brass-edge`) is reserved for brass outlines. A hovered key or project row brightens its rendered blade by 10%. **Brass Wash** (`brass-wash`) highlights the current row and a linked catalog or pack entry.
- **Nickel** (`nickel`): the key loop, the unknown-project cap, and the probed bar segment.

### Tertiary
- **Signal Orange** (`signal`): need, and nothing else. The key tag, the tamper tag, the open count beside an alert, a lost heartbeat, a failed checklist mark, and new violations.
- **Cap colours** (`cap-magenta`, `cap-blue`, `cap-yellow`, `cap-violet`, `cap-teal`): one rubber key cap per project, assigned by the project's position in the alphabetically sorted project list, cycling after five. A project outside the list gets **Nickel**. Caps appear on the key bow and the 10 px chip beside a project name in tables.

### Neutral
- **Nickel Ground** (`ground`): the page background.
- **Ring Band** (`band`): the sticky ring strip, and the big key's plate. Notches and the bow hole are real holes, so whatever is behind the key shows through.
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

A two-column shell: a 232 px sticky enamel rail and a fluid main column. The main column opens with the sticky ring band (190 px on the overview, 96 px on every other page), then the page at 20 px top and 32 px sides with 18 px gaps between blocks. Panels pad 12 px by 16 px; table cells pad 7 px or 8 px by 12 px. The rhythm is a 4 px and 8 px base with 12, 16, and 32 px steps; 18 px is the gutter between panels and page blocks.

On the overview, live activity and Needs you sit side by side at 1.75 to 1 above 1360 px; below it they stack and Needs you moves first. Split pages (tamper, catalogs) stack below 1080 px. Below 820 px the rail becomes a sticky top bar (brand, Ring, Projects, and a menu icon that opens every other page and the heartbeat), the current item moves its brass bar from the left edge to the bottom edge, the ring loses its stickiness, and the loop and its keys draw at 70% in a 138 px band. Below 640 px findings collapse to one column, table cells pad 8 px horizontally, and columns marked narrow-hide drop out. Wide tables scroll inside their panel rather than squeezing.

## Elevation & Depth

The system is flat and tonal. Depth comes from three planes of neutral (ground, ring band, bench surface), 1 px Line borders on panels and controls, and 1 px Rule dividers between rows. The ring band reads as a shelf because it is darker than the ground and carries a bottom border, not because it casts a shadow.

### Shadow Vocabulary
- **Hang** (`filter: drop-shadow(0 6px 5px #16201C3D)`): keys, which hang in front of the band. The loop casts a lighter one.
- **Page edge** (`box-shadow: inset 0 -14px 14px -10px #16201C4D`): the foot of the ring band, where the keys pass behind the page.
- **Pending bar lift** (`box-shadow: 0 -4px 12px #16201C14`): the sticky unsaved-changes pack bar, so it reads above scrolled content.
- **Toggle knob** (`box-shadow: 0 1px 2px #16201C33`): the switch knob.
- **Inset markers** (`box-shadow: inset 2px 0 0` and `inset 0 -3px 0` in brass): current-item bars in the rail and the checkout list. These are lines, not elevation.

### Named Rules
**The Flat Bench Rule.** Panels, cards, and rows never cast shadows. A shadow is allowed only on something that physically hangs or floats over scrolling content.

## Shapes

Soft, machined corners in a small graduated set: 3 px on caps, chips, and inline code; 4 px on tags; 6 px on buttons, inputs, and the next-action box; 8 px on notices and the heartbeat; 10 px on panels and the project list; 9 px pills for counts. The key itself is the system's signature silhouette: a rounded rubber bow in a brass rim with a punched hole, a pale label plate, a straight brass blade ending in a blunt tip, and flat-bottomed cuts along the blade's right edge. The key tag is a small card with clipped top corners on the bow's shoulder. The rail current item squares its left corners where the brass bar sits.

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
- **Rail:** enamel, 232 px. Items pad 7 px by 8 px at weight 500; hover fills Enamel Hover; the current page fills Enamel Current with a 2 px brass bar on its left edge. The rail lists pages, never projects: the keys are the project list, on every page and at every width. Ryan, December 28, 2026: "There's no need to have all the projects across the top if we already have the keys". Settings, catalogs, and About sit quieter at the foot above the heartbeat (a green dot that turns signal orange when the daemon stops answering).
- **Tabs:** muted 550-weight links; the current tab is Enamel with a 2 px Enamel underline.
- **Mobile:** the rail becomes a top bar with only the everyday pages, Ring and Projects. Tamper, Determinism, Settings, the catalogs, About, and the heartbeat wait behind the menu icon, in a popover that closes on a pick, an outside tap, or Escape. The icon takes the brass bar while one of its pages is open. Nothing urgent hides there: open alerts show on the keys and in Needs you, and a lost daemon shows its own banner. Ryan, December 29, 2026: "some of the stuff across the top doesn't need to be there, and it's things you only look at occasionally", and "It doesn't need to be like a more button. It can be like a menu".

### Next action
Every finding ends in a next action: a Next Wash box with a 6 px radius, an uppercase "Next action" label, the text with commands and paths set in mono, and a quiet Copy button. A detected command stays whole as one code span.

### The Key (signature)
- **Construction:** an SVG that places Blender renders of the bow (a rubber cap in the project's colour, set in a brass rim with a collar) and the brushed brass blade, then masks one cut per run for the last 16 runs, newest at the bow. `scripts/render-keys.py` renders them, and the splash's peg, into `web/app/views/art.js`; re-run it after changing a cap colour or the brass.
- **Cut depth by outcome:** no result 1.5 px, pass or no changes 4.5 px, findings or failure 10 px, error 16 px, open alert or tamper 22 px, in a 36 px blade.
- **Hanging key:** 96 px wide on the loop, with a label plate: the project name in up to three lines, then the last result and its time in the outcome's ink ("Error 20:48"). The compact ring and the phone show the name only.
- **Lying key:** the same drawing turned on its side with no plate, 58 px tall in the project list and 84 px on the project page.
- **Loading:** a key whose runs have not loaded shows a full, uncut blade.
- **Hover and focus:** the blade brightens and the name underlines; focus adds the brass outline around the bow. The key never leaves the band. Ryan, December 28, 2026, on an earlier version that drew the whole key over the page: "That just looks weird".
- **Each cut** carries a title with outcome, trigger, and time.

### The Loop and the Key Tag (signature)
- **Loop:** the bottom arc of a nickel hoop that leaves through the top of a sticky band. `web/app/views/loop.js` places the keys along it, lowest in the middle, each leaning slightly away from the centre. The loop is drawn behind the keys and again over the left rim of each hole, so it passes through them. Keys sort needs-you first.
- **Crowding:** the loop widens by 112 px for each key until it fills the page; after that, keys overlap as they do on a real ring, needs-you keys in front. The key under the pointer or focus comes to the front, whole and readable, inside the band. Each key answers to the sliver of it that shows, so sliding along the ring brings up every key in turn, even at 30 keys. On a project's own page its key stays in front with its name underlined. The wire is drawn only through holes that show.
- **Tag:** shown only when a project has open alerts or unwired setup: a signal card with the count in 11 px bold mono on the bow's right shoulder.
- **Swing:** each key is a damped pendulum about its hole (`web/app/store/pendulum.js`), stepped only while something moves. The pointer pushes a key by how far it travels and how low on the key it touches; neighbours knock into each other, and the loop sways under their weight and carries the rest.
- **Motion:** when a run arrives, its cut opens (0.7 s), the other cuts step along (0.6 s), and the key swings. Runs already present at mount never animate. Under `prefers-reduced-motion: reduce`, every animation and transition stops.

### The Splash
- **One move:** the dashboard's own loop, with the real project keys, drops onto a brass peg (0.42 s), hangs for a beat (0.6 s), then slides up into the band (1 s) while the page rises over the lower half of the keys and the rail slides in. There is no second loop and no cut. Ryan, December 28, 2026: "it just naturally moves in".
- **One wall:** the splash is the ring band grown to the whole window, so the background behind the keys never changes colour. The enamel green stays on the rail.
- **How:** `web/app/store/scene.js` turns seconds into a drop and a docked share from 0 to 1. That share sets the loop's shape in `web/app/views/loop.js`, the band's height, and the rail's offset. The keys swing through `pendulum.js` during the slide. From 0.35 s before the end the swing is damped harder, so the keys are at rest about a second after they arrive and nothing keeps animating.
- **When:** the first time a tab opens the ring. The peg waits on the wall until the daemon answers. Reloads, links to other pages, and reduced motion open at once. A click or any key skips to the slide.

## Do's and Don'ts

### Do:
- **Do** put every project on the one ring as a key, with depth by outcome as above, before adding any other per-project summary.
- **Do** assign cap colours through the shared sorted-list assignment so a project keeps its colour on the ring and every table chip.
- **Do** end every finding, alert, and problem with a next action and a Copy button.
- **Do** keep tables dense and aligned: 11 px uppercase headers, 7 px by 12 px cells, right-aligned mono durations.
- **Do** animate only arrivals after mount, and honour reduced motion.
- **Do** use the 2 px brass outline for every focus state.

### Don't:
- **Don't** build a grid of identical health cards with green and red badges; that is the category default this world replaced.
- **Don't** use a cap colour to signal health, and don't use signal orange for anything but need.
- **Don't** add shadows to panels, cards, or rows.
- **Don't** draw a key over the page, on hover or otherwise.
- **Don't** animate on page load or on re-render, apart from the splash; a key that is already cut stays still.
- **Don't** set prose in mono or machine-stamped values in the UI face.
