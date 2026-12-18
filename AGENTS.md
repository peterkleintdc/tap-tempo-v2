# AGENTS.md — guidance for AI agents (and humans) working on Tap Tempo v2

This is a **static, zero-dependency web app** for GitHub Pages. The rules
below exist to keep it that way while leaving room to grow (a metronome is
planned).

## The one rule above all others

**No frameworks, no build step, no npm dependencies, no TypeScript, no
bundler.** The app is plain HTML + CSS + vanilla ES modules served as-is.
If a change seems to require a build step, the change is wrong.

## Architecture

```
index.html            structure only; no logic, no inline JS/styles
styles.css            dark high-contrast theme; mobile-first + landscape media query
js/
  main.js             entry point: ALL side effects (listeners, lock timer,
                      pulse animation loop, graph dialog, immersive mode,
                      wake lock, settings dialog). Nothing here is
                      unit-tested; keep it thin — it should only route
                      input and render.
  tempo.js            PURE core: BPM math, outlier rejection, series state
                      machine. NO DOM access, ever. Timestamps are passed
                      in (monotonic ms); the UI owns the clock.
  ui.js               render: state snapshot → DOM + canvases. One
                      direction only, no listeners inside. drawGraphs() is
                      separate from render() so the pulse loop can refresh
                      canvases at 60 fps without touching the DOM.
                      initUi() grabs elements lazily (also keeps the
                      module import-safe under Node).
  graph.js            <canvas> drawing for BOTH canvases (in-page +
                      enlarged dialog), size-aware (fonts/dots scale with
                      canvas height), draws the provisional live point.
                      No libraries.
  settings.js         the ONLY localStorage user; parseSettings() is pure
                      and clamps/sanitizes (storage is untrusted input).
  wakelock.js         Screen Wake Lock wrapper; fails silently by design.
tests/
  tempo.test.js       pure-function suite; runs in Node AND browser
  tests.html          browser runner for the same file
tools/
  gen-icons.mjs       regenerates icons/*.png (pure Node, no deps) — the
                      icon "source" IS this script; run it after changes
```

Data flow (one direction, every frame):

```
input (pointerdown / ArrowRight) ─→ engine.tap(t)  ─┐
200 ms timer                 ─→ engine.tick(t)  ─┼─→ ui.render(state, settings)
settings dialog              ─→ applySettings    ─┘   └─→ ui.drawGraphs(state, settings)
pulse rAF loop (tapping only) ─→ ui.drawGraphs(state, settings, now)  [canvases only]
```

## Conventions

- **Comments explain WHY, not what.** If a comment would just restate the
  code, delete it; if a decision looks arbitrary, document the reason.
- **Timing**: tap timestamps come from `event.timeStamp`/`performance.now()`
  only (see `eventClockMs` in main.js for the epoch-vs-monotonic check).
  Never introduce `Date.now()` into the tap path — wall-clock jumps corrupt
  intervals.
- **Taps** go through `pointerdown` (never `click`); keyboard uses
  `keydown` with an `e.repeat` guard. `touch-action: manipulation` and
  `user-select: none` in CSS are part of the input contract — don't remove.
- **Two modals, two opposite keyboard rules** (both deliberate, keep the
  asymmetry):
  - Settings dialog **owns** the keys while open (arrows adjust its number
    inputs) — `settingsDialog.open` returns early in the keydown handler.
  - The enlarged-graph dialog must **NOT** own them: `openGraph()` blurs
    the Enlarge button, focuses the dialog element itself and ✕ blurs
    itself; that way pedal arrows keep tapping/resetting (per spec) and no
    isFormTarget check can swallow them. Any new control inside the graph
    dialog must preserve this.
- **Graph interaction is never a tap**: the graph, its Enlarge button and
  the ✕ all live outside `#tap-zone`; the tap handler is attached to the
  tap zone only. Keep it that way — don't "conveniently" re-point them at
  document level.
- **Fullscreen graph = `<dialog>`**, not the Fullscreen API: iPhone Safari
  has no element fullscreen. Animations (the provisional-point pulse) run
  on requestAnimationFrame, redraw canvases only (not the DOM list), and
  must be self-stopping so the app animates zero frames at rest.
- **Full-screen (immersive) mode has TWO layers**:
  1. CSS-only (same reasoning as the graph dialog: iPhone Safari has no
     element fullscreen): `body.immersive` from the ⛶ header button, and a
     pure-CSS `@media (orientation: landscape) and (max-height: 480px)`
     rule for phones-turned-landscape (tablets are excluded by the height
     cap — keep that cap if screens change). `body.chrome-in-landscape` is
     the session opt-out; Esc and the ⛶ Exit chip remove the classes.
  2. NATIVE Fullscreen API on top, where the platform has it (Android,
     desktop, iPadOS 16.4+ Safari): `toggleImmersive()` requests
     `documentElement.requestFullscreen()` behind optional chaining, with
     `fullscreenchange` listeners keeping the CSS layer in sync on
     system-level exits. Never assume it exists (iPhone Safari doesn't) and
     never call it outside a user gesture (browsers reject that). Getting UN-hiding of
     dialog-styled display:none layouts still relies on the
     `dialog:not([open]) { display: none }` guard — never delete that rule.
- **Installability is part of the iOS fullscreen story**: the manifest +
     apple-touch-icon/`apple-mobile-web-app-capable` metas make the home
     screen launch chromeless. `start_url`/`scope` in manifest.json are
     RELATIVE (project-page subpath) — keep them relative.
- **Pure/testable first**: extend `tempo.js` (not main.js) for any tempo
  math, and add tests. `node tests/tempo.test.js` must always pass.
  Derivations shown in several places (e.g. live deviation) belong in the
  engine state (`liveDeviation`) — never recompute in each consumer.
- **Settings** are untrusted: any new field must be added to
  `parseSettings()` clamping and get a `DEFAULT_SETTINGS` entry. The
  storage key ends in a version (`:v1`) — bump it on incompatible changes.
- **Series live in memory only.** Deliberate: each rehearsal starts clean.
  Don't persist them to localStorage.
- **English** everywhere (UI, comments, docs).
- All asset references are **relative paths** (`./js/main.js`) — the app is
  served from a project subpath `/<repo>/` on GitHub Pages.
- Reset button, Settings, graph and its buttons live **outside** the tap
  zone, and buttons blur themselves after click so pedal arrows never hit
  `isFormTarget()`.

## Known sharp edges

- Some browsers report `event.timeStamp` as epoch ms — `eventClockMs`
  detects and falls back. Keep that logic.
- Wake Lock: silently unsupported (Safari < 16.4, Firefox). Never surface
  an error for it; it is also absent over plain-http LAN testing (secure
  context only) — it comes back on the GitHub Pages HTTPS URL.
- The `<dialog>` panels require Safari 15.4+; that is the supported
  baseline for the whole app.
- `showModal()` auto-focuses the first focusable element: for the enlarged
  graph that would be the ✕ button and would swallow pedal arrows — that's
  why `openGraph()` focuses the dialog element explicitly and the close
  handler blurs whatever remains inside on close.
- Arrow keys while the Settings dialog is open must NOT tap (guarded in
  main.js by `settingsDialog.open` and `isFormTarget`) — preserve both
  guards when adding inputs. The enlarged graph is exempt on purpose
  (arrows must keep working there while it is open).
- Enlarged-graph canvases only draw when laid out (`drawGraph` bails on
  clientWidth < 40): the big canvas gets its first paint from
  `renderAll()` right after `showModal()`, and a ResizeObserver redraws
  both canvases on rotation/dvh changes. Keep both pieces wired.
- **Author `display` on a `<dialog>` beats the UA's closed-dialog hiding**:
  the UA hides closed dialogs with `dialog:not([open]) { display: none }`,
  but ANY author display value (flex/grid/block) overrides it, so a closed
  dialog renders in-flow as a giant empty box and wrecks the page. The
  `dialog:not([open]) { display: none }` guard in styles.css is mandatory
  — keep it whenever dialogs are styled.

## How to add the metronome (when approved)

Do NOT implement it until asked. When you do:

1. **New module `js/metronome.js`** — `createMetronome({ bpm })` with
   `start/stop/setBpm/setBpmRelative(delta)`. Sound via a tiny WebAudio
   oscillator click (created lazily on first user gesture; iOS requires
   that), blink via a DOM class toggle driven by `requestAnimationFrame` or
   audio-scheduler look-ahead — never with `setInterval`-drift-prone math.
   Keep it pure of DOM beyond the element it's handed, and unit-test its
   scheduling math (interval = `60_000 / bpm` ms).
2. **Reuse, don't fork**: tempo.js stays untouched. The metronome reads a
   BPM either from a number input or by tapping (call `computeBpm` directly
   if you need tap-to-set without series semantics).
3. **Navigation**: add a mode switch (e.g. two tabs in the header:
   Tempo / Metronome) that toggles section visibility in `main.js`; keep
   the pedal/router mapping — e.g. ArrowUp/ArrowDown adjust metronome BPM
   only while the metronome tab is active.
4. **Settings**: store metronome options under a new versioned key via the
   same parse/clamp pattern (e.g. `parseMetronomeSettings`), not inside the
   tempo settings object.
5. **Update**: this file's map, README usage section, CHANGELOG.

## Things to avoid (checklist before you commit)

- [ ] No framework, no build step, no dependencies added
- [ ] No `Date.now()` in the tap path; no `click`-based tap detection
- [ ] `tempo.js` still has zero DOM access; tests still pass
- [ ] No `innerHTML` with dynamic content (use `textContent`/`createElement`)
- [ ] No absolute paths in HTML/CSS; English only
- [ ] Series still in memory only; settings still validated
- [ ] `.gitignore` still excludes `old-reference/` (v1 source of truth for
      what NOT to copy: click-based taps, Date.now,percent-based deviations)
