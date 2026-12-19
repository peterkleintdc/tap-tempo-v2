# Changelog

All notable changes to this project are documented here.
Format inspired by [Keep a Changelog](https://keepachangelog.com/); the
project uses [SemVer](https://semver.org/). Series/measurement data is
intentionally never persisted; only Settings are.

## [Unreleased]

- Added the approved TapTempo 08A artwork to the startup screen, favicon,
  install icons, and bottom branding.
- Added About TapTempo with release information, library licenses, and
  GitHub feedback links, plus bug and feature issue forms.

## [0.7.1] — 2026-12-19

### Fixed

- **Chrome on Android: tapping the metronome stage after editing the BPM
  re-opens the numeric keyboard instead of registering the tap.** Root
  cause: the stage surfaces preventDefault() their pointerdown (swipe
  disambiguation, double-tap-zoom suppression) — a canceled pointerdown
  has no derived mousedown, and Chrome moves focus (including the blur of
  a focused editable) only on mousedown. An edit committed via Enter/Go
  therefore STAYED focused after the keyboard was dismissed with Back,
  and the next stage tap resurfaced the hidden keyboard for the still
  focused field. Fixed in two places (behavior unchanged on desktop and
  for pedals): the input is released as soon as Enter/Go commits
  (change → blur), and a deliberate tap on either gesture surface
  (metronome stage / tap zone) releases a focused editor first — blur
  fires any pending change, so an in-progress edit is committed, not
  discarded, before the tap registers. New pure helper `js/input.js`
  (`releaseEditorFocus`) + `tests/input-focus.test.js`; nothing else
  touched (tap math, ±/start/stop, pedal mappings, onboarding content
  unchanged).

## [0.7.0] — 2026-12-19

### Added

- **Interactive introduction (branch `interactive-onboarding`)**:
  a teaching-by-doing guided tour in four chapters — *Tap: measure and
  compare* (tap, stabilise, series lock, list + graph, second series,
  Reset all), *Auto (mic)* (user-started only, reading, tap-guidance,
  pedal roles), *The metronome* (navigate, set tempo, start, the
  stop→tap→start stage loop) and *Back to Tap with the reference BPM*.
  - **Driver.js 1.14.0 (MIT)**, pinned to jsDelivr and lazy-loaded
    (deterministic dynamic import + stylesheet) exactly like
    `realtime-bpm-analyzer` — the app pays nothing until the tour runs;
    the popover/overlay is themed to the app (dark, translucent,
    green accent ring).
  - First launch shows a **welcome dialog** (`tap-tempo-v2:onboarding:v1`
    versioned key): *Start* / *Not now* (returns next start, nothing
    stored) / *Don't show again*. Completed tours never auto-show again;
    Settings → Help re-activates everything.
  - **Teaches with the app's real functions**: interactive steps carry a
    "Your task" line and complete IN PLACE on existing app events
    (valid taps, locked series, auto readings, view changes, metronome
    start/stop) — green ✓ + confirmation, then the user presses Next
    themselves (no automatic transitions, no tour timers at all). Every
    step keeps Next/Back/Close with Next as the primary button,
    "Step X of 20" progress (total never hardcoded) and a discreet
    Skip-chapter link, so no step can ever trap the user. The tour never
    starts the mic or the metronome for the user and disables Driver's
    own arrow-key control (the bound pedal keys must keep driving THE
    APP). Metronome/return chapters free the whole page from the overlay
    (per-step `allowPageInteraction`): tabs, swipes, BPM row, ▶/■ and
    pedal targets stay tappable mid-tour.
  - **Data isolation**: pre-tour series / auto graph points / metronome
    tempo / pedal role are snapshotted and restored on every exit; the
    tour's own measurements are discarded; a user-initiated Reset all
    during the tour is honoured (the tour never resurrects data the user
    erased). Quitting stops Auto + releases the mic, stops the
    metronome, restores the pedal role (unless "Keep this change") and
    clears every tour timer.
  - **Settings → Help & Introduction**: full tour, four chapter entries,
    the auto-show toggle and a reserved (disabled) "rehearsal room
    video" slot for the future.
- **`tempo.js` → `setSeries()`**: restore a `getState()` series snapshot
  (the mechanism behind the tour's data isolation; pure + tested).
- Tests: +35 (112 total) — onboarding storage parsing/auto-show rule,
  tour script + chapter-table sanity incl. the task/done contract,
  `planRestore()`, `setSeries()` restore semantics, and 18 headless
  tour-machine scenarios (completion in place — never auto-advance —
  entry evaluation, Back keeps the ✓, skip link, chapter duties,
  keep-pedal, quit/finish cleanup, stray events) run with a fake-driver
  test seam. Also fixed: the harness now never lets a test rejection
  escape past its bookkeeping (it used to crash the whole Node run).

### Fixed

- **The tour's Next/Back buttons vanished on every step** (Android
  report: only "Skip chapter" + the counter remained). In driver.js
  1.14.0 the popover's `footerButtons` IS the navigation container — it
  holds the built-in Back/Next buttons — and the custom-popover
  decorator wiped its children on every render. Custom buttons are now
  appended and deduplicated by a tag instead of ever touching the
  built-ins. The headless shim models the real ownership (built-in
  buttons inside the container, click → advance) and a full tour
  click-walk regression test now pins the contract: Next/Back rendered
  and functional on every step, Next works before and after a task
  completes, the ✓ survives walking away and back, the nav container
  wraps on 320 px phones.
- **The metronome chapter blocked user navigation** (Android report: no
  tab taps, no swipes reached the app). Driver dims every page element
  except the highlighted one unless the step opt ins — the metronome and
  return chapters now run with per-step `allowPageInteraction`, which
  toggles `body.driver-page-interactive`: the overlay paths become
  click-through and the whole page stays tappable (tabs, swipes, BPM
  row, ▶/■, pedal targets), restored automatically on every step change
  and on cleanup. "Step X of N" totals are derived, never hardcoded.
- **Chapter 4 never demonstrated the reference handoff** — it is now
  two interactive steps: *return to Tap* (stop the click; tab / swipe /
  context pedal all carry the metronome BPM over as the reference — the
  gate only accepts the app's real handoff result: mode Tap, click
  stopped, reference present) and *compare with the reference* (a new
  locked series with a deviation completes it; Ref:, measured BPM and
  the ±deviation are the app's own displayed values — nothing
  simulated). The final bubble now mentions the tempo transfer.
  20 steps total (+3 tour scenarios, +3 pure — 122 tests green).

### Changed

- `tests/harness.js`: `test()` accepts async bodies (ordered, awaited by
  the new tour suite); `report()` falls back to the console when no
  `#results` element exists so headless suites can surface failures.
- `package.json` test script runs all four suites.

## [0.6.0] — 2026-12-19

### Added

- **Letter-row defaults + Toggle Auto key** (branch `keyboard-controls`,
  continued): **A** = Toggle Auto (mic start/stop, same logic as the 🎤
  button, no view change, never STARTS while the metronome clicks),
  **R** = Reset all (the full reset — auto + mic + metronome + series —
  from BOTH views), **F** = full screen, **G** = show/hide graph.
- **Right pedal behavior in Tap/Auto** (Settings + one-tap switch---
  stored in its own `pedalbehavior:v1` key): *Tap tempo* (default) or
  *Toggle Auto-BPM*. In auto mode the right pedal — and only in this
  view — toggles Auto: mic opens/closes, latest readings kept on stop,
  and a press NEVER both taps and toggles.
- **Pedal indicator** in the auto bar: `↓ TAP` (blue) / `↓ AUTO`
  (green) — shows the pedal's ACTUAL bound key (rebind to Space →
  `SPACE TAP`; unbound → `NO KEY · TAP`) and the CONFIGURED role (AUTO
  stays lit even when the mic is off). A real button: clicking it flips
  the role, saved immediately, with a brief pop animation and a dialog-
  synced Settings row. Hidden in Metronome view (the pedal always
  taps/stops there).
- **keys:v2 + migration**: the binding store moves from keys:v1 to v2.
  Migration keeps every custom binding verbatim, respects explicit
  unbindings of the primary actions, and fills A/R/F/G only where the
  user made no choice and the key is free — a new default never shadows
  an existing binding. Old keys:v1 file remains untouched as backup.

### Changed

- The header **Reset all** button, the **R** key and the ↑ context
  action in Tap/Auto now share ONE full-reset function (auto off +
  mic released + metronome stopped + everything wiped).
- Tests: 7 new (77 total) — v2 defaults, one-time v1 migration
  (customs kept, explicit clears respected, no shadowing), pedal
  behavior parsing, short key labels.

## [0.5.0] — 2026-12-19

### Changed

- **Remappable keyboard & pedal control** (branch `keyboard-controls`),
  two BT pedals first: ↓ = right pedal (**Tap / Stop**), ↑ = left pedal
  (**Context action**), ← / → = **previous / next view**. Defaults:
  - Tap/Auto: ↓ taps (existing series logic), ↑ = **Reset all + stops
    auto and releases the mic**.
  - Metronome (stopped): ↓ = tap-to-set (from the 3rd tap, metronome
    stays stopped), ↑ = **start** on the current BPM.
  - Metronome (playing): ↓ = **stop + that press becomes tap 1 of a new
    series** (the core pedal loop: stop → tap new tempo → ↑ restarts the
    click on it), ↑ = stop & **return to Tap/Auto** with the metronome
    BPM as the reference.
  - ← / → navigate like the mode swipes, **never starting or stopping
    the metronome** (`setMode(..., { navigation: true })`); auto-repeat
    is ignored for every bound action; bound keys never scroll the page.
- **Settings → Keyboard & Pedals**: 7 rebindable actions (the four above
  plus voluntary **Reset all**, **Full screen**, **Show / hide graph**,
  unbound by default). Change captures the next keypress (Esc cancels),
  Clear removes, Reset keys restores defaults; a key already in use
  shows a **Replace?** warning so one key never drives two actions.
  Applied on Save, persisted under a third versioned key
  (`tap-tempo-v2:keys:v1`), matched by `KeyboardEvent.code`.
- **Keyboard ±1 BPM nudges are gone** by default (the arrows are the
  pedals now) — use the −/+ buttons or the number input.
- Swipes, tabs, on-screen buttons, Auto-BPM, metronome audio, graphs and
  the auto-bpm-test page are unchanged.

### Added

- **`js/keys.js`**: action ids + default table + `createKeyRouter()`
  (code→action dispatch, unit-tested with fake key events, incl.
  repeat-suppression and live rebinding) and `dispatch()` for a future
  native Android/iOS shell's non-keyboard controllers. `parseKeysSettings()`
  / `loadKeysSettings()` / `saveKeysSettings()` live in settings.js per
  convention.
- Tests: 6 new (70 total) — key mapping parsing, router dispatch,
  binding-conflict lookup, code formatting.

## [0.4.0] — 2026-12-19

### Added

- **Auto (mic) tempo** in the main app, integrated with tapping and the
  metronome (branch `auto-integration`, built on the validated
  `auto-bpm-test` setup):
  - **`js/autoBpm.js`** — the ONLY module that knows the analysis library
    (realtime-bpm-analyzer**@6.3.1 pinned** from jsDelivr, same mode-A/B
    setup: `liveInput`, echoCancellation/noiseSuppression/autoGainControl
    off, AudioContext created+resumed inside the gesture, mic never
    routed to the destination). Small contract for a future native
    engine: `start()` / `stop()` / `isRunning()` + `reading` (bpm,
    bpmExact, confidence, candidates), `locked`, `status`
    (listening/settling/locked/off) and `error` (understandable English
    per kind: permission, no mic, mic busy, CDN, insecure context, weak
    signal) events. `stop()` releases the mic completely (all tracks
    stopped + context closed).
  - **Auto bar** under the header (both modes + immersive, outside all
    tap/swipe surfaces): 🎤 **Auto / Stop auto** toggle, status chip with
    confidence in %, discreet **“½ via tap”**-style chip, and on
    iOS/iPadOS a note that auto may read a few percent high (known
    WebKit issue).
  - **Tap guides the shown value**: fresh taps (the same series-timeout
    window) steer the displayed auto tempo to the nearest of the
    library's candidates AND the derived ×½ / ×2 / ×⅔ / ×1½ values
    (auto hears 120, you tap ~60 → shows 60, “½ via tap”). Without
    fresh taps the library's main value shows unchanged.
  - **Auto → metronome**: Left Arrow (or ▶) while stopped preloads the
    metronome with the current auto tempo (same rounding/clamping as a
    tap tempo); no auto value → previous behavior. **Any metronome start
    stops auto** and releases the mic; auto never restarts itself.
  - **Graph**: auto readings as their own blue line (hollow = tap-guided
    choices) in the same plot as tap series, with a color legend in the
    history bar; live/pulsing last point and the enlarged dialog behave
    exactly like the tap line. Green/yellow/red tap verdicts and the
    settings thresholds unchanged.
- **Pure + tested**: `pickAutoBpm()` (candidate/derived-multiple choice,
  label ratios, tie keeps the library's value) and `freshTapBpm()` in
  `js/mode.js`; 9 new tests (64 total).

### Changed

- README: Auto BPM section, pedal table (Left Arrow start now mentions
  the auto tempo), test-page section notes it validated the app's setup.
- AGENTS.md: autoBpm module, auto data-flow, mic/CDN conventions.
- `js/graph.js` `drawGraph()` takes an optional auto layer; `js/ui.js`
  `render()`/`drawGraphs()` take an optional auto snapshot (tap-only
  path unchanged when absent).

## [0.3.0] — 2026-12-18

### Added

- **Swipe to switch modes**: horizontal swipe on either main surface —
  finger left → Metronome, finger right → Tap (Metronome is the "right
  page"). Screen taps now dispatch on release but keep their pointerdown
  timestamp, so tempo timing is unaffected (pedal/keyboard taps remain
  immediate).
- **Metronome mode** (header tabs: Tap | Metronome) sharing one tempo
  notion:
  - Tap → Metronome loads the measured reference BPM (else the last
    metronome tempo, else 120) — `metronomeBpmOnSwitch` (tested).
  - Metronome → Tap resets the series and seeds the metronome BPM as the
    reference (series 1) via the new `engine.setReference()` — later
    taps are measured against the clicked tempo (tested).
  - Pedal/keys per mode: Right Arrow = tap-to-set (rolling last-8 +
    outlier filter, applies from the 3rd tap, live while playing), Left
    Arrow = start, or stop-and-return-to-Tap while playing, Up/Down =
    ±1 BPM (auto-repeat).
- **Metronome engine + visuals**: lookahead scheduler on the Web Audio
  clock (25 ms loop, 0.12 s window; 2 s when hidden) — never
  setInterval-timed beats; synthesized oscillator clicks (beat 1
  accented); AudioContext unlocked on first gesture with a hint when
  blocked; fullscreen flash synced to the audio clock via rAF (beat 1
  red, beats 2–4 white, dots indicator, prefers-reduced-motion honored);
  visual modes behind a registerable interface.
- **Metronome controls**: tap-to-set surface, ▶/■ start/stop, number
  input, −/+ buttons with long-press repeat (30–200 BPM clamped),
  volume slider + mute (mute = visual only). BPM, volume and mute
  persist under a separate versioned localStorage key.
- **Tests**: shared harness; 23 new metronome-suite tests (55 total):
  clamping, both mode handoffs, tap roll (apply-after-3, outliers,
  expiry), beat-clock math (spacing, bar wrap, live tempo change with a
  running stream, restart semantics), `parseMetronomeSettings`.

### Changed

- AGENTS.md: architecture map with the new modules and both data-flow
  paths, audio-timing conventions, per-edge audio notes, and a
  "Future: setlists" design section (documented only, not implemented).
- README: per-mode pedal/keys table, metronome usage + iOS Silent mode
  audio note.

## [0.2.0] — 2026-12-18

### Added

- **Full-screen (immersive) mode**: the ⛶ header button hides everything
  but the tap zone, and on phones it engages **automatically when
  Landscape** is detected (tablets keep the two-column layout). Floating
  ⛶ Exit chip, Esc or rotating back restores the chrome. The ⛶ button
  additionally requests **native browser fullscreen** (URL bar and all)
  where the platform supports it — Android, desktop, iPad Safari 16.4+;
  on iPhone that API does not exist (Apple restriction), so read
  "Real fullscreen on iOS" in the README.
- **Installable web app**: web app manifest + bundled PNG icons +
  apple-touch-icon — "Add to Home Screen" (iOS) / "Install app" (Android)
  launches the app with **no browser UI at all**.
- **The graph always stays visible**: the series list got its own internal
  scroll (snapping to top when a new series locks), so adding series no
  longer scrolls the graph away; the graph grows in the landscape layout.

- **Expandable graph**: tap the graph itself or the new **⤢ Enlarge**
  button to open a near-fullscreen view with size-scaled labels, dots and
  bands, readable from a distance. Closes via ✕, Esc, or a backdrop tap.
  Deliberately pedal-safe: `→` keeps tapping and `←` keeps resetting while
  it is open, the graph keeps updating live, and interacting with the
  graph or its buttons never registers as a tempo tap.
- **Live last point in the graph**: while a series is in progress its
  current live BPM appears as a provisional last point — hollow, pulsing,
  tinted by the current verdict — connected by a dashed segment. It
  becomes a normal solid point (and reflows nothing) when the series
  locks. Pulse animation runs only while tapping (self-stopping
  requestAnimationFrame loop; only canvases repaint, not the DOM).

### Changed

- `graph.js` now draws both canvases (in-page + enlarged dialog) and
  scales fonts, line widths, dots and margins with canvas size.
- Engine state exposes `liveDeviation` (engine rounds it exactly like the
  display) so UI and graph share one source of truth; covered by tests
  (29 total).

### Fixed

- The enlarged-graph dialog rendered in-flow when CLOSED (an author
  `display: flex` overrode the UA's hidden-dialog rule), covering the UI
  with an empty panel and a ✕ Close button. Closed dialogs are now
  explicitly `display: none`.
- Mode-switch swipes never fired on touch devices: the browser claimed
  the horizontal pan under `touch-action: manipulation` and cancelled the
  pointer mid-gesture (`pointercancel`). The gesture surfaces now own all
  touch actions (`touch-action: none`), and bindModeSwipe gained an
  explicit dead-zone verdict (tiny travel = tap candidate, vertical drag
  = ignored, ≥48 px horizontal = mode switch).

## [0.1.0] — 2026-12-18

Initial release. Complete rewrite of the v1 tap-tempo app (see
`old-reference/`, not committed).

### Added

- Tap detection on `pointerdown` (mouse/touch/pen unified) and Right Arrow
  key, with `event.timeStamp`/`performance.now()` monotonic timing,
  `e.repeat` suppression and auto-repeat-safe pedal handling; Left Arrow
  or the Reset button clears everything.
- Rolling-window live BPM (last 8 intervals) with median-based outlier
  rejection (~30%) and the safe include-everything fallback for tiny
  windows.
- Series lifecycle: automatic lock after a configurable silence timeout
  (default 3 s); first series = reference, later series show signed
  deviation in BPM.
- Verdict colors (green/yellow/red) with configurable ± BPM thresholds,
  shown as a big arrow **and** a full tap-zone background color.
- Series list (newest first) and a dependency-free `<canvas>` graph with
  the reference line and tolerance bands, DPR-aware and resize-safe.
- Settings panel (`<dialog>`): thresholds + series timeout, persisted to
  localStorage with validation/clamping; series intentionally never saved.
- Screen Wake Lock with silent fallback and re-acquire on visibility
  change; mobile-first dark UI for iPhone/iPad in portrait and landscape.
- Zero-dependency test suite for the tempo logic running in Node and the
  browser; README and AGENTS.md documentation.
