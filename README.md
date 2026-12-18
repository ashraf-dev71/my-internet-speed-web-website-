# NetPulse ⚡ - Internet Speed Test & Network Utility

> A modern, responsive, client-side Internet Speed Test and Network Utility Single Page Application (SPA) designed for zero-latency browser diagnostics and seamless hosting on **GitHub Pages**.

[![Deploy to GitHub Pages](https://github.com/ashraf-dev71/my-internet-speed-web-website-/actions/workflows/deploy.yml/badge.svg)](https://github.com/ashraf-dev71/my-internet-speed-web-website-/actions/workflows/deploy.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-cyan.svg)](https://opensource.org/licenses/MIT)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.8-blue.svg)](https://www.typescriptlang.org/)
[![Vite](https://img.shields.io/badge/Vite-6.2-646cff.svg)](https://vitejs.dev/)
[![TailwindCSS](https://img.shields.io/badge/TailwindCSS-4.1-38bdf8.svg)](https://tailwindcss.com/)

---

## ✨ v2.3.1 — Data Burner phone layout fixes

- Target/mode/connection pills now wrap on phones — every preset incl. **Custom…** fully visible, no clipped horizontal scroll.
- Burn confirm modal is clamped to the viewport with a scrolling body and always-visible Cancel / **Yes, burn it** actions.

## ✨ v2.3.0 — Data Burner page

- New separate page **#/data-burner** (bottom-nav **Burner**, top menu, and a button on the speed-test page): burn a chosen amount of expiring data through Cloudflare's speed endpoints — target presets 100 MB–10 GB + custom (0.1 MB–50 GB, 1 MB = 1,000,000 bytes), Download / Upload / Both modes, 1/2/4/8 parallel connections.
- Real byte counting only: download chunks are counted from the stream and discarded (nothing stored); upload chunks count only after the server acknowledges them. Claim-based target stop keeps overshoot to at most an in-flight chunk, and the final burned amount is the actual counted total.
- Live progress ring, real rolling speed, elapsed/ETA, pause/resume/stop, explicit billing-warning confirm before every burn, Data Saver / mobile-data detection, screen Wake Lock while burning, optional sound/vibrate on finish, and local burn history (`netpulse_burn_history_v1`).
- Honest limits: operator metering can differ slightly (overhead/rounding); on Wi-Fi it burns Wi-Fi data; background tabs may throttle. English UI. Existing speed test, host checker, history and all storage keys unchanged.
- Live at https://net-pulse.ashraf-dev71.tech/#/data-burner

## ✨ v2.2.1 — Host checker stale-result fix
- A new Host & IP lookup now clears the previous result panels and map pin immediately; on error (e.g. NXDOMAIN) only the honest error shows — no stale data from the last host, and the default own-network panel no longer refills after a search.
- Live at https://net-pulse.ashraf-dev71.tech/ (redeploy trigger after a transient GitHub Pages deploy failure).

## ✨ v2.2.0 — Bug-test fixes + improvements
- Bug fixes: previous result no longer shows through the next test; stale peak cleared; IPv6 host lookup works (compressed forms), NXDOMAIN/private IPs get honest errors instead of fake success, AAAA fallback; history header wraps on phones (Export/Clear reachable); share/PNG failures show a real error (no fake "+0 ms"); corrupt-history hardening; honest suggestions/verdicts (upload-aware grade); OSM attribution; real online/offline badge; creator page no scroll-jump; privacy text corrected; favicon + PWA manifest added.
- Improvements: live Ping → Download → Upload phase steps, count-up final number + ring completion glow (reduced-motion safe), plain-language verdict line, history best/average stats, R key to re-run, aria-live/progressbar/aria-pressed, safe-area bottom nav.

## ✨ v2.1.1 — Start button above the fold

Start/Stop and Quick/Full now sit immediately under the speedometer ring (visible without scrolling on desktop and phone), stat/network cards moved below; switching tabs retains the full last result and mode; gauge shows plain "Finished" after a test; Leaflet zoom controls are dark glass.

## ✨ v2.1.0 — Modern cool aurora redesign

Dark neon aurora theme (cyan → violet → pink), glowing conic speedometer ring driven only by the real measured speed, glass stat cards, gradient Start button and glass bottom nav across every page (history, host checker, creator, privacy, guide). Measurement engine, history key and all features unchanged; version is single-sourced from `package.json`.

## 🌟 Highlights & Features

- 🏎️ **Real measured speed test (v2.0)**: Download/upload are measured from actual bytes transferred to/from Cloudflare's anycast speed endpoints over parallel streams — no simulated bytes, estimated ratios, or fallback values. If measurement fails, the test says so.
- 🎮 **Bufferbloat grading**: Ping is measured idle *and* while the link is saturated; the increase is graded A–F (Waveform scale) with a plain-language gaming/call verdict.
- ⚡ **Quick / Full modes** with an up-front data-usage estimate and a mobile-data warning, plus measured MB used after the test.
- 📤 **Shareable results**: copy/share text or download a PNG result card; history chart compares download/upload/ping across your last tests, with vs-previous-test deltas.
- 🌍 **Automated IP & ISP Detection**: Instant lookup of public IP, Autonomous System Number (ASN), ISP, and approximate city/country.
- 🗺️ **Interactive Leaflet.js Host Checker**: Query any domain or IPv4/IPv6 with dark-mode OpenStreetMap interactive pin and radius visualization.
- 📊 **Local Test History & Analysis**: Persisted test history stored locally in browser with JSON export and instant connection tier grading (Gaming, 4K Streaming, Video Conferences).
- 📡 **Live Telemetry & Audio Feedback**: Real-time test activity stream with optional browser audio cues during download and upload measurements.
- 🔥 **Data Burner (v2.3.0)**: dedicated `#/data-burner` page to burn expiring mobile data (download/upload/both, byte-counted, auto-stop at target, billing warning first).
- 💻 **Dedicated Full Pages**: No clipping popups! Dedicated full page views for Creator Terminal, Privacy & Disclaimer, and GitHub Pages Deployment Guide.
- 🚀 **100% Client-Side & GitHub Pages Ready**: Zero backend requirements, relative base paths (`base: './'`), automated CI/CD workflow included, and zero mixed-content warnings.

## 🔬 How the test measures (v2.0 methodology)

| Phase | Method |
| --- | --- |
| Ping / jitter / loss | Repeated `GET https://speed.cloudflare.com/__down?bytes=0` probes (one warm-up probe excluded). Ping = median, jitter = mean successive difference, loss = failed probes %. |
| Download | Parallel streamed `GET /__down?bytes=N` (3 streams Quick / 4 Full) with adaptive chunk sizes. Final Mbps = real bytes in the sustained window after discarding the warm-up ramp. |
| Upload | Parallel `POST /__up` with adaptive payload sizes (2 streams Quick / 3 Full). Only server-acknowledged bytes are counted — never estimated. |
| Bufferbloat | Extra ping probes during download and upload. Grade from loaded − idle latency: A ≤5 ms, B ≤15, C ≤30, D ≤60, F >60. |
| Server | Cloudflare anycast routes to the nearest edge; the serving colo (from `cdn-cgi/trace`) is shown. No cosmetic server picker. |
| Overall grade | Download tier (A+ ≥100, A ≥50, B ≥25, C ≥10, D ≥4 Mbps), capped by ping (>35/60/100 ms), penalised for jitter >30 ms, loss ≥5%, bufferbloat delta >60 ms. |

**Data usage:** Quick up to ~90 MB, Full up to ~370 MB on very fast links (hard caps), usually far less; measured MB (acknowledged/transferred test bytes) is shown after every test. Careful on metered/mobile data.

**Honest limits:** a browser test against Cloudflare's nearest edge — results vary with Wi-Fi, device, time of day and routing, and measure your path to Cloudflare, not every server. Browser ping includes HTTP overhead, so it reads higher than ICMP ping. Upload counting is conservative (acknowledged bytes only).

> Earlier versions contained simulated/fallback values in the measurement path; v2.0 removed all of them, and v2.0.1 also replaced the standalone single-file test (which still simulated) with a real Cloudflare measurement. Pre-v2.0 history may not be comparable.

---

## 🌐 Live Website

Visit the deployed app at **[net-pulse.ashraf-dev71.tech](https://net-pulse.ashraf-dev71.tech/)**.
Every push to `main` runs the GitHub Actions workflow and publishes the Vite production build to GitHub Pages.

---

## 👨‍💻 Creator Information

- **Developer**: Ashraf hossen jubaed
- **GitHub**: [@ashraf-dev71](https://github.com/ashraf-dev71)
- **Email**: [ashrafhossenjubayed71@gmail.com](mailto:ashrafhossenjubayed71@gmail.com)
- **Role**: Front-End Web Developer & UI/UX Designer

---

## 🚀 How to Host on GitHub Pages (3 Easy Methods)

### Method 1: Automated GitHub Actions (Recommended)
This repository already includes `.github/workflows/deploy.yml`.

1. Push your repository to GitHub:
   ```bash
   git add .
   git commit -m "Deploy NetPulse to GitHub Pages"
   git push origin main
   ```
2. On GitHub, go to your repository **Settings** → **Pages**.
3. Under **Build and deployment** → **Source**, select **GitHub Actions**.
4. That's it! GitHub Actions will automatically build Vite and deploy the app to:
   ```
   https://<your-username>.github.io/<repo-name>/
   ```

For a custom domain, add a `CNAME` file to the repository root and configure the same domain under **Settings** → **Pages**.

---

### Method 2: One-Command CLI Deploy (`gh-pages`)
If you have local Node.js installed:

```bash
# 1. Install dependencies
npm install

# 2. Build and publish to gh-pages branch in 1 step
npm run deploy
```
Then in GitHub repository **Settings** → **Pages**, set branch to `gh-pages` / `/ (root)`.

---

### Method 3: Standalone Single-File (Zero-Build Vanilla)
If you don't want to use Node.js or npm at all:
1. Download or copy `public/standalone.html`.
2. Rename it to `index.html`.
3. Push or upload it directly to your GitHub repository root.
4. Set GitHub Pages Source to **Deploy from a branch** (`main` / `/ (root)`).

---

## 🛠️ Local Development

```bash
# Install dependencies
npm install

# Run local development server
npm run dev

# Typecheck and lint
npm run lint

# Compile production bundle
npm run build
```

The development server runs at `http://localhost:3000/`.

### Troubleshooting a Blank Screen

For the Vite build, GitHub Pages **Source** must be set to **GitHub Actions**.
Using **Deploy from a branch** serves the source `index.html`, which references
`/src/main.tsx` and does not include the compiled assets. After changing the
setting, push to `main` or run the deployment workflow again.

---

## 📄 License
This project is open-source and available under the [MIT License](LICENSE).
