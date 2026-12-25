<p align="center">
  <img src="web/icon.svg" alt="SpendTrack icon" width="96" />
</p>

<h1 align="center">SpendTrack</h1>

<p align="center">
  A private, offline-first personal finance tracker for Android and the web.<br />
  No accounts, no cloud sync, and no external trackers. Everything stays on your device.
</p>

<p align="center">
  <a href="https://github.com/JohanLiebert05/SpendTrack-App/releases/tag/v1.1.0"><img src="https://img.shields.io/badge/version-1.1.0-1d4ed8?style=flat-square" alt="Version 1.1.0" /></a>
  <img src="https://img.shields.io/badge/platform-Android%207.0%2B%20%7C%20Web-0f172a?style=flat-square" alt="Platform: Android 7.0+ | Web" />
  <img src="https://img.shields.io/badge/storage-100%25%20local-059669?style=flat-square" alt="Storage: 100% local" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-475569?style=flat-square" alt="License: MIT" /></a>
</p>

<p align="center">
  <sub>Built by Prajwal A Kambar</sub>
</p>

---

## Overview

SpendTrack started around one straightforward question: *"How much did I actually spend this month?"*

Most finance apps ask you to create an account, link bank feeds, or sit through onboarding before letting you log a coffee. SpendTrack keeps the entire ledger local on the device. On the web it runs as plain static HTML/CSS/JS (plus a single-file bundle you can open directly in any browser), and on Android it runs inside a thin Kotlin shell backed by `WebViewAssetLoader`, native file exports, PDF printing, and optional biometric lock.

Release notes for the current build live in [RELEASE_NOTES.md](RELEASE_NOTES.md).

---

## What's Inside

### Ledger & Everyday Entry
- **Expenses and Income** — log daily expenses or incoming cash (salary, stipend, freelance, refunds) across 16 currencies (`INR`, `USD`, `EUR`, `GBP`, `JPY`, and others).
- **Inline Math Input** — type arithmetic directly when splitting bills (`1200 / 3`, `240 + 85 * 2`) using a small recursive-descent parser rather than `eval()`.
- **Keyword Auto-Categorization** — recognizes common merchants and notes (for example *Swiggy*, *Metro*, *Electricity*, *Apollo*, *Udemy*) and pre-selects the matching category while you type.
- **Custom Quick-Add Chips** — one-tap presets on the home view for frequent purchases, with support for adding your own presets and default amounts.
- **Search & Multi-Filter** — filter any month by search text, category, transaction type, or Needs/Wants classification, and undo accidental deletions from the toast bar.

### Budgets, Goals & Recurring Bills
- **Monthly Budget & Pace Line** — tracks remaining balance, expected day-of-month pace, and daily safe-to-spend allowance.
- **Category Guardrails** — optional per-category monthly caps so single categories (like dining out or shopping) don't quietly eat the whole budget.
- **Savings Goals** — set target amounts and optional deadlines for specific funds and log incremental contributions.
- **Subscriptions & Fixed Bills** — keep track of monthly or yearly commitments with due-day alerts and a one-tap *Log Paid* action that writes the entry into the current month's ledger.

### Analytics & Forecasting
- **Blended Velocity Forecast** — estimates month-end spending by combining cumulative daily average, 5-day recent momentum, and unpaid recurring bills still due in the month.
- **Health Score (0–100)** — weighted across four transparent sub-metrics: budget discipline, month-over-month velocity, no-spend consistency, and Needs/Wants ratio.
- **Charts with Accessible Table Twins** — 6-month trend bars, category breakdown with SVG ring chart, and a daily spending strip; every chart has a direct table toggle so numbers don't depend on hover tooltips.
- **50/30/20 & Weekday Rhythm** — breaks spending into Needs, Wants, and Savings, maps spending intensity by day of the week, and summarizes payment channels (`UPI`, `Card`, `Cash`, `Bank`, `Wallet`).
- **On-Device Query Tool & What-If Slider** — check purchase affordability against your remaining guardrail, compare categories with last month, or model 1-year and 5-year savings from trimming discretionary spend.

### Adaptive Screen Support
- **Compact & Foldable Phones (`280px–767px`)** — bottom navigation bar, thumb-reachable floating action button, bottom-sheet dialogs, and display-cutout safe-area handling.
- **Tablets, Split-Screen & Desktop (`768px–2560px+`)** — segmented workspace navigation, multi-column grid, a *Full Canvas* mode showing all modules at once, and keyboard shortcuts (`N` to add, `/` to search, `←` / `→` to change months).

---

## Themes

SpendTrack ships with **24 themes** that restyle surfaces, typography, borders, and Android system bars while preserving color-vision-deficiency-safe category swatches:

| Group | Included Themes |
| :--- | :--- |
| **Professional** *(Light & Dark)* | Executive Slate, Clean Minimal, Swiss Editorial, Nordic Frost, Emerald Private Bank, Graphite Pro |
| **Luxury** *(Dual & Dark)* | Obsidian Luxe 24K, Titanium Ultra, Monaco Yacht, Royal Velvet, Espresso Leather, Solar Gold, Sapphire Crystal |
| **Glass & Organic** *(Light & Dark)* | Liquid iOS Glass, M3 Expressive, Sakura Glass, Deep Ocean, Matcha Paper |
| **AMOLED & Signature** | Intergalactic, Black Hole (AMOLED), Aurora Borealis (AMOLED), Synthwave, Cyberpunk, Pixel 8-Bit |

---

## Project Layout

```text
SpendTrack-App/
├── android/                        # Native Android Kotlin wrapper (minSdk 24, targetSdk 35)
│   ├── app/src/main/
│   │   ├── assets/www/             # Bundled offline web assets loaded via WebViewAssetLoader
│   │   ├── java/com/prajwal/spendtrackpro/
│   │   │   ├── MainActivity.kt     # Insets, file picker, SAF export, PrintManager PDF, back nav
│   │   │   └── SpendTrackBridge.kt # @JavascriptInterface bridge for haptics, auth, bars, share
│   │   └── res/                    # Adaptive vector icon, launcher shortcuts, FileProvider paths
│   └── keystore.properties.example # Template for local release signing
├── web/
│   ├── index.html                  # Application markup & dialogs
│   ├── styles.css                  # Responsive breakpoints & 24 theme token sets
│   ├── app.js                      # Ledger logic, charts, forecasting, and native bridge hooks
│   ├── build.js                    # Bundles index.html + styles.css + app.js -> spendtrack.html
│   ├── server.js                   # Optional zero-dependency Node static dev server
│   └── smoke-test.js               # Headless verification script (61 assertions)
├── RELEASE_NOTES.md
└── LICENSE
```

---

## Building from Source

### 1. Run or Bundle the Web App

No npm install is required; the web build uses plain Node built-ins.

```bash
# Run headless verification checks
node web/smoke-test.js

# Bundle into a single standalone HTML file (web/spendtrack.html)
node web/build.js

# Optional: start local static server at http://localhost:4500
node web/server.js
```

### 2. Build the Android APK

Prerequisites: JDK 17+ and the Android SDK (`compileSdk 36`).

1. Copy the latest web files into `android/app/src/main/assets/www/` (`index.html`, `styles.css`, `app.js`, `icon.svg`, `manifest.webmanifest`, `sw.js`).
2. *(Optional for custom release signing)* Copy `android/keystore.properties.example` to `android/keystore.properties` and point it to your `.jks` file. Without `keystore.properties`, the release task falls back to debug signing so fresh clones still build cleanly.
3. Build from the `android/` directory:

```bash
cd android
./gradlew assembleRelease
```

The generated APK is written to `android/app/build/outputs/apk/release/`. Prebuilt signed binaries are available on the [Releases](https://github.com/JohanLiebert05/SpendTrack-App/releases) page.

---

## Android Permissions & Privacy

SpendTrack does not request `INTERNET` permission in `AndroidManifest.xml`.
- `VIBRATE` — subtle haptic feedback on button presses and PIN entry.
- All records, budgets, goals, and preferences live locally on your device. Backups are exported explicitly by you as `.json`, `.csv`, or printable PDF statements.

---

## License

Released under the [MIT License](LICENSE).
