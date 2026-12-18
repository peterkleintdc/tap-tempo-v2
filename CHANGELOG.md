# Changelog

All notable changes to this project are documented here.
Format inspired by [Keep a Changelog](https://keepachangelog.com/); the
project uses [SemVer](https://semver.org/). Series/measurement data is
intentionally never persisted; only Settings are.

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
