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
                      pulse + beat rAF loops, graph dialog, immersive mode,
                      metronome wiring, auto (mic) wiring, wake lock,
                      settings dialog). Nothing here is unit-tested; keep it
                      thin — it should only route input and render.
  tempo.js            PURE core of Tap mode: BPM math, outlier rejection,
                      series state machine (incl. setReference() for the
                      metronome handoff). NO DOM access, ever. Timestamps
                      are passed in (monotonic ms); the UI owns the clock.
  mode.js             PURE metronome-domain logic: clampBpm (30–200),
                      metronomeBpmOnSwitch (pure handoff halves),
                      createTempoTapRoll (tap-to-set, reuses computeBpm,
                      applies from 3rd tap, expires after 3 s), plus the
                      auto display selection: pickAutoBpm (nearest of
                      candidates + ×½/×2/×⅔/×1½ when a fresh tap exists)
                      and freshTapBpm (tap freshness = series timeout).
  keys.js             Keyboard & pedal mapping, SEPARATED from the
                      actions: KEY_FUNCTIONS (8 bindable ids: ↓ tap/stop,
                      ↑ context action, ←/→ views, A toggle-auto,
                      R/F/G reset-all/fullscreen/graph), DEFAULT_KEYS,
                      V1_DEFAULT_KEYS (migration source of truth),
                      router dispatch by KeyboardEvent.code (auto-repeat
                      always ignored) + dispatch() for native shells.
                      Bindings live in settings.js keys:v2 (one-time
                      migrated from keys:v1, never shadowing user
                      bindings); the right pedal's Tap/Auto BEHAVIOR
                      ('tap'|'auto') lives in its own pedalbehavior:v1
                      key and is ALSO switchable from the in-view
                      indicator (js/main.js: updatePedalIndicator /
                      setPedalBehavior).
  autoBpm.js          Auto (mic) engine — the ONLY module that knows the
                      analysis library (realtime-bpm-analyzer, PINNED
                      6.3.1 via jsDelivr CDN; loaded in a user gesture;
                      liveInput + EC/NS/AGC off; mic → analyzer.input,
                      NEVER to the destination; stop() stops every track
                      and closes the context). Contract: start()/stop()/
                      isRunning() + reading/locked/status/error events.
                      Browser-only (no tests); swappable for a native
                      engine in Android/iOS shells without touching
                      callers.
  beat-clock.js       PURE scheduler math for the metronome: beat indices/
                      times over a virtual audio clock. Committed beats
                      never move; setBpm affects spacing from the beat
                      after the next; stop/restart resets to beat 1. No
                      DOM, no audio → unit-testable with plain numbers.
  metronome.js        Metronome audio engine: wraps a beat-clock +
                      AudioContext. Lookahead scheduling (25 ms setTimeout
                      loop, 0.12 s window, 2 s when tab hidden) on the
                      AUDIO clock; synthesized oscillator clicks (beat 1
                      accented); volume/mute (mute = no clicks); audio
                      unlock gesture (iOS). No DOM; visuals consume
                      takeDueBeats() from a rAF loop.
  visuals.js          Beat visual modes behind a tiny contract: create(el,
                      {reducedMotion}) → {show(beat), reset()}. Ships
                      'flash' (fullscreen red/white flash, honors
                      prefers-reduced-motion). Register new modes here AND
                      in settings.js VISUAL_MODE_NAMES.
  ui.js               Tap-mode render: state snapshot → DOM + canvases.
                      One direction only, no listeners inside.
                      drawGraphs() is separate from render() so the pulse
                      loop can refresh canvases at 60 fps without touching
                      the DOM. initUi() grabs elements lazily (also keeps
                      the module import-safe under Node).
  graph.js            <canvas> drawing for BOTH canvases (in-page +
                      enlarged dialog), size-aware (fonts/dots scale with
                      canvas height), draws the provisional live point,
                      plus the auto (mic) layer as its own blue second
                      line (hollow = tap-guided choice). No libraries.
  settings.js         the ONLY localStorage user; versioned keys (tempo
                      settings, metronome settings, keys:v2, pedalbehavior,
                      onboarding:v1) each with their own strict parse/clamp
                      functions (storage is untrusted input).
  input.js            Focus rules for the gesture surfaces: release a
                      still-focused editor on a deliberate tap outside it
                      (releaseEditorFocus). WHY: the surfaces'
                      preventDefault()-ed pointerdown has no derived
                      mousedown, so Chrome Android never blurs the BPM
                      field — the hidden keyboard then resurfaces on the
                      next tap instead of registering the tap. Pure and
                      headless-tested (tests/input-focus.test.js).
  onboarding.js       Interactive introduction (guided tour). The ONLY
                      module that knows Driver.js (pinned 1.14.0, lazy
                      dynamic import + stylesheet from jsDelivr, same
                      pattern as autoBpm.js). Decides nothing about the
                      app: main.js hands in a narrow controller (reads +
                      existing actions + snapshot/restore) and feeds app
                      events via onboarding.notify(...). Built-in rules:
                      no mic/metronome start by the guide, tasks complete
                      IN PLACE (green ✓ — no auto-advance, no tour
                      timers; Next/Back/Close on every step, Next always
                      available), pedal role + measurement snapshot
                      restored on EVERY exit. Pure parts (step script,
                      planRestore, storage parse) are tested; the tour
                      state machine is exercised headless via
                      configureDriverAssetsForTesting (test seam).
  wakelock.js         Screen Wake Lock wrapper; fails silently by design.
  about.js            About dialog wiring; reads the release version from
                      package.json on first open. No access to tempo state.
  splash.js           Dismisses the startup-only branding layer defined
                      in splash.css; no input is consumed.
assets/branding/      Approved 08A exports, including manifest and favicon
                      assets. README documents the original and the crops.
assets/licenses/      License texts from the pinned runtime packages.
tests/
  harness.js          shared micro test harness (test/assert/report)
  tempo.test.js       Tap-mode pure-function suite
  metronome.test.js   Metronome + auto-selection pure-function suite
                      (handoff, beat-clock, roll, settings parsing,
                      pickAutoBpm/freshTapBpm)
  onboarding.test.js  tour script/chapter table, planRestore, onboarding
                      storage parsing, tempo.setSeries() restore
  onboarding.tour.test.js  headless tour-machine scenarios (DOM shim +
                      fake driver via the configureDriverAssetsForTesting
                      seam; Node-only, NOT in the browser runner)
  runner.js / tests.html   browser runner importing the pure suites
tools/
  gen-icons.mjs       Generates legacy icons/*.png; the app now uses the
                      approved artwork in assets/branding/ instead.
```

Data flow (one direction, every frame):

```
TAP MODE
  input (pointerdown / ArrowRight) ─→ engine.tap(t)  ─┐
  200 ms timer                 ─→ engine.tick(t)  ─┼─→ ui.render(state, settings)
  settings dialog              ─→ applySettings    ─┘   └─→ ui.drawGraphs(state, settings)
  pulse rAF loop (tapping only) ─→ ui.drawGraphs(state, settings, now)  [canvases only]

METRONOME MODE
  keys (→ tap-to-set, ↑↓ ±1, ← start/stop) ─→ mode.js roll/clamp ─→ metronome.setBpm/setVolume/…
  metronome scheduler (25 ms setTimeout, 0.12-2 s lookahead on the AUDIO clock)
      └─ schedules oscillator clicks + pushes pending beats
  beat rAF loop (playing only) ─→ metronome.takeDueBeats() ─→ visuals.show(beat) + dot highlight

AUTO (MIC) MODE
  🎤 auto toggle ─→ autoBpm.start()  [gesture: library import + mic + AudioContext]
      └─ engine events: reading/locked/status/error ─→ main.js autoUi store
  tap mode taps ─→ lastTapMs ─┐
  autoBpm reading  ───────────┼─→ pickAutoBpm/freshTapBpm (mode.js, pure) ─→ autoView()
  200 ms poll (guidance expiry) ┘        └─→ ui.render/drawGraphs (auto snapshot)
  metronome START ─→ captures current auto display, clampBpm → metronome, autoBpm.stop() (mic drops)
  auto graph points ─→ drawGraph() auto layer (blue; hollow = tap-guided) — memory only
```

## Conventions

- **Comments explain WHY, not what.** If a comment would just restate the
  code, delete it; if a decision looks arbitrary, document the reason.
- **Timing**: tap timestamps come from `event.timeStamp`/`performance.now()`
  only (see `eventClockMs` in main.js for the epoch-vs-monotonic check).
  Never introduce `Date.now()` into the tap path — wall-clock jumps corrupt
  intervals.
- **Taps** go through pointer events (never `click`). Keyboard/pedal taps
  dispatch immediately on `keydown`; SCREEN taps dispatch on `pointerup`
  with the POINTERDOWN timestamp — the same finger also performs the
  mode-switch swipe, so the gesture must be disambiguated by movement
  (see bindModeSwipe in main.js). Timing accuracy is untouched; only the
  visual update waits for the release. `touch-action: manipulation` and
  `user-select: none` in CSS are part of the input contract — don't
  remove.
- **Modal keyboard rules**:
  - Settings dialog **owns** the keys while open (arrows adjust its number
    inputs) — `settingsDialog.open` returns early in the keydown handler.
  - The enlarged-graph dialog must **NOT** own them: `openGraph()` blurs
    the Enlarge button, focuses the dialog element itself and ✕ blurs
    itself; that way pedal arrows keep tapping/resetting (per spec) and no
    isFormTarget check can swallow them. Any new control inside the graph
    dialog must preserve this.
  - About suspends app shortcuts while open so pedals cannot operate the
    app behind it. Closing it restores shortcut behavior without changing
    the view or tempo state.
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
- **Pure/testable first**: extend tempo.js/mode.js (not main.js) for any
  tempo math, and add tests. `npm test` (both suites) must always pass.
  Derivations shown in several places (e.g. live deviation) belong in the
  engine state (`liveDeviation`) — never recompute in each consumer.
- **Audio timing (critical)**: beat times derive ONLY from the
  AudioContext clock via beat-clock.js; the setTimeout loop just runs the
  scheduler early (lookahead), and setInterval NEVER produces timing.
  Visuals consume due beats via rAF (`takeDueBeats()`), so a beat flashes
  exactly once regardless of jitter. The AudioContext may only be
  created/resumed inside a user gesture (iOS).
- **Settings** are untrusted: any new field must be added to the matching
  parse function (`parseSettings` for tempo, `parseMetronomeSettings` for
  metronome — plus a `DEFAULT_*` entry). Each settings group has its own
  versioned storage key (`:v1` suffix) — bump it on incompatible changes.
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
- **Web Audio on iOS**: the AudioContext may only be created/resumed
  inside a user gesture — which is why metronome start paths
  (▶ button, tap-to-set pointerdown, key handlers) go through
  `ensureAudio()`. The hardware ringer switch (Silent mode) additionally
  mutes Web Audio on iPhone/iPad; the app surfaces a hint (and documents
  it in the README) instead of pretending it is broken.
- **touch-action vs. swipes (silent killer)**: with the body's
  `touch-action: manipulation`, the BROWSER claims horizontal pans on
  touch devices and fires `pointercancel` mid-swipe — before our
  threshold is reached. Symptoms: swipes work with a mouse, never with a
  finger. That's why the gesture surfaces (#tap-zone, #metro-tapfield)
  declare `touch-action: none` and bindModeSwipe runs its own
  dead-zone/verdict logic (≤12 px undecided, vertical > horizontal →
  "dead" gesture, ≥48 px horizontal → mode switch, release otherwise →
  tap with the pointerdown stamp). Don't re-add pan-y/manipulation on
  those surfaces, and don't let browser scroll re-claim them.
- **Background tabs throttle setTimeout to ≥1 s**: the metronome
  scheduler widens its lookahead to 2 s while `document.hidden` — keep
  that guard, or the beat drops out when the screen switches away.
- **Auto (mic) engine rules — loaded-bearing, proven on the test page**:
  keep `realtime-bpm-analyzer` PINNED to 6.3.1 (custom tempoRange nulls
  the calibrated confidence — library defaults, 90–180, on purpose);
  keep `liveInput` active; keep echoCancellation/noiseSuppression/
  autoGainControl OFF (voice mode destroys drum transients); never
  `source.connect(destination)` (feedback); the mic opens ONLY inside
  the Auto press, and stop/start always teardown+rebuild (the
  analyzer's `stop()` is final). The rest of the app must stay ignorant
  of the library — everything routes through `js/autoBpm.js`'s small
  event contract, so a native engine can drop in per-platform later.
- **Auto display choices are pure and tested**: the tap-guided value and
  its "½ via tap" labels come from `pickAutoBpm`/`freshTapBpm` in
  mode.js — do NOT reimplement that math in main.js or autoBpm.js.
  Metronome start stops auto and captures its value FIRST (the mic is
  off while the click plays); auto NEVER restarts on its own.

## Metronome mode (implemented in 0.3.0) — how it fits together

- **Mode state**: `currentMode` ('tap' | 'metronome') in main.js +
  `body.mode-metronome` CSS class. The handoff halves are PURE and tested:
  Tap→Metro prefers `engine.getState().referenceBpm`, else the persisted
  metronome BPM, else 120 (`metronomeBpmOnSwitch` in mode.js).
  Metro→Tap calls `engine.reset()` + `engine.setReference(metronome.bpm)`
  — `setReference` seeds a synthetic locked series #1, so measured taps
  are deviations vs the clicked tempo.
- **Tap-to-set**: `createTempoTapRoll` (mode.js) reuses `computeBpm`
  unchanged; "apply after 3 taps"; expires via the 200 ms poll like a
  series; the running engine re-schedules live (beat-clock semantics —
  committed beats play, the new interval applies within ~0.12 s).
- **Visual modes**: see js/visuals.js for the contract. To add one (e.g.
  'pulse'): implement `create(el, {reducedMotion}) → {show(beat),reset()}`,
  register in `VISUAL_MODES` there AND in `VISUAL_MODE_NAMES`
  (js/settings.js); optionally a selector UI next to volume/mute.
- **Pedal mapping**: actions live in main.js (`keyTapStop`,
  `keyContextAction`, `navigate`, …) wired ONCE onto the router from
  js/keys.js — which key runs which action is user data (Settings →
  Keyboard & Pedals, versioned `keys:v2`). Defaults: ↓ = tap/stop (right
  pedal; while playing it stops AND that press is tap 1 of a new series),
  ↑ = context action (reset+mic release / start / stop-and-return),
  ← / → = view navigation with `setMode(..., { navigation: true })` —
  navigation must NEVER start or stop the metronome. Auto-repeat is
  ignored for EVERY bound action (one press = one action) — keep it that
  way. The right pedal reads its Tap/Auto role from `pedalBehavior`
  (default 'tap'; 'auto' funnels through the SAME toggleAutoAction as
  the A key; the 🎤 button stays direct). ONE full-reset function
  (`resetAllAction`) serves the R key, the header button AND the ↑
  action in Tap/Auto — do not fork it.
- **Screen taps dispatch on release, swipe to switch modes**: bindModeSwipe
  (main.js) synthesizes screen taps with their pointerdown timestamp on
  pointerup, and switches modes on ≥48 px horizontal-dominant travel
  (finger left → Metronome, finger right → Tap). Keyboard/pedal taps
  bypass all of this (immediate). Do not "optimize" taps back to
  pointerdown dispatch — swipes would machine-gun phantom taps; do not
  shrink the threshold below finger-drag wiggle.

## Future: setlists (documented, NOT implemented — do not add until asked)

Planned feature: a list of songs (name, BPM, optional key) the user
steps through in Metronome mode ("next song" via pedal).

- **Data model**: `[{ id, name, bpm, key?, notes? }]`, persisted under a
  FOURTH versioned key `tap-tempo-v2:setlist:v1` inside settings.js with
  its own `parseSetlist()` (same sanitize pattern). Editable in a new
  Settings tab or an inline editor on the metronome stage.
- **State**: `setlist` + `currentSongId` live in mode.js as pure state
  helpers (like the handoff math) so stepping stays unit-testable;
  main.js only routes.
- **Hooks that already exist**: `loadSong(song)` = `metronome.setBpm(song.bpm)`
  (+ optionally `engine.setReference(song.bpm)` for tap mode); the
  metronome stage has the slot for a song-name row under the beat dots.
- **Pedal**: reserve a gesture for "next song" (e.g. long-press Left
  Arrow, or Down-hold in a future mapping) — document the choice in the
  README table when implemented. Do not silently reuse an existing mode
  action.

## Things to avoid (checklist before you commit)

- [ ] No framework, no build step, no dependencies added
- [ ] No `Date.now()` in the tap path; no `click`-based tap detection
- [ ] `tempo.js` still has zero DOM access; tests still pass
- [ ] No `innerHTML` with dynamic content (use `textContent`/`createElement`)
- [ ] No absolute paths in HTML/CSS; English only
- [ ] Series still in memory only; settings still validated
- [ ] `.gitignore` still excludes `old-reference/` (v1 source of truth for
      what NOT to copy: click-based taps, Date.now,percent-based deviations)
