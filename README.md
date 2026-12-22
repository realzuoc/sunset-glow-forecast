# RosySky · 霞光观测台

**Precision global sunrise & sunset glow (火烧云) forecasting observatory** — combining 2D Earth-curvature parabolic ray tracing, CAMS 550 nm aerosol vertical extinction profiles, dual-model NWP atmospheric soundings (NOAA GFS 0.25° & ECMWF IFS), and live interactive Windy Map Forecast visualization.

Live site (GitHub Pages): **https://realzuoc.github.io/sunset-glow-forecast/**

---

## Scientific Methodology

Built on the quantitative atmospheric optics methodology of the 4-chapter [*火烧云定量预报速成* (SunsetBot Tutorial)](https://www.sunsetbot.top/halo/category/huo-shao-yun/):

1. **Solar Ephemeris & Shadow Kinematics** (`src/engine/astronomy.ts`)
   - High-precision NOAA/Meeus apparent sunrise & sunset timing (`-0.833°` horizon with refraction), Golden Hour (`-4°..+6°`), Blue Hour (`-6°..-4°`), solar azimuth, and terminator linear speed:
     $$v = -R \frac{\mathrm{d}\phi}{\mathrm{d}t}, \quad R = 6371.393\text{ km}$$
2. **Aerosol Extinction & Optical Equivalent Horizon** (`src/engine/aerosol.ts`)
   - Models exponential vertical 550 nm extinction $\beta(h) = \beta_0 e^{-h/h_a}$ normalized to CAMS `aerosol_optical_depth` along the 0–450 km sunward ray corridor, with boundary-layer scale height $h_a \in [0.5, 4.0]\text{ km}$ and hygroscopic humidity swelling.
   - Computes Optical Equivalent Surface Height $h_x = h_a \ln(\beta_0 / 0.02)$ ($\beta_x = 0.02\text{ km}^{-1}$) and corrected cloud base $h_{CB,\text{eq}} = \max(0, h_{CB} - h_x)$.
3. **2D Earth-Curvature Parabolic Ray Tracing & Radiative Transfer** (`src/engine/raytracer.ts`)
   - Samples 16 atmospheric columns (`-100 km` to `+650 km` along the sunrise/sunset azimuth) across 11 pressure levels (`1000`–`150 hPa`) to construct a continuous `0–18 km` cross-section.
   - Integrates 3-band spectral optical depth (`650 / 550 / 450 nm`: Rayleigh $\lambda^{-4}$ + Mie aerosol + upstream cloud blocking + viewing-path extinction) across parabolic solar trajectories $h(l, t) = (l - vt)^2 / (2R)$ from `-5` to `+35` min into twilight.
   - Converts transmitted 5500 K blackbody sunlight to physically simulated **sRGB sky color progression (`晚霞比色卡`)** and SunsetBot-calibrated **9-tier Vividness Index (`0.00–2.50`)** + Glow Probability %.
4. **Cloud Genus, Secondary Optics & 4-Factor Uncertainty** (`src/engine/meteorology.ts`)
   - Classifies WMO cloud genera (`As`, `Cs`, `Ac`, `Ci`, `Sc`, `Cu`, `Cb`, `St`, `Clear`) using cloud base, thickness, `-20°C / -38°C` glaciation thresholds, and CAPE/precipitation.
   - Flags secondary optical phenomena: **Sun Pillars (`日柱`)**, **Ice Halos (`冰晕`)**, **Crepuscular Rays (`云隙光`)**, **Mammatus (`乳状云`)**, **Iridescence (`虹彩`)**, and **Virga Rainbows (`晚霞彩虹`)**.
   - Evaluates SunsetBot's 4 uncertainty criteria: cloud saturation margin ($T - T_d$), cloud-edge RH gradient, along-azimuth cloud-level wind speed (`<15 / 15–30 / >30 m/s`), and upstream blocking clutter.

---

## Key Features

- **72-Hour Twilight Outlook (6 Events)**: Today, Tomorrow, and Day +2 Sunrise & Sunset cards with Vividness Index, Glow Probability %, simulated sRGB sky gradient preview, dominant cloud genus, CAMS AOD grade, and GFS vs ECMWF agreement delta.
- **Interactive Windy Map Integration**: Live Windy Map Forecast API (`wind`, `temp`, `pressure`, plus cloud layers on Pro keys) with upper-air altitude levels (`Sfc`, `850h`, `700h`, `500h`, `300h`), live Weather Picker telemetry, custom 650 km geodesic solar azimuth ray + 16 cloud-coded sample nodes, illuminated zone highlight, and click-anywhere global forecasting.
- **Interactive 2D Atmospheric Cross-Section (`大气截面图`)**: HiDPI Canvas (`-100..+650 km × 0–18 km`) with bilinear RH/Cloud heatmap, `0°C / -20°C / -40°C` isotherms, `0.01 / 0.02 / 0.05 / 0.10 km⁻¹` aerosol contours, observer sightlines, hover probe, and Play/Pause animated parabolic solar ray scrubber.
- **Glow Timeline, Sounding & Aerosol Lab**: Synchronized `霞光时序 & 晚霞比色卡` luminance chart, local `T / Td / Cloud / Wind` vertical sounding (`1000–150 hPa`), `0–6 km` 550 nm aerosol extinction curve with $h_x$ horizon marker, 16-station ray-path telemetry table, and side-by-side GFS vs ECMWF comparison matrix.
- **Bilingual Observatory UI (`EN / 中文`)**: Full English and Simplified Chinese localization, global city / coordinate search, browser geolocation, URL query sharing, and configurable Windy API key in Settings.

---

## Refresh schedule and cached forecasts

[GitHub Actions](https://github.com/realzuoc/sunset-glow-forecast/actions/workflows/update-forecasts.yml) targets **00:00, 04:30, 09:00, 13:30 and 15:30 JST**. GitHub [can delay or drop scheduled events](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule). Additional checks at 7, 22, 37 and 52 minutes past each hour skip weather requests and builds when all 15 cities are current. The [published manifest](https://realzuoc.github.io/sunset-glow-forecast/data/manifest.json) records each city's actual generation time. Its overall timestamp is the oldest city in the set.

The [catalog](src/services/japanCities.ts) drives both the preset buttons and the scheduled updates. Pushes to `main`, automatic refreshes and manual runs share a single Pages deployment workflow. It restores valid published files, refreshes missing or outdated cities, and checks the complete set before deployment. Use **Run workflow** with a comma-separated list such as `tokyo,shanghai` to refresh specific cities, or leave it blank to request a full batch. A prolonged HTTP 429 stops the batch. Scheduled checks retry cities that still need updating. A previous forecast less than 24 hours old can be used during a delay.

The public batch samples 13 distinct coordinates for both weather models and CAMS, then interpolates to the 16-column grid. With a configured `OPEN_METEO_API_KEY` repository secret, the batch uses the customer endpoints and 17 coordinates. An extra day of data lets open tabs show three local calendar days through midnight, including the hour between midnight in Japan and midnight in China.

Locations within 25 km of a preloaded station use its published weather. Other searches reuse the closest compatible forecast within 12 km of the original lookup in the current JST window. Solar timing is recalculated at the requested coordinates. These live results are stored in IndexedDB in the same browser profile, with local storage and memory fallbacks. Separate browsers share only the 15 published stations. A labeled regional estimate up to 120 km away is a fallback when live data is unavailable.

## Local Development

Use Node.js 22.18 or later on the Node 22 line. Snapshot files are generated outputs. Restore the current published set for local development without making live weather requests.

```bash
npm ci
npm run generate:snapshots -- --restore
npm test        # Run weather, calendar, cache and deployment tests
npm run lint    # Run oxlint
npm run dev     # Start local dev server
npm run build   # Type-check & build production bundle
```

### Windy API Key Security Note
The Windy Map Forecast API key runs client-side in the browser (`windyInit`). For production hosting on GitHub Pages, you can restrict your key's allowed domain to `realzuoc.github.io` in the [Windy API Keys portal](https://api.windy.com/keys), or override the key anytime via the **Settings (⚙)** popover in the app header.

## Credits
- Atmospheric forecasting physics & classifications: [SunsetBot (`sunsetbot.top/halo/`)](https://www.sunsetbot.top/halo/)
- Meteorological & air quality data: [Open-Meteo](https://open-meteo.com/) (NOAA GFS, ECMWF IFS, Copernicus CAMS)
- Interactive meteorological map: [Windy Map Forecast API](https://api.windy.com/)
