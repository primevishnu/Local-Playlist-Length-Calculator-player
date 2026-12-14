# Playlist Analyzer

A local-first browser app and built-in media player for calculating playlist runtimes at any playback speed, planning study schedules, watching videos with auto-hiding cinema controls, and tracking your progress in a lightweight SQLite database (with automatic browser IndexedDB fallback).

Everything stays strictly on your machine — no video files are ever uploaded or sent over the internet.

---

## Features

### Appearance

Choose a design on the welcome screen or open **Appearance** in the header. On narrow screens, use the palette icon. Select a preview or use the arrow keys to compare designs. Press Escape to close the picker. Changes apply immediately and the browser remembers your choice for that address. Opening the HTML file directly and using the local server have separate preferences.

| Design | Style |
| --- | --- |
| Leonardo (default) | A rotating 3D carousel and an offline gallery of 17 works and studies |
| Sistine | Burgundy, gilded frames, Renaissance lettering and a fresco detail |
| Orbit | Midnight blue with a sun, a crescent moon and constellations |
| Afterglow | A cinematic sunset over a mountain lake |
| Folio | An illustrated landscape, warm paper and serif headings |
| Signal | A compact dark dashboard with a luminous waveform |
| Pearl | The original light palette and crimson controls |

All artwork ships with the app. In Leonardo, drag or swipe the carousel, select a side panel or use the arrow keys to browse. Select the center painting or its title to open the full gallery. The gallery also opens from **Gallery** in the dashboard header. It shares the current artwork and six-second interval with the carousel. Use the pause button to hold a work, and Escape to close the gallery. The [artwork credits](ARTWORK.md) link to the sources for both Renaissance designs.

Use **Appearance → Motion** to switch off the slideshow and decorative motion across all themes. The initial setting follows your device’s reduced-motion preference. Playback suspends background animations and the carousel timer.

### 1. Playlist Duration & Custom Playback Speeds
* **Instant local folder scanning**: Open or drag-and-drop any video folder (including nested course subfolders). Supports `.mp4`, `.m4v`, `.webm`, `.mkv`, `.avi`, `.mov`, `.wmv`, `.flv`, `.mpg`, `.mpeg`, `.ts`, `.m2ts`, `.3gp`, and `.ogv`.
* **yt-dlp metadata support**: Automatically picks up `.info.json` sidecar files for cleaner titles, channel names, upload dates, and durations (even if a browser cannot natively decode a file).
* **Custom speed studio (`0.25x` – `16x`)**:
  * Interactive slider (`0.25x` – `5x`), exact numeric input (`0.25x` – `16x`), and `±0.05x` step buttons.
  * Save frequently used custom speeds as clickable **Preset chips** (`+ Preset`).
  * **Per-video pinned speeds**: Override the global playlist speed for individual videos; dashboard cards, table runtimes, and Study Planner forecasts automatically factor in each video's effective speed.
* **Duplicate & range tools**: Flags likely duplicate copies (matching size and duration) and lets you calculate runtimes, mark watched, or start playback for any `#from – #to` video range.

### 2. Built-In Video Player with Auto-Hiding Overlay
* **Cinema-style auto-hiding controls**: The bottom play bar and top header smoothly fade out after **2.5 seconds** of no pointer, touch, or keyboard movement while playing (even if the cursor stops inside the bottom bar) with zero video resize or layout jump, and wake immediately on movement. Controls stay visible while paused, ended, scrubbing, focused in inputs, or while the Notes & Bookmarks drawer is open.
* **Custom integrated playback bar**: Scrubbable timeline with hover timestamp preview, yellow timeline bookmark markers, Play/Pause, Previous/Next, persisted Volume/Mute, inline custom speed controls, Picture-in-Picture, and Fullscreen (`F`).
* **Smart resume & Up Next**: Remembers playback position per video, auto-marks videos watched past 95%, logs real vs. speed-adjusted study time sessions, and offers a 5-second **Up Next** autoplay countdown.

### 3. Lite Database & Study Tracker
Runs automatically in one of two storage modes — switching seamlessly without manual setup:

| Mode | When Active | Storage Backend |
| :--- | :--- | :--- |
| **SQLite DB (Recommended)** | Started via `Launch Analyzer.bat` or `server.py` | On-disk SQLite 3 WAL database (`playlist_tracker.db`) |
| **Browser DB Fallback** | Opening `index.html` directly via `file://` | Browser `IndexedDB` (`PlaylistAnalyzerDB`) |

* **Tracked data**: Playlists, section structure, video durations/resolutions/watch status, resume timestamps, play counts, starred favorites, markdown-free plain notes (per-video & global playlist), timestamped video bookmarks, and watch sessions.
* **Activity analytics**: 30-day study bar chart, active daily streak counter, manual study session logger (for external media players), playlist search/filter, JSON full-DB export & merge import, raw SQLite `.db` download, and `VACUUM` optimization.

### 4. Study Planner, Statistics & Exports
* **Study Planner**: Set daily study minutes, active weekdays, and start date to generate a finish date and day-by-day video schedule — or pick a target deadline to calculate the required daily minutes or playback speed.
* **Stats**: Clickable video length histogram (filters the table by duration bucket), section progress breakdown bars, and longest/shortest video lists.
* **Exports**: Video list `.csv` (with CSV formula-injection neutralization), study schedule `.csv`, copyable text summary, playlist progress `.json`, and full database `.json`.

---

## Getting Started

### Option A: Desktop App Mode with SQLite DB (Recommended)
Requires **Python 3** (standard library only — no `pip install` needed).

* **Windows**: Double-click **`Launch Analyzer.bat`**.
  * Starts `server.py`, creates/opens `playlist_tracker.db` beside the app, and opens `http://127.0.0.1:8765/` in your browser.
  * If Python is unavailable, `Launch Analyzer.bat` automatically falls back to opening `index.html` directly in Browser DB mode.
* **macOS / Linux / Manual CLI**:
  ```bash
  python3 server.py
  ```

#### `server.py` CLI Options
```text
python server.py [--port 8765] [--db path/to/playlist_tracker.db] [--no-browser]
```
* `--port` — Preferred localhost port (default: `8765`; auto-reuses an existing instance serving the same DB or selects the next available port).
* `--db` — Custom path for the SQLite database file (default: `./playlist_tracker.db`).
* `--no-browser` — Start the server without opening a browser tab automatically.

### Option B: Standalone Browser Mode (No Python Required)
Open `index.html` directly in Chrome, Edge, or any modern browser. All progress, presets, bookmarks, notes, and sessions are persisted locally in the browser's `IndexedDB`.

> **Tip**: Using `http://127.0.0.1` via `Launch Analyzer.bat` in Chromium-based browsers also unlocks the File System Access directory handle cache so **Reconnect folder** / **Link & Play** can re-link local video files with a single permission prompt.

---

## Keyboard Shortcuts

| Key | Action |
| :--- | :--- |
| `O` | Open a folder (outside player/modals) |
| `/` | Focus video search |
| `[` / `]` | Slower / faster playback speed by `0.25x` (hold `Shift` for `0.05x`) |
| `0` | Reset playback speed to `1.00x` |
| `1` `2` `3` `4` | Switch between **Videos**, **Planner**, **Stats**, and **Tracker & DB** tabs |
| `C` | Continue watching next unwatched video |
| `?` | Show keyboard shortcuts dialog |
| `Space` | Play / pause *(player)* |
| `←` / `→` | Seek back / forward 10 seconds *(player)* |
| `N` / `P` | Next / previous video *(player)* |
| `M` | Toggle watched status *(player)* |
| `B` | Save bookmark at current timestamp *(player)* |
| `F` | Toggle fullscreen *(player)* |
| `Esc` | Exit fullscreen / close active dialog or player |

---

## Project Architecture

The frontend is split cleanly into semantic HTML, modular CSS stylesheets, and ordered browser scripts (compatible with both localhost HTTP and `file://` URLs):

```text
Playlist Analyzer Tool/
├── index.html            # Semantic HTML shell, inline SVG icon sprite, views & dialogs
├── Launch Analyzer.bat   # Windows launcher (starts SQLite server or falls back to HTML)
├── server.py             # Python stdlib HTTP server, static asset router & SQLite repository
├── README.md
├── svg/                  # Local illustrations, drafting lines and ornament
├── jpg/                  # Local reproductions for Leonardo and Sistine
├── css/
│   ├── tokens.css        # CSS custom properties, reset, base controls & keyframe animations
│   ├── layout.css        # Header, landing dropzone, loading view, speedbar & dashboard hero
│   ├── views.css         # Videos table, Tracker & DB tab, Study Planner & Stats charts
│   ├── player.css        # Auto-hiding cinema overlay player, modals, toasts & breakpoints
│   ├── appearance.css    # Theme palettes, picker and responsive layouts
│   ├── leonardo.css      # Leonardo notebook and artwork gallery
│   └── motion.css        # Animated theme scenes and interactions
└── js/
    ├── appearance.js     # Applies the saved theme before first paint and connects both pickers
    ├── leonardo.js       # Offline artwork gallery and keyboard controls
    ├── motion.js         # Pointer response and offscreen animation controls
    ├── utils.js          # DOM helpers, constants, formatters, streaks, CSV & clipboard tools
    ├── db.js             # HandleStore, SqliteDriver (REST API) & IdbDriver (IndexedDB fallback)
    ├── state.js          # App state S, render scheduler, speed studio & video mutations
    ├── intake.js         # Directory/drop scanning, video duration probing & DB commit/reconnect
    ├── views.js          # View/tab switching, landing library, cards, table, planner & stats
    ├── tracker.js        # Tracker & DB manager UI, 30-day activity SVG, modals & JSON/CSV I/O
    ├── player.js         # Player controller P, auto-hide idle engine, timeline, speed & sessions
    └── app.js            # Event wiring, floating tooltips, keyboard shortcuts & startup init
```

### Security & Localhost Isolation (`server.py`)
* Binds strictly to `127.0.0.1` (`localhost` / `::1` host verification).
* Requires the `X-Requested-With: PlaylistAnalyzer` custom header and `application/json` content-type validation on API write requests.
* Static `GET` serving is restricted to `/`, `/index.html`, `/css/*.css`, `/js/*.js`, `/svg/*.svg` and `/jpg/*.jpg` with resolved-path containment checks.
