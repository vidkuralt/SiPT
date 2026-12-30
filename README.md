# SiPT – Slovenian Public Transport

**Slovenski iskalnik potniškega transporta.** A fast, installable web app (PWA) for trains, intercity buses and city buses in Slovenia. Plain HTML, CSS and JavaScript: no build step, no backend, no API keys.

## What it does

- **Povezave** – journey search across trains, intercity and city buses, with transfers, walking, live delays and warnings when a connection is at risk
- **Postaje** – departures and arrivals for any stop, refreshed every 30 seconds; stops with poles on both sides of the road are split by direction, and poles listed by two timetables are merged ("towards Ljubljana AP")
- **V živo** – map and list of vehicles on the road, sorted by delay, with a stop-by-stop view of each trip
- List and map side by side on computers, tablets and unfolded foldable phones; on a regular phone a button shows the stop on the map
- Nine languages: Slovenian, English, German, Spanish, French, Italian, Czech, Polish and Croatian
- Saved routes and stops, shareable links, dark mode, and the last loaded results when offline

## Publish on GitHub Pages

1. Push this folder to a public GitHub repository.
2. Open **Settings → Pages**, choose **Deploy from a branch**, then `main` and `/ (root)`.
3. The app appears at `https://<user>.github.io/<repository>/` after a minute or two.

All paths are relative, so the repository can have any name.

## Run locally

```bash
python -m http.server 8000
```

Open <http://localhost:8000>. Opening `index.html` directly does not work, because browsers block JavaScript modules on `file://`. The service worker is registered on HTTPS only, so offline mode is tested on the published site.

## Data

| Data | Source |
| --- | --- |
| National timetable (trains, intercity buses) | [NAP](https://www.nap.si) / IJPP, CC BY-SA 4.0 |
| City timetables | LPP, Marprom, Celebus and other city operators |
| Journey planning, departures, delays | [Transitous](https://transitous.org) (MOTIS API) |
| GPS positions | [brezavta.si](https://brezavta.si) / oJPP (beta API) |
| Map | [OpenStreetMap](https://www.openstreetmap.org/copyright) |

The NAP feed itself needs a registered account and cannot be read from a browser, so the app uses Transitous, which imports it.

**Positions.** A vehicle with a GPS fix newer than three minutes is drawn where it is. Every other vehicle is placed between two stops using its timetable and current delay. In the list a pulsing dot marks a GPS fix and a hollow ring an estimate; on the map estimated vehicles have a dashed border.

**Fair use.** Transitous is run by volunteers for open-source, non-commercial apps. Keep the source link visible, keep the repository public, and [contact them](https://transitous.org/api/) before exceeding about 720 journey searches a day. The brezavta.si API is a beta without published guarantees; if it stops answering, the app falls back to estimated positions.

## Code

| File | Purpose |
| --- | --- |
| `js/app.js` | Views, routing, refresh loops |
| `js/api.js` | All network requests and clean-up of duplicates |
| `js/map.js` | Leaflet map and moving vehicles |
| `js/combo.js` | Place and stop picker |
| `js/i18n.js` | Translations, one row per text |
| `js/util.js` | Formatting, categories, geometry |
| `sw.js` | App shell cache for offline use |

## License

Code: [MIT](LICENSE). Bundled: Leaflet (BSD-2-Clause), Barlow (OFL-1.1). Timetable data keeps its own licences. Not affiliated with any transport operator.
