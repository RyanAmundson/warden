# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Stack

The dashboard is a React app. One client store holds the daemon's data in
Angular signals, and RxJS observables feed it from the daemon's event stream.
Views read the store through bridge hooks, following Warden's own
`declarative-ui` and `signals` packs. Rolldown builds it into `web-dist/app.js`. The daemon serves it on
`http://localhost:7419`.

## Users

Ryan, the one operator, who runs many coding agents in parallel across several
repositories on one Mac. He opens the dashboard beside his agent sessions to see
whether the projects Warden watches are healthy, and returns to it often for a
few seconds at a time.

## Product Purpose

Warden is a guardrail compiler. It turns a project's records in `.warden/` into
checks that run at each edit, commit, and boundary, and a per-machine daemon
watches the enrolled projects. The dashboard is the daemon's face: it shows the
status of every watched project at a glance, shows check activity as it
happens, and holds the policy settings for each project.

Success: in one glance, Ryan knows which projects are healthy, which need him,
and what is running right now.

## Positioning

Warden never blocks. Every check, alert, and hook reports its finding and lets
the work continue. The dashboard is therefore the place where findings become
visible; nothing else stops an agent. It shows evidence and the next action
for each finding, not a gate.

## Operating Context

- The dashboard runs beside agent sessions and terminals, on the same Mac.
- Checks run at three tiers: edit, commit, and boundary. Each run records its
  trigger, tier, outcome, duration, commit, and the next action.
- The daemon sends a heartbeat every 10 seconds and reports itself stale after
  30 seconds. A lost daemon is a real, common state.
- Projects are either enforced checkouts or audit-only enrollments that Warden
  checks from a remote ref.
- Alerts include tamper alerts such as unchecked commits after a rebase.

## Capabilities and Constraints

- Current pages: overview, projects, project status, project checks, runs, run
  receipt, failures, violations, rule strength, packs and policy, pack catalog,
  rule catalog, determinism, tamper, configuration, and about.
- Policy configuration (packs, rule settings, signing, activation) happens
  rarely, usually once per project. It is present but not the focus.
- Realistic ranges today: 4 projects, about 27 open alerts across them, up to
  100 runs listed per project.
- The dashboard never offers an action that blocks work or rewrites Git
  history.

## Brand Commitments

The name is Warden. Ryan replaced the previous visual identity (navy and gold,
Archivo and JetBrains Mono) on December 15, 2026; it carries no commitment.

## Evidence on Hand

Real data from the running daemon's API (`/api/health`, `/api/projects`,
`/api/runs`, `/api/project-alerts`, and the rest under `/api/`). No customers,
testimonials, or metrics beyond what the daemon reports.

## Product Principles

1. Status first: the healthy, needs-attention, and running state of every
   project reads in one glance.
2. Live by default: data arrives as it happens, and the UI never blanks while
   it waits.
3. Every finding carries its evidence and its next action.
4. Report, never block: no control implies that Warden stops work.
5. Configuration is quiet: available when needed, out of the way otherwise.
