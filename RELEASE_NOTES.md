# Version 1.2.0

A complete visual, readability, and smoothness overhaul for Android and Web.

### Highlights
- **120Hz refresh-rate & smoother rendering**
  - Android now queries `display.supportedModes` and selects the highest matching refresh rate (90Hz / 120Hz / 144Hz where supported by the screen), keeps Chromium's hardware tile compositor active (`LAYER_TYPE_NONE`), and removes deprecated WebView flags.
  - Removed heavy scrolling bottlenecks from CSS (`background-attachment: fixed`, large fixed blur layers, and stacked `backdrop-filter` passes across cards and navigation bars) in favor of solid elevated surfaces and crisp compositor-only `transform` / `opacity` transitions.
- **Redesigned theme system (12 curated themes, WCAG AA verified)**
  - Replaced the previous cluttered theme list with 12 cohesive, restrained themes: *Mercury*, *Editorial*, *Swiss Ledger*, *Graphite*, *Nordic Mist*, *Private Bank*, *Titanium*, *Espresso*, *Oceanic Slate*, *Kyoto Matcha*, *Obsidian Gold*, and *AMOLED Pure* (legacy saved theme IDs migrate automatically).
  - Fixed unreadable `<select>` dropdown options on Android WebView, status pills, theme-gallery badges, and dark/light overlay contrast. All **176 theme color pairings** pass WCAG AA (`≥ 4.5:1`).
  - Replaced Unicode emojis across navigation, buttons, and quick-add chips with consistent stroke SVG icons.
- **Cleaner hierarchy, wording & editorial imagery**
  - Simplified Overview layout: clear primary spend anchor, inline Income / Net Balance / Savings Rate row, budget pace bar, 4 non-duplicated snapshot tiles, compact category mix preview, and plain-language observations.
  - Bundled 5 lightweight offline studio-lit editorial photographs (`hero`, `analytics`, `goals`, `assistant`, and `empty ledger`) right inside the APK and standalone web bundle (`INTERNET` permission is still not requested).
  - Matched SVG donut chart ring colors directly to active theme CSS variables (`--series-1` through `--series-8`).
  - Fixed mobile header wrapping/ordering across `390px` standard phones and `320px` compact/foldable cover screens.
  - Refreshed the app icon to a cleaner minimalist geometric bar mark.
