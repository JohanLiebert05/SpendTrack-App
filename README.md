<p align="center">
  <img src="web/icon.svg" alt="SpendTrack icon" width="88" />
</p>

<h1 align="center">SpendTrack</h1>

<p align="center">
  A private, offline-first personal finance tracker for Android and the web.<br />
  No accounts, no bank linking, no cloud sync. Everything stays on your device.
</p>

<p align="center">
  <a href="https://github.com/JohanLiebert05/SpendTrack-App/releases/tag/v1.2.0"><img src="https://img.shields.io/badge/version-1.2.0%20(updated)-1d4ed8?style=flat-square" alt="Version 1.2.0 (Updated)" /></a>
  <img src="https://img.shields.io/badge/platform-Android%207.0%2B%20%7C%20Web-111827?style=flat-square" alt="Platform: Android 7.0+ | Web" />
  <img src="https://img.shields.io/badge/storage-100%25%20local-047857?style=flat-square" alt="Storage: 100% local" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-4b5563?style=flat-square" alt="License: MIT" /></a>
</p>

<p align="center">
  <sub>Built by Prajwal A Kambar</sub>
</p>

---

## Overview

SpendTrack is built around one practical question: *"How much did I spend this month, and am I on track?"*

Everything runs locally — plain HTML, CSS, and JavaScript on the web, and a lightweight Kotlin wrapper using `WebViewAssetLoader` on Android. Version `1.2.0` (Updated) adds an on-device PhonePe & Google Pay statement and screenshot analyzer with CSV/PDF report exports, alongside native high-refresh-rate (90Hz / 120Hz / 144Hz) mode selection, 12 WCAG-checked palettes, and offline editorial photography across each major section.

Release notes live in [RELEASE_NOTES.md](RELEASE_NOTES.md).

---

## Features

### Daily Tracking & Ledger
- **Expenses and Income** across 16 currencies (`INR`, `USD`, `EUR`, `GBP`, `JPY`, and more) with inline net balance and savings rate.
- **Built-in Math Calculator** for splitting bills or adding receipts directly inside the entry form (`1200 / 3`, `240 + 85 * 2`) using a safe expression parser.
- **Keyword Auto-Categorization** recognizes common notes (*Swiggy*, *Metro*, *Electricity*, *Apollo*, *Udemy*) and selects the matching category as you type.
- **Custom Quick-Add Presets** on the home screen for frequent items, with support for adding your own labels and default amounts.
- **Search, Filter & Undo** across categories, entry types, Needs/Wants, sort order, and undoable deletions.

### PhonePe & Google Pay Statement Reader
- **Screenshots, PDFs & CSVs** — select single or batch PhonePe/GPay screenshots (`PNG`/`JPG`/`WEBP`), statement PDFs, or CSV/TXT files (plus pasted text on the web).
- **Dual Offline Extraction (Android)** — reads selectable PDF text streams and `ToUnicode` CMaps directly first, then falls back automatically to `PdfRenderer` + bundled offline ML Kit Text Recognition (`16.0.1`) for scanned PDFs and screenshots on-device.
- **Zero-Hallucination Audit Trail** — every extracted row stores its verbatim source line, file name, extraction method, UTR/Transaction ID, and review flags. Missing dates are never invented, corrupted OCR amounts (like `₹1O0.00`) are rejected with a warning, and totals are reconciled against any printed `Total Debits` / `Total Credits` line.
- **Smart Filtering & Deduplication** — separates `FAILED`, `PENDING`, and `SELF_TRANSFER` entries from totals, removes duplicates across overlapping screenshots, and skips auto-selecting UTRs already present in your ledger.
- **Visual Report & Exports** — generates an Expense & Savings report (cover summary, debit/credit/savings KPIs, category donut, Needs/Wants/SIP mix, top merchants, editable verification table) with **CSV** and formatted **PDF Report** exports.

### Budgets, Goals & Fixed Bills
- **Monthly Budget & Pace Marker** with remaining amount, daily safe-to-spend, and an expected day-of-month pace line.
- **Category Caps** to set optional limits on individual categories.
- **Savings Goals** with target amounts, optional deadlines, and quick fund additions.
- **Recurring Bills & Subscriptions** with due-day alerts and one-tap logging into the current month's ledger.

### Analytics & Planning
- **Month-End Forecast** combining cumulative daily average, recent 5-day momentum, and unpaid recurring bills due this month.
- **Financial Health Score (0–100)** broken down across budget discipline, spending velocity, no-spend consistency, and Needs/Wants balance.
- **Charts with Table Twins** — 6-month trend bars, category donut & breakdown (synced to active theme series colors), and a daily spending strip, each with a direct table toggle.
- **Weekday Rhythm, 50/30/20 Split & Payment Channels** (`UPI`, `Card`, `Cash`, `Bank`, `Wallet`).
- **On-Device Money Assistant & Savings Simulator** for quick affordability checks, category comparisons, and 1-year / 5-year cutback projections.

### Screen & Device Support
- **Phones (`320px–767px`)** — bottom tab navigation, floating add button, bottom-sheet dialogs, compact header scaling for foldable cover screens, and cutout/gesture safe-area insets.
- **Tablets & Desktop (`768px–2560px+`)** — underline workspace tabs, multi-column card layout, an *All panels* view, and keyboard shortcuts (`N` to add, `/` to search, `←` / `→` to switch months).

---

## Themes

14 curated themes built on a single semantic token contract. All text, surface, button, and status-pill pairings are checked automatically for WCAG AA contrast (`≥ 4.5:1`):

| Group | Themes |
| :--- | :--- |
| **Core & Editorial** *(Light & Dark)* | Mercury, Editorial, Swiss Ledger, Graphite, Nordic Mist |
| **Heritage & Craft** *(Light & Dark)* | Private Bank, Titanium, Espresso, Oceanic Slate, Kyoto Matcha |
| **Signature & Dark** | Pixel 32-Bit *(Light & Dark + custom pixel art)*, Cyberpunk *(obsidian cyan grid + custom renders)*, Obsidian Gold, AMOLED Pure |

---

## Project Layout

```text
SpendTrack-App/
├── android/                        # Kotlin wrapper (minSdk 24, targetSdk 35, 120Hz display mode)
│   ├── app/src/main/
│   │   ├── assets/www/             # Offline web files & bundled editorial images
│   │   ├── java/com/prajwal/spendtrackpro/
│   │   │   ├── MainActivity.kt     # 120Hz mode selection, insets, SAF exports, PrintManager PDF
│   │   │   ├── SpendTrackBridge.kt # JS bridge for haptics, device lock, status bars, share, picker
│   │   │   └── StatementExtractor.kt # Offline PDF text/CMap extractor + bundled ML Kit OCR
│   │   └── res/                    # Minimalist adaptive icon, launcher shortcuts, FileProvider
│   └── keystore.properties.example # Template for local release signing
├── web/
│   ├── assets/                     # Compressed offline editorial, pixel & cyberpunk images (12 files, 702 KB)
│   ├── index.html                  # App markup & inline SVG icons
│   ├── styles.css                  # Compositor-friendly layout & 12 theme palettes
│   ├── app.js                      # Ledger logic, forecasting, charts, native bridge hooks
│   ├── statement-parser.js         # Deterministic PhonePe/GPay parser & browser PDF reader
│   ├── statement-test.js           # Zero-hallucination parser test suite (9 tests)
│   ├── build.js                    # Bundles single-file spendtrack.html with inlined images
│   ├── server.js                   # Optional zero-dependency static server
│   └── smoke-test.js               # Headless checks + WCAG AA contrast verifier
├── RELEASE_NOTES.md
└── LICENSE
```

---

## Building from Source

### Web

```bash
# Run statement parser tests (9 tests)
node web/statement-test.js

# Run headless functional checks + WCAG AA contrast audit
node web/smoke-test.js

# Build standalone single-file web/spendtrack.html
node web/build.js

# Optional local dev server at http://localhost:4500
node web/server.js
```

### Android APK

Requires JDK 17+ and Android SDK (`compileSdk 36`).

1. Sync `web/` (`index.html`, `styles.css`, `app.js`, `statement-parser.js`, `icon.svg`, `manifest.webmanifest`, `sw.js`, and `assets/`) into `android/app/src/main/assets/www/`.
2. *(Optional)* Copy `android/keystore.properties.example` to `android/keystore.properties` for release signing. Without it, release builds use debug signing automatically.
3. Build:

```bash
cd android
./gradlew assembleRelease
```

Signed APKs and standalone web bundles are published on the [Releases](https://github.com/JohanLiebert05/SpendTrack-App/releases) page.

---

## Privacy & Permissions

SpendTrack's own `AndroidManifest.xml` only declares `VIBRATE` (subtle haptic feedback for taps and passcode entry). The bundled ML Kit OCR dependency (`com.google.mlkit:text-recognition:16.0.1`) transitively merges `INTERNET` and `ACCESS_NETWORK_STATE` via Google's `datatransport` library, though SpendTrack's own code makes zero network requests and all parsing, OCR, and reporting run locally on your device.
- All financial data stays local on your device and is only exported when you choose JSON, CSV, Share, or PDF Report.

---

## License

Released under the [MIT License](LICENSE).
