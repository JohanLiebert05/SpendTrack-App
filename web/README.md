# SpendTrack

A simple, smart, private finance tracker personalized for **Prajwal A Kambar**
that answers one question first: **“How much did I spend this month?”**

- Work with numbers that a casual service can't handle — no sign-up, no server
  storage, no accounts. Expenses live in **your browser** (localStorage).
- Add or edit an expense with amount, auto-suggested category, note, and date.
- Monthly budget goal with pace marker, remaining balance, and daily safe-to-spend.
- Live smart insights: month-end forecast, category spikes, no-spend streaks,
  weekend vs. weekday patterns, and likely recurring bills.
- Search and filter transactions by note, category, date, or amount.
- See this month's total, today's spend, daily average, your biggest category,
  and how you compare to last month.
- A 6‑month spending trend, category breakdown, and daily spending strip — each
  with a table view.
- Navigate any month with the ‹ › arrows (or the ← → keys).
- Thirteen themes: **Clean**, **M3 Express**, **Pixel**, **Liquid iOS**,
  **Sakura Glass**, **Solar Gold**, **Matcha**, and **Deep Ocean** (each with
  light and dark mode), plus five always-dark signature themes
  (**Intergalactic** space galaxies + Liquid Glass, **Black Hole**, **Aurora**,
  **Synthwave**, and **Cyberpunk**), while keeping category swatches CVD‑safe.
- Financial Health Score (0–100), anomaly/unusual purchase alerts, projected
  budget overrun date, one-tap quick-add presets, interactive breakdown
  filtering, and CSV + JSON export.
- Export / import your data as JSON, or load sample data to explore.

## Run it

Easiest (phone or desktop): open `spendtrack.html` in a browser. No server needed.
After editing the source files, rebuild it with `node build.js`.

Or run the server:

```bash
cd /workspace/quiet-bose
node server.js
```

Then open **http://localhost:4500** in your browser.

Any static file server works (this is plain HTML/CSS/JS); `server.js` is just a
zero‑dependency convenience. To use a different port:

```bash
PORT=8080 node server.js
```

## Files

| File        | What it is                                   |
|-------------|----------------------------------------------|
| `index.html`| Page structure                               |
| `styles.css`| Design tokens (light/dark) + components      |
| `app.js`    | Data model, rendering, charts, interactions  |
| `server.js` | Zero‑dependency static host                  |

## How spending is counted

- Every expense belongs to a day. The **month** that matters is the month of the
  expense's date — not the day you typed it in.
- The dashboard always shows one calendar month. “Today” jumps back to the
  current month; ‹ › browse history (additions work backwards too).
- Daily average divides month‑to‑date spend by the number of days elapsed so far
  (for the current month) or by the full month length.
- Delta vs last month compares totals of the two calendar months.

## Data privacy

All data stays in the browser's localStorage on this device. Export a JSON file
to back up or move data; Import replaces the current data with the file's.