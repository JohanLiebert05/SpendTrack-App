# Version 1.1.0

First Android + Web release of SpendTrack.

### Highlights
- **Android APK (`minSdk 24` – `targetSdk 35`)**: Packaged with Kotlin and AndroidX `WebViewAssetLoader`, native system-bar color syncing, hardware back-button routing, haptic feedback, native file picker/share sheet, `PrintManager` PDF statement export, home-screen app shortcuts, and Android device-credential / biometric unlock.
- **Adaptive layout for all screen sizes**: Dedicated mobile bottom-tab shell with floating quick-add button and bottom-sheet forms (`280px–767px`), scaling up to tablet split-screen and wide desktop multi-column layouts (`768px–2560px+`).
- **24 themes**: Added 11 professional and dark-luxury themes (*Executive Slate*, *Swiss Editorial*, *Nordic Frost*, *Emerald Private Bank*, *Graphite Pro*, *Obsidian Luxe 24K*, *Titanium Ultra*, *Monaco Yacht*, *Royal Velvet*, *Espresso Leather*, *Sapphire Crystal*) alongside the original 13 glass, organic, and AMOLED palettes.
- **Expanded financial tools**:
  - Income tracking, net cashflow, and monthly savings rate alongside expense tracking.
  - Inline arithmetic calculator inside the amount input (`240 + 85 * 2`, `1200 / 3`) without `eval()`.
  - Per-category monthly spending caps, savings goals, and recurring bill reminders with one-tap paid logging.
  - Blended 5-day velocity month-end forecast, 4-factor financial health score, 50/30/20 Needs/Wants/Savings breakdown, weekday intensity heatmap, and payment-channel tracking (`UPI`, `Card`, `Cash`, `Bank`, `Wallet`).
  - On-device financial query assistant and What-If cutback simulator.
  - Optional 4-digit PIN lock and JSON / CSV / printable statement exports.
