# TapTempo

A tiny, dependency-free web app for musicians: **tap the tempo of a song,
then re-tap later (e.g. mid-rehearsal) to see if you drifted** from the
original tempo — plus a **Metronome mode** that clicks at any tempo, with
live tap-to-set. A third mode of input, **Auto (mic)**, hears the tempo of
a live band through the microphone.

New here? The **interactive introduction** (below) teaches the whole
workflow by doing — first launch shows a welcome dialog, and the tour can
be re-run any time from **Settings → Help & Introduction**.

- First series you tap becomes the **reference**.
- Every series after that shows its **deviation from the reference** with a
  big arrow and a color verdict:
  - 🟢 **green** — within ±2 BPM (configurable)
  - 🟡 **yellow** — within ±5 BPM (configurable)
  - 🔴 **red** — beyond ±5 BPM
- A series locks automatically after **3 seconds** without taps, and the
  whole tap-zone background turns green/yellow/red the moment a comparison
  is shown — readable from several meters away.

No frameworks, no build step, no npm install. Plain HTML + CSS + vanilla
JavaScript (ES modules). The only third-party code is the pinned
`realtime-bpm-analyzer` library behind the Auto (mic) feature and the
pinned `driver.js` library behind the interactive introduction — each
loaded as one ESM file from a CDN, lazily, so the app pays nothing for
them until you use the feature. All analysis runs **on-device**.

## Interactive introduction (onboarding)

Choose **Touchscreen**, **Keyboard**, or **Bluetooth foot pedals** after the
welcome screen. Touchscreen is the default. The choice changes the
instructions, and can be changed any time in **Settings → Help & Introduction**.

The tour has 21 core steps in four chapters:

1. **Tap: measure and compare** — tap (≥ 4 taps with a reading), watch the
   estimate stabilise, let a series lock, read the list + graph, make a
   second series and compare, try **Reset all**.
2. **Auto (mic)** — start it yourself, read the status and confidence,
   tap to guide the tempo interpretation, then stop to release the mic.
   The tour can continue if permission is denied or there is no estimate.
3. **The metronome** — switch views, enter an exact BPM, start and stop
   playback, tap a new tempo on the stage, and start again.
4. **Back to Tap, with the reference** — return with the metronome BPM as
   the reference, then **tap a new tempo against that reference** and read
   your drift in the deviation line. The app shows the reference (Ref:),
   the measured BPM and the difference itself — the tour never invents
   numbers.

On the navigation exercises, tabs, swipes and your configured view
shortcuts all demonstrate the tempo handoff. Outside those exercises,
view shortcuts keep their usual view-only behavior.

Tasks check the current app state and respond to app events. When the task
is done, a green **✓** appears in place. Use **Back**, **Next**, **Close**,
or **Skip chapter**; you can continue without completing an exercise.
The Driver.js popover reserves space outside the gesture surfaces.

Keyboard users get a short, rebindable shortcut guide. Pedal users are
offered an optional chapter on system Bluetooth pairing, checking raw
key codes, assigning keys, and practicing the on-stage workflow. Neither
chapter is required for the core walkthrough. Both are also available
individually from Help.

The first launch shows a welcome dialog: **Start** / **Not now** (returns
next start) / **Don't show again**. The tour NEVER auto-shows again after
it was completed or opted out — both are re-activated from Settings →
Help.

Data safety, by design:

- The tour normally restores your pre-tour measurements (including a
  series in progress), Auto history, metronome tempo, and pedal role.
  **Reset all** clears the practice session; your original session comes
  back when you leave. On the completion screen, check **Keep this practice
  session instead of restoring the original** and press **Start using
  TapTempo** to keep the practice measurements and metronome tempo.
- Explicit changes saved in Settings, such as key bindings, are kept.
  Quitting stops the microphone and the metronome.
- Technically: the tour lives in `js/onboarding.js`, uses Driver.js
  (pinned 1.14.0, MIT, lazy-loaded from jsDelivr with its stylesheet) and
  responds to the same events the app UI uses, so the demo is
  the real thing. The pure parts (step script, restore decision, storage
  parsing) are unit-tested in `tests/onboarding.test.js`, and the tour
  state machine is exercised headless in `tests/onboarding.tour.test.js`
  with simulated app events.

## How to use

### Modes

The header tabs **Tap | Metronome** switch modes. They share one notion of
tempo:

- **Swipe to switch**: on either main surface (tap zone / metronome
  stage), a horizontal swipe changes mode — **finger left → Metronome**,
  **finger right → Tap** (Metronome sits "to the right", like a pager).
  Horizontal-dominant travel only, so rhythm tapping can never trigger it.
- **Key navigation** (← / → by default): **previous / next view**, the
  same trip as a swipe, including when the metronome is playing — but it
  **never starts or stops the metronome** and leaves the tap series alone
  (swipes keep their classic side effects; see the table below).
- **Tap → Metronome**: the metronome loads the measured **reference BPM**
  if one exists; otherwise the last metronome tempo you used; otherwise 120.
- **Metronome → Tap**: all series are reset **and the metronome BPM becomes
  the reference (series 1)** — subsequent re-taps are measured *against the
  tempo you were clicking*. The handoff is visible as
  *"Reference locked: … BPM"*.
- **Auto (mic) survives a mode switch**; only *starting the metronome*
  stops it (see *Auto BPM (microphone)* below).

### Pedal & keys — default mapping

Dependencies go to plain arrow keys — how Bluetooth pedals present
themselves. **↓ is the right pedal, ↑ is the left pedal:**

| Key | Action | Tap/Auto view | Metronome view (stopped) | Metronome view (playing) |
| --- | --- | --- | --- | --- |
| **↓ (down)** *right pedal* | **Tap / Stop** | registers a tap (existing rolling last-8 + outlier window, 3 s series lock) | registers a tap — from the **3rd tap** the suggested BPM loads into the metronome (it stays stopped) | **stops the metronome** and this same press counts as **tap 1 of a new series** — keep tapping to measure a new tempo |
| **↑ (up)** *left pedal* | **Context action** | **Reset all + releases the mic** (auto stopped, tap series/history/graph cleared — the app's original state) | **starts the metronome** on the current BPM (view unchanged) | **stops the metronome and returns to Tap/Auto**, with the metronome's last BPM as the **reference** for the next measurement |
| **← (left)** | **Previous view** | switches to Metronome (metronome keeps playing, series untouched) | switches to Tap/Auto | switches to Tap/Auto — **metronome keeps playing** |
| **→ (right)** | **Next view** | switches to Metronome | switches to Metronome | switches to Metronome |
| **A** | **Toggle Auto** | starts / stops Auto — same start/stop logic as the 🎤 Auto button, never switches the view | same | starting is **blocked while the metronome clicks** (mic would hear the click); stopping still works |
| **R** | **Reset all** | the **full reset from BOTH views**: stops auto + releases the mic, stops a playing metronome, wipes series/history/graph | same | same |
| **F** | **Full screen** | toggles the immersive/full-screen mode (gracefully absent where the platform refuses) | same | same |
| **G** | **Show / hide graph** | opens / closes the enlarged graph (data preserved) | same | same |

Navigation wraps (two views: ←/→ both land on the other one, like the
swipe edges). The classic **auto → metronome handoff is untouched**:
starting the metronome still preloads the current auto tempo when auto is
listening (the ▶ button behaves the same way).

The old mapping (← = reset, → = tap, ↑/↓ = ±1 BPM nudges) is gone.
Fine-tune tempos with the on-screen − / + buttons or the number field —
and rebind everything (including giving ±-style keys a new life) in
**Settings → Keyboard & Pedals** below.

### Keyboard & Pedals (Settings)

**⚙ Settings → Keyboard & Pedals** lists every bindable action:

- **Tap / Stop** and **Context action** — the two pedal actions above
  (defaults: ↓ and ↑).
- **Toggle Auto** (default **A**) — the mic toggle as a key.
- **Previous view** / **Next view** (defaults: ← / →).
- **Reset all**, **Full screen**, **Show / hide graph** (defaults:
  **R / F / G**) — rebind anywhere you like.

Plus the one pedal **mode**:

- **Right pedal behavior in Tap/Auto** — *Tap tempo* (default) or
  *Toggle Auto-BPM*. Changes apply immediately (from Settings or from the
  indicator in the main view) and persist on their own. The metronome
  view is unaffected: the right pedal always taps/stops there.

For each action: the **current key** is displayed; **Change** captures the
next keypress (any key, **Esc cancels**); **Clear** removes the binding;
**Reset keys** restores the default table **including A/R/F/G**.
Bindings apply on **Save** (Cancel drops staged edits) and persist in
`localStorage`; old bindings from the previous release migrate over —
custom keys are kept, and a new default never shadows an existing one.
Binding a key that another action already uses shows a clear
**Replace?** warning first — one key never drives two actions.

### The pedal indicator (main view)

The small chip next to the 🎤 Auto button shows what the right pedal does
**in this view**: **↓ TAP** in blue (registers taps) or **↓ AUTO** in
green (toggles Auto-BPM). Three honest readings:

- It shows the pedal's **actual** bound key — rebind ↓ to Space and it
  reads **SPACE TAP**; with no binding it reads **NO KEY · TAP**.
- It shows the **configured** role, not the mic state — AUTO stays
  written even while auto is off.
- **Tapping the chip flips the role** (saved instantly): switching to
  Tap stops a running auto and releases the mic without further
  prompts; switching to Auto does **not** start anything — the next
  pedal press does. In Metronome view the chip is hidden (the right
  pedal always taps/stops there).

Keys are matched by **`KeyboardEvent.code`** (physical key), so pedal
position and platform layout agree everywhere, and the state machine is
the same code a future native Android/iOS shell will reuse for its own
non-keyboard controllers.

### Tapping (Tap mode)

| Action | Touch / mouse | Keyboard / pedal (default) |
| --- | --- | --- |
| Tap (register a beat) | Click/touch **anywhere in the big tap area** | **↓ ArrowDown** (right pedal) |
| Reset everything (drops all series incl. the reference, plus auto graph points, stops auto + mic, stops the metronome) | **Reset all** button (top left) | **R**, or **↑ ArrowUp** (context action) — same full reset |

There is intentionally **no confirmation** on reset — on stage, speed beats
safety. Everything except Settings is transient anyway.

One page, no menus: the giant number is the live BPM while you tap and the
locked BPM while you rest. Below it:

- **Ref:** the reference BPM (appears from the second series on)
- **↑ / ↓ + deviation** — direction and size of the drift
- status line — *Tapping — series 3* / *Series 3 locked — tap to start the next*
- the list of all series (newest first) and a canvas graph with the
  reference line and the green/yellow bands

On the graph, a series **in progress** shows as the last point — drawn
**hollow and pulsing** (and tinted like the current verdict) so it's always
clear it's provisional. It turns into a normal solid point when the series
locks. And the graph **stays pinned** however many series you add: the
series list scrolls on its own instead of pushing the graph out of view.

### Reading the graph from a distance

Tap the graph or the **⤢ Enlarge** button (above it) to switch to a
near-fullscreen view with scaled-up labels and bands. Close it with
**✕ Close** or **Esc** (or a tap on the dark backdrop).

Crucially for pedal users, the enlarged view does **not** take the keyboard
away: the bound **tap** key (↓ by default) keeps tapping and the **context
action** key (↑ by default) keeps resetting while it's open, and the graph
keeps updating live as you tap. Interacting with the graph, its button or
its close button never registers as a tempo tap.

### Full screen (immersive) mode

- The **⛶** button in the header toggles a full-screen mode: tap zone only,
  giant digits, nothing else (arrow keys keep working, of course).
- On **phones the app immerses automatically when turned to landscape** —
  perfect for pedal-on-a-stand use. Tablets skip this: their landscape
  two-column layout (tap zone + list + graph) is already roomy.
- Get the chrome back with the floating **⛶ Exit** chip, **Esc**, or by
  rotating back to portrait. Exiting from a landscape phone also opts out
  of the automatic part for the rest of the session.

What "full screen" means per platform:

| Platform | ⛶ hides the URL bar too? |
| --- | --- |
| Android (Chrome), desktop | ✅ yes — real browser fullscreen via the Fullscreen API |
| iPad, Safari 16.4+ | ✅ yes |
| iPhone, browsing in Safari | ❌ impossible in-browser (Apple restriction) — ⛶ still hides all app chrome |

### Real fullscreen on iOS: install it as an app

Apple only allows a chromeless, URL-bar-free web app when it is launched
from the home screen — this app is prepared for that:

1. Open the app in Safari on the iPhone/iPad.
2. **Share → Add to Home Screen** (an app icon is bundled).
3. Launch **Tap Tempo** from the home screen icon.

It then starts with **no Safari UI at all** — a true full-screen app, with
the screen wake lock keeping it awake. On Android, Chrome's *Install app*
menu item does the same via the web app manifest.

### Metronome mode

Switch with the **Metronome** tab (or ←/→ navigation, or a swipe). The
stage shows the beat indicator (4 dots — beat 1 red), a giant BPM number
and the controls; the whole **upper stage area is a tap-to-set surface**,
and the **Tap / Stop** key (↓ by default) does the same:

- **Tap a new tempo**: 2 taps load nothing; from the **3rd tap** the
  rolling-window estimate (same outlier-rejecting math as tap mode)
  applies — **live while playing** (the beat re-schedules without
  stopping) or as the suggested tempo while stopped. Stop tapping for
  3 s and the roll resets. While playing, the **first ↓ press instead
  stops the metronome and starts a new tap series** with that press as
  tap 1 — the pedal flow: stop, tap the new tempo, ↑ starts the click
  on it.
- **Start / Stop**: the ▶ button, or **Context action** (↑ by default)
  while stopped.
- **Stop & back**: **Context action** (↑ by default) while playing stops
  and returns to Tap mode with the metronome BPM as the new reference
  (see *Modes* above). Key navigation (← / →) instead **keeps the
  metronome playing** — it only flips the view.
- **Fine tune**: −/+ buttons (press and **hold** to auto-repeat) or the
  number input. Range **30–200 BPM**. (Keyboard ±1 nudging is gone by
  default — the arrows are the pedals now; rebind spare keys in Settings
  if you want them back on the keyboard.)
- **Volume & Mute**: slider + mute toggle below the tempo controls; the
  setting persists. Muted = visual beat only.

Sound & visuals: synthesized clicks (oscillator, no audio files) — beat 1
accented higher, beats 2–4 softer. The whole stage flashes on every beat
(beat 1 red, others white) and the dots track the bar; users with
`prefers-reduced-motion` get a dimmer, shorter flash. Only 4/4 for now,
but `beatsPerBar` is a parameter throughout.

**Audio notes:**

- The audio engine starts on your first user **gesture** (start button or
  a tap) — browser autoplay policies require it. If no sound is heard,
  press ▶ again; a hint appears.
- On **iPhone/iPad the ringer switch (Silent mode) also mutes Web Audio**.
  Flip the switch if the metronome is silent but visuals run.

### Auto BPM (microphone)

The bar between the header and the stage — **🎤 Auto** — lets the app hear
the tempo of the room: point the mic at the music, press **Auto**, and the
big number follows the band. Press again (**Stop auto**) and the
microphone is released completely (tracks stopped, audio context closed —
the recording indicator goes away). It works in **both modes**, and stays
visible in full-screen mode: the mic must always be stoppable where you
can see it.

- **Status**: the chip walks `Auto off → Listening… → Stabilising… →
  Locked`, with the engine's **confidence in %** once it is known (readings
  outside the library's 90–180 BPM range show a dash instead). The same
  status + confidence is mirrored on the stage while tapping is idle.
- **Tap as the guide**: while your taps are fresh (the same 3-second
  window everything else uses), the SHOWED auto value is the analyzed
  tempo's octave/third neighbor nearest to your tapping — compared against
  the library's candidates **and** the derived ×½, ×2, ×⅔ and ×1½ values
  even when no candidate matches them. Example: the analysis hears 120 but
  you tap around 60 → the app shows **60** with a discreet blue **“½ via
  tap”** chip. Without fresh taps the library's own value is shown.
- **Into the metronome**: starting the click (**Context action** ↑ while
  stopped, or the ▶ button) in Metronome mode preloads it with the
  current auto tempo, rounded exactly like a tap tempo. With no auto
  value the old behavior applies unchanged (tap reference / last saved /
  120). If the metronome is already playing, the context action behaves
  exactly as before (stop → back to Tap mode).
- **Reset also releases the mic**: the full reset (Tap/Auto context
  action ↑, the **R** key, or the Reset all button) stops auto **and**
  releases the microphone wherever it lives.
- **The metronome pauses auto**: any metronome start stops auto and
  drops the mic. Stopping the metronome does **not** restart auto —
  press Auto again yourself.
- **The graph**: auto readings appear in the same graph as the tap
  series, as their own **blue** line (dot colors in the legend above the
  graph: green/yellow/red = tap verdicts, blue = auto). **Hollow blue
  dots** mark readings where the tap tempo steered the choice. The last
  point pulses while readings flow — same provisional convention as the
  tap line — and the enlarging view (⤢ / tap the graph) works identically.
- **Understandable trouble messages**: microphone denied, no mic, mic
  busy, CDN unreachable, and a hint when the room is simply too quiet
  (no reading and not a single kick after ~15 s) — shown on the stage.
- **iOS/iPadOS**: on Apple devices auto may show a tempo a few percent
  too high (known WebKit problem — established during the
  auto-bpm-test work, see the experiment section below). While the mic
  is on there, a discreet note says so.

Under the hood: the pinned `realtime-bpm-analyzer@6.3.1` (Apache-2.0)
from jsDelivr, opened exactly like the validated test-page setup —
`liveInput` with echo cancellation / noise suppression / auto gain
**off**, default AudioContext created and resumed inside the button
press, mic never played back through the speakers. All isolation lives in
`js/autoBpm.js` (`start()` / `stop()` / `isRunning()` + `reading`,
`locked`, `status`, `error` events), so the rest of the app never sees
the library — and a native engine can replace it later per-platform.

### With an AirTurn pedal (or any BT keyboard)

The app listens for plain **arrow keys** (via `KeyboardEvent.code`), which
is how Bluetooth pedals like the
[AirTurn BT-500 / Duo 500](https://www.airturn.com/) present themselves
as a keyboard:

1. Pair the pedal with your phone/tablet.
2. Set it to the **mode that sends Up/Down arrow keys** (check the
   pedal's mode chart for the mapping of your model/firmware — the
   default table below expects **Down = right pedal, Up = left pedal**;
   a Right/Left-arrow pedal works too after rebinding in Settings).
3. Then: **right pedal (↓) taps or stops, left pedal (↑) resets/starts/
   returns, ←/→ switch views — see the table above.**

The **two-pedal rehearsal loop without touching the screen**: metronome
clicking at 120 → press ↓ (stops, that press starts a new series) → keep
tapping ↓ on the beat → e.g. 128 BPM shows → press ↑ → the metronome
clicks at 128.

Tips:

- Hold the pedal down: the OS auto-repeat is deliberately ignored for
  **every** bound action (one press = exactly one action), all modes.
- Customized bindings live in **Settings → Keyboard & Pedals** (see
  above) and survive reloads; **Reset keys** restores the table.
- The app holds a **screen wake lock** while open (silently skipped on
  browsers that don't support it), so the iPad won't sleep mid-song —
  metronome included.
- Modes can be switched from the header **or by key navigation**; in
  immersive full-screen, key navigation still works, and the ⛶ Exit chip
  brings the chrome back.

### Settings (⚙ top right)

- **Green / yellow thresholds** in ± BPM
- **Series timeout** in seconds of silence before a series locks
- **Keyboard & Pedals** — rebindable actions (defaults: ↓ tap/stop,
  ↑ context action, ← / → views; see the section above). Applies on
  **Save**; stored under its own versioned `localStorage` key.
- **Help & Introduction** — re-run the full introduction, open any
  chapter on its own, change your preferred control method, or toggle
  **Show the introduction automatically at next start**.
  (A "rehearsal room video" section is reserved for a future release.)

Settings persist in `localStorage`. **Series are never persisted** — a fresh
session starts with an empty history. The onboarding record (completion,
auto-show preference, and control method) has its own versioned key,
`tap-tempo-v2:onboarding:v1`.

## About, feedback, and visual identity

Select the TapTempo logo at the bottom of either regular view to open
**About TapTempo**. The modal shows the version, credits, licenses, and
feedback links without changing the current view or interrupting Auto or the
metronome. Close it with **Close**, **Escape**, or Android Back where the
browser sends a close request to the dialog.

- **Version:** `package.json` is the release version source. About reads it
  from the same site when first opened. Update it when cutting a release.
- **Feedback:** use the public [GitHub Issues](https://github.com/peterkleintdc/tap-tempo-v2/issues)
  links in About. The bug and feature forms in `.github/ISSUE_TEMPLATE/`
  use the existing `bug` and `enhancement` labels. Reports are written and
  submitted by the user; TapTempo does not attach or send app data.
- **Licenses:** the About panel lists the pinned runtime libraries and links
  to the license files copied from their published packages under
  `assets/licenses/`. When upgrading `js/autoBpm.js` or `js/onboarding.js`,
  verify the new package’s license and any `NOTICE`, copy the applicable
  files, and update the names, versions, links, and attribution in `index.html`.
  Keep the standalone analyzer experiment’s pin in sync if it is also upgraded.
- **08A artwork:** `copilot_image_1797716940017.png` is the original,
  unchanged sheet. `assets/branding/quadrants/` contains the four 512×512 crops:
  icon (top left), symbol (top right), stacked lockup (bottom left), and
  horizontal lockup (bottom right). `logo-*.png` are trimmed, transparent
  derivatives; the stacked/symbol exports remove the dark matte, and the
  horizontal export cleans up stray pixels from the transparent quadrant.
  The SVG favicon traces the original symbol contours.
- **Replacing artwork:** start with approved artwork, update the source,
  crops, and exports together, and keep the symbol-only icons free of text.
  Preserve the 192×192, 512×512, 180×180 Apple touch, and 32×32 PNG sizes,
  the SVG favicon, and the separate maskable 512×512 export. Keep the
  maskable artwork inside the centered safe circle (40% of icon width as
  radius). If filenames, sizes, or image proportions change, also update
  `manifest.json` and the image declarations in `index.html`.
- **Native reuse:** Android can use the transparent symbol as an adaptive
  icon foreground over `#0d1117`, and the stacked lockup on a native
  launch screen. For an iOS asset catalog, start with the opaque
  `ios-icon-1024.png` and let iOS mask the corners. The web-only startup
  layer lives in `splash.css` and `js/splash.js` and can be omitted from
  native shells that supply their own splash.

## Run it locally

Any static file server works; from this directory:

```sh
python3 -m http.server 8000
```

then open <http://localhost:8000>. (Serving is required because the app uses
ES modules; opening `index.html` via `file://` will not work in most
browsers.)

## Run the tests

Zero-dependency pure-function tests (tempo logic, clamping, mode handoffs,
tap-to-set roll, metronome scheduler math, auto-BPM display selection,
settings validation, onboarding script/restore rules) plus a headless
tour-machine suite (timers, gates, chapter duties, cleanup):

```sh
npm test
```

or open `tests/tests.html` in the browser while the server is running.

For the optional Chromium walkthrough at mobile viewport sizes, run
`PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node tests/onboarding.browser.mjs`
with Playwright installed outside the project. It uses `http://localhost:8000/`
by default; set `TAPTEMPO_URL` if the static server uses a different address.
Run `tests/branding.browser.mjs` the same way for mobile layout, startup,
About, and shortcuts.

For Android device verification, exercise the tour at 320–400 CSS px:
enter a BPM with the numeric keyboard open, try both Go/Done and Back, and
confirm the first stage tap registers without reopening the keyboard.
Also check microphone permission denial and release on exit, and try the
optional setup and practice chapter with a paired Bluetooth pedal.

## Live BPM experiment (`auto-bpm-test.html`)

A **standalone test page** (reached via the small "Live BPM test" link in
the footer, hidden in full-screen mode) that measures
how well the [`realtime-bpm-analyzer`](https://www.realtime-bpm-analyzer.com/guide/bpm-from-microphone)
library finds a live band's tempo through a microphone in a rehearsal room.
This page is the lab that validated the exact setup (library version, CDN
load, `liveInput`, EC/NS/AGC off) that the app's **Auto (mic)** feature now
uses — the page itself stays unchanged for further experiments.

- The library is pinned to **realtime-bpm-analyzer@6.3.1** (Apache-2.0) and
  loaded as a single ESM file from jsDelivr — no build step. The npm ESM
  build embeds its AudioWorklet processor internally, so a plain CDN import
  works.
- Everything runs **on-device**: no audio is uploaded or stored unless you
  press *Ladda ner CSV* (the log then saves to a file, not a server).
- Microphone runs with echo cancellation / noise suppression / auto gain
  **off** (voice processing destroys drum transients) and is never played
  back through the speakers (no feedback loop).

### Running a session

1. Serve the repo (`python3 -m http.server 8000`) and open the page — or, on
   a phone, its URL on GitHub Pages (microphone access requires HTTPS).
2. Optionally enter the song's known tempo under **Referens-BPM** and write
   the conditions into **Anteckning** (e.g. *trummor + bas, nära trumset*).
3. Press **▶ Starta lyssning** — mic + AudioContext start inside the click.
   The page shows live BPM, confidence, candidate tempos with their half /
   double relation, analyzer status (lyssnar → stabiliserar → låst), an
   **activity** indicator (kicks + readings per second, driven by the
   library's own `kick` event) and time-to-first-value /
   time-to-first-lock. Expect the automatic lock after roughly 11–15 s of
   playing (library default engine). If even the analyzer hears nothing
   after ~15 s (too quiet / mic on the wrong input), a hint appears.
4. Optionally tap along with the **TAPP** button or the right-arrow key: the
   human tempo (same rolling-window math as the app) sits next to the
   automatic one, flagged when auto ≈ 2× or ½× of your tapping.
5. Press **⏹ Stoppa** — the microphone tracks are stopped and the
   AudioContext closed (recording indicator goes away). Start again for a
   new numbered session; the log keeps rows across sessions.
6. **⬇ Ladda ner CSV** saves every automatic reading seen so far.

### Test modes and the diagnosis panel (iPad timing check)

On iPadOS (Safari **and** Chrome = WebKit) the page read ~5 % too high (126
for an exact 120 BPM click source) in **all** modes, while tap-BPM (iPad) and
auto-BPM (Android) were correct — and the page log's `elapsed_s` matches its
ISO timestamps to <0.2 %, so `performance.now` (real time) is proven sane on
the iPad. What remains is the audio side: **which audio clock runs at 0.95×
real time**. The diagnosis panel ("Diagnos") answers it with four numbers,
each × real time and refreshed every second:

| row | what it measures | 0.95 here means |
| --- | --- | --- |
| **Klockkvot** | counted mic samples ÷ (ctx.sampleRate × real time), via a parallel sample-counting AudioWorklet | mic audio reaches the graph ~5 % too slow ⇒ tempo reads ~5 % high |
| **AudioContext-tid** | `ctx.currentTime` ÷ real time | the context clock itself paces wrong |
| **Analysens ljudtid** | the analyzer's own believed audio time (`reading.audio.to`) ÷ real time | the analyzer's internal time base runs long — the very denominator of BPM |
| **Tonperiod** | measured frequency of a constant 1000 Hz tone | ~1050 Hz ⇒ the *source* plays 5 % fast (phone clock), not the iPad |

It also shows `audioContext.sampleRate`, the mic track's `getSettings()` (its
`sampleRate` and whether EC/NS/AGC really are off), and the user agent.

`liveInput` IS always passed (`createRealtimeBpmAnalyzer(ctx, { liveInput:
track })`) as the library docs prescribe. Test modes (choose before Start;
logged per CSV row in `mode`):

| mode | setup | what it answers |
| --- | --- | --- |
| **A** | browser-default AudioContext + liveInput (the normal setup) | baseline |
| **B** | identical to A | control: confirms on-device that A really runs with liveInput |
| **C** | AudioContext created with the mic track's reported sampleRate | removes WebKit resampling from the equation |
| **D** | AudioContext created at 48000 | fixed-rate comparison |
| **E** | same capture as A, plus a **kick clock**: every `kick` event is stamped with `performance.now()` on receipt, BPM = median of the last 12 kick intervals (same `computeBpm`/outlier math as the tap path) | wall-clock-only tempo — bypasses the analyzer's audio time entirely; if E ≈ 120 while the library reads 126, the beats are real and the analyzer's time base is wrong |
| **F** | same capture as A, plus **scaled BPM** = library BPM × measured klockkvot | tests whether the error is proportional to the delivery deficit |

E-BPM and scaled-BPM are computed and shown in **all** modes (two extra
cards under the big pair); E/F only make one of them the *primary* (the
deviation/classification row and the CSV grade follow the primary).

iPad measurements so far: ctx_rate = track_rate = 48000 in every mode and
126 BPM in every mode — hence the time chain, not more context-rate variants.

### Calibrating against exact clicks (`click.html`)

Open **click.html** on a *second* device (phone), volume up, place it near
the iPad's mic:

- **▶ Starta klick** — 1.2 kHz bursts every 500 ms, **120.0 BPM exactly**,
  scheduled on the AudioContext clock (≈1 ms scheduling error).
- **🎵 1000 Hz-ton** — a continuous exact 1000 Hz sine for the Tonperiod row:
  the iPad measuring ~1000 Hz says its own chain is timed right; ~1050 Hz
  says the *source* device plays 5 % fast. Run the same tone from a third
  device (or the Android known-good) as a cross-control.

Measure clicks + tone with the test page in each mode; the CSV rows carry
all four time-chain values per reading.

### The CSV file

UTF-8 with BOM, header row, comma-separated (fields quoted when needed), one
row per automatic reading (≈ every 0.5 s while playing):

| column | meaning |
| --- | --- |
| `timestamp` | wall-clock ISO timestamp of the row |
| `session` | run number since page load (increments on each Start) |
| `mode` | test mode used (A–F, see above) |
| `bpm` / `bpm_exact` / `confidence` | the library's tempo, unrounded tempo and confidence (blank when the library reports null, e.g. outside 90–180 BPM — a custom tempo range is deliberately not used, since it disables calibration) |
| `candidates` | alternate tempos as `bpm:relation`, e.g. `61:half\|121:top` |
| `ref_bpm` / `dev_bpm` / `classification` | entered reference, deviation and grade (Rätt/Nära/Halv/Dubbel/Fel) — graded on the *primary* BPM of the active mode: library in A–D, kick clock in E, scaled in F |
| `tap_bpm` / `kick_bpm` / `scaled_bpm` | human tap tempo, mode-E kick-clock tempo (wall-clock stamps), library BPM × klockkvot |
| `clock_q` | klockkvot: delivered samples ÷ (ctx.sampleRate × real time), ~1.00 right; the measured iPad defect is 0.85–0.87 |
| `kicks_5s` | kicks the analyzer heard in the last 5 s — tells a weak-but-real pulse apart from noise |
| `ctx_time_ratio` | `AudioContext.currentTime` ÷ real time |
| `audio_time_ratio` | the analyzer's own believed audio time ÷ real time (valid while readings flow) |
| `tone_hz` | frequency measured over the last batch of delivered samples (use the click.html 1000 Hz tone) |
| `ctx_rate` / `track_rate` | AudioContext.sampleRate and the mic track's reported sampleRate, Hz |
| `base_latency` / `output_latency` | `audioContext.baseLatency` / `.outputLatency` in s, when the platform reports them |
| `elapsed_s` | seconds since that session started |
| `status` / `reason` | engine status (`listening`/`settling`/`locked`/`stopped`) and the transition reason (e.g. `audio-lost`, `tempo-changed`) |
| `tap_vs_auto` | the `auto≈2×tapp` / `auto≈½×tapp` flag |
| `note` | whatever was typed in Anteckning at that moment |

Ignore rows taken before anyone plays — they measure the room only.

## Deploy (GitHub Pages)

The app is served as-is at <https://peterkleintdc.github.io/tap-tempo-v2/>.
The configured Pages source is `keyboard-controls` / `(root)`; GitHub
reads issue forms from the repository’s default branch, `main`.
For publication, approve and integrate the release into the Pages source
and land the forms on the default branch. Then verify the live app version,
icon on a fresh install, and both issue links. On Android Chrome, also
check the footer with the system navigation bar visible and dismiss About
using system Back in both the browser and the installed app.

## Architecture (for maintainers)

See **AGENTS.md** — a short map of the modules, the conventions, and a
step-by-step guide for adding the planned metronome feature.
