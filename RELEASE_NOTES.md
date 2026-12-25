# Version 1.2.0 (Updated)

Updated `v1.2.0` build adding an **on-device PhonePe & Google Pay statement and screenshot analyzer** alongside the 120Hz rendering, theme, and layout overhaul.

### New in this update
- **PhonePe & Google Pay Screenshot + PDF Statement Reader (`Statements` tab)**
  - **Dual offline extraction engine (Android):** exact PDF vector text & `ToUnicode` CMap decoding (`FlateDecode` streams) first for zero OCR errors, with automatic fallback to `PdfRenderer` + **bundled offline ML Kit Text Recognition (`16.0.1`)** for scanned PDFs and PNG/JPG/WEBP screenshots. SpendTrack's own code makes zero network requests (note: ML Kit transitively merges `INTERNET` and `ACCESS_NETWORK_STATE` via Google's `datatransport` library, though OCR itself runs fully offline using the bundled model).
  - **Zero-hallucination design:** every parsed entry stores its exact verbatim source line, file name, OCR/PDF method, UTR/Transaction ID, status, and confidence level. Missing dates are never invented, unreadable OCR digits (such as `₹1O0.00`) are rejected with an explicit warning, and ambiguous entries are highlighted for review before import.
  - **Exact real-world PhonePe & Google Pay statement parsing:** handles PhonePe multi-line wrapped merchant names (e.g., `KALYANA KARNATAKA ROAD TRANSPORT CORPORATION`, `STATE PROJECT MONITORING UNIT UNIFIED AND UNIVERSITY COLLEGE`), strips trailing `DEBIT`/`CREDIT`/`₹` labels, parses Google Pay `Received from` blocks correctly even when `Paid to <Bank> XXXX` appears inside the same block, reconciles Google Pay's header `Sent` / `Received` summary totals per-file (so combined PhonePe + GPay uploads never produce false mismatches), preserves timestamps (`HH:MM`), adds PDF `Tm` positioning support, and raises scanned PDF OCR ceiling to `150` pages.
  - **Automatic filtering & UTR-strict deduplication:** isolates `FAILED`, `PENDING`, and `SELF_TRANSFER` entries so they do not inflate totals, deduplicates strictly by UTR/Transaction ID when present (so multiple genuine same-day payments of the same amount, like two `₹18` BMTC rides, are always preserved!), and skips auto-selecting transactions whose UTR already exists in your ledger.
  - **Mathematical reconciliation:** compares extracted debit/credit sums against any printed `Total Debits` / `Total Credits` line inside the statement PDF and reports either an exact match or the precise difference.
  - **Visual Expense & Savings Report:** displays editorial cover imagery, debit/credit/net savings/avg daily spend KPIs, category donut and share bars, Needs/Wants/SIP cashflow breakdown, top merchants ranking, and an editable row-by-row audit table.
  - **Exports:** export the full analyzed report with source evidence as **CSV**, or generate a formatted **PDF Report** (with embedded cover imagery, inline SVG category donut, reconciliation summary, top merchants, and itemized ledger) via Android `PrintManager`.
  - **Browser support:** standalone web version supports selectable PDF statements (`DecompressionStream`), CSV/TXT upload, and pasted statement text.

### Included from v1.2.0
- **Two new Signature themes with bespoke artwork (14 total WCAG AA verified themes):**
  - **Pixel 32-Bit (Light & Dark):** warm rice-cartridge cream light mode with sunlit isometric pixel-art studio desk & brass crank calculator, and midnight CRT amber dark mode with twilight stone terrace pixel art, crisp `2px` ink borders, offset pixel shadows, subtle dither grid, and crisp monospace numerals.
  - **Cyberpunk (Always-Dark):** obsidian blue-black carbon micro-grid, hairline top-edge electric cyan light-slit borders, monospace telemetry labels, restrained cyan/amber/emerald palette, and bespoke rain-streaked Neo-Tokyo monolith artwork.
- Native highest-refresh-rate display mode selection (90Hz / 120Hz / 144Hz where supported) and compositor-only animations.
- Consistent stroke SVG icons, 12 offline bundled theme & section images, minimalist app icon, and fixed `320px`–`390px` mobile header/navigation layouts.
