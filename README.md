# Tap Tempo

A tiny, dependency-free web app for musicians: **tap the tempo of a song,
then re-tap later (e.g. mid-rehearsal) to see if you drifted** from the
original tempo.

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
JavaScript (ES modules).

## How to use

### Tapping

| Action | Touch / mouse | Keyboard / pedal |
| --- | --- | --- |
| Tap (register a beat) | Click/touch **anywhere in the big tap area** | **Right Arrow** (→) |
| Reset everything (drops all series incl. the reference) | **Reset all** button (top left) | **Left Arrow** (←) |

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
away: `→` keeps tapping and `←` keeps resetting while it's open, and the
graph keeps updating live as you tap. Interacting with the graph, its
button or its close button never registers as a tempo tap.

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

### With an AirTurn pedal

The app listens for plain **arrow keys**, which is how Bluetooth pedals like
the [AirTurn BT-500 / Duo 500](https://www.airturn.com/) present themselves
as a keyboard:

1. Pair the pedal with your phone/tablet.
2. Set it to the **mode that sends Right/Left arrow keys** — switch modes by
   holding the Mode button until the LED blinks that many times (check the
   pedal's mode chart for the mapping of your model/firmware).
3. Then: **right pedal taps, left pedal resets.**

> The previous version of this app recommended pedal **Mode 5**; verify in
> your pedal's manual which mode maps to arrow keys if taps don't register.

Tips:

- Hold the pedal down: the OS auto-repeat is deliberately ignored; every
  **press** is exactly one tap.
- The app holds a **screen wake lock** while open (silently skipped on
  browsers that don't support it), so the iPad won't sleep mid-song.

### Settings (⚙ top right)

- **Green / yellow thresholds** in ± BPM
- **Series timeout** in seconds of silence before a series locks

Settings persist in `localStorage`. **Series are never persisted** — a fresh
session starts with an empty history.

## Run it locally

Any static file server works; from this directory:

```sh
python3 -m http.server 8000
```

then open <http://localhost:8000>. (Serving is required because the app uses
ES modules; opening `index.html` via `file://` will not work in most
browsers.)

## Run the tests

Zero-dependency pure-function tests for the tempo logic (median/outlier
rejection, BPM math, series lifecycle, settings validation):

```sh
node tests/tempo.test.js      # or: npm test
```

or open `tests/tests.html` in the browser while the server is running.

## Deploy (GitHub Pages)

Everything needed lives in the repo root:

```sh
git init && git add . && git commit -m "Tap Tempo v2"
gh repo create tap-tempo-v2 --public --source=. --push
# Then enable Pages from main / (root), e.g. via:
gh api -X POST repos/<owner>/tap-tempo-v2/pages \
  -f "source[branch]=main" -f "source[path]=/"
```

or in the GitHub UI: **Settings → Pages → Deploy from a branch → main →
/(root) → Save.** The site is served at `https://<owner>.github.io/tap-tempo-v2/`.

## Architecture (for maintainers)

See **AGENTS.md** — a short map of the modules, the conventions, and a
step-by-step guide for adding the planned metronome feature.
