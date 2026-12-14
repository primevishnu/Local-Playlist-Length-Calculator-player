/* ==========================================================================
   DOM Helpers, Constants, Formatters & Generic Utilities
   The app's shared "toolbox": querying page elements, formatting durations
   and file sizes into human-friendly text, and showing popup notifications.
   ========================================================================== */

// Shorthand helpers to find one element ($) or a list of elements ($$) on the page
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));

// Safe wrapper around browser localStorage (never crashes if storage is blocked)
const store = {
    get(k, d) {
        try {
            const v = localStorage.getItem(k);
            return v == null ? d : JSON.parse(v);
        } catch {
            return d;
        }
    },
    set(k, v) {
        try {
            localStorage.setItem(k, JSON.stringify(v));
        } catch {}
    },
    del(k) {
        try {
            localStorage.removeItem(k);
        } catch {}
    }
};

// Natural sorting so "Lesson 2" comes before "Lesson 10"
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
// Escapes special HTML characters to prevent broken markup or script injection in UI strings
const esc = s =>
    String(s ?? '').replace(
        /[&<>"']/g,
        c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
    );
const pad = n => String(n).padStart(2, '0');
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
// Delays running a function until calls stop for `ms` milliseconds (useful for typing search/notes)
const debounce = (fn, ms) => {
    let t;
    return (...a) => {
        clearTimeout(t);
        t = setTimeout(() => fn(...a), ms);
    };
};

// Playback limits and recognized video file types
const DAY_MS = 86400000;
const VIDEO_EXT = [
    'mp4',
    'm4v',
    'webm',
    'mkv',
    'avi',
    'mov',
    'wmv',
    'flv',
    'mpg',
    'mpeg',
    'ts',
    'm2ts',
    '3gp',
    'ogv'
];
const PRESETS = [1, 1.25, 1.5, 2];
const DEFAULT_CHIPS = [1, 1.25, 1.5, 1.75, 2, 2.5, 3];
const MIN_SPEED = 0.25;
const MAX_SPEED = 16;
const SLIDER_MAX_SPEED = 5;
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

// Time, speed, file-size and date formatters
/** Formats seconds as MM:SS or H:MM:SS (always HH:MM:SS when `long` is true). */
function clock(sec, long) {
    if (!isFinite(sec) || sec <= 0) return long ? '00:00:00' : '0:00';
    sec = Math.round(sec);
    const h = Math.floor(sec / 3600),
        m = Math.floor((sec % 3600) / 60),
        s = sec % 60;
    if (long) return `${pad(h)}:${pad(m)}:${pad(s)}`;
    return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

/** Formats seconds into a friendly phrase like "2h 15m" or "4m 30s". */
function human(sec) {
    if (!isFinite(sec) || sec <= 0) return '0m';
    sec = Math.round(sec);
    const d = Math.floor(sec / 86400),
        h = Math.floor((sec % 86400) / 3600),
        m = Math.floor((sec % 3600) / 60),
        s = sec % 60;
    if (d) return `${d}d ${h}h ${m}m`;
    if (h) return `${h}h ${m}m`;
    if (m) return m < 10 && s ? `${m}m ${s}s` : `${m}m`;
    return `${s}s`;
}

/** Converts raw byte counts into readable KB / MB / GB text. */
function fmtSize(b) {
    if (!b) return '—';
    const u = ['B', 'KB', 'MB', 'GB', 'TB'];
    let i = 0;
    while (b >= 1024 && i < u.length - 1) {
        b /= 1024;
        i++;
    }
    return `${b.toFixed(b < 10 && i > 0 ? 1 : 0)} ${u[i]}`;
}

/** Turns pixel height into standard labels like 1080p, 720p, 4K, or 8K. */
function fmtRes(v) {
    if (!v.height) return '—';
    const p = Math.min(v.width || v.height, v.height);
    const std = [4320, 2160, 1440, 1080, 720, 480, 360, 240, 144].find(x => p >= x * 0.9) || p;
    return std === 4320 ? '8K' : std === 2160 ? '4K' : std + 'p';
}

const fmtSpeed = s => +Number(s).toFixed(2) + 'x';
/** Clamps a user-entered speed between 0.25x and 16x (rounded to 2 decimal places), or returns null if invalid. */
const normalizeSpeed = v => {
    const n = parseFloat(v);
    return isFinite(n) ? Math.round(clamp(n, MIN_SPEED, MAX_SPEED) * 100) / 100 : null;
};

function iso(d) {
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
/** Parses "YYYY-MM-DD" as a local date; returns null for anything malformed (an Invalid Date is truthy
 *  and would make the planner's day-walking loops spin forever). */
function parseISO(s) {
    const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(String(s || '').trim());
    if (!m) return null;
    const y = +m[1],
        mo = +m[2],
        d = +m[3];
    const dt = new Date(y, mo - 1, d);
    return isNaN(dt) || dt.getMonth() !== mo - 1 || dt.getDate() !== d ? null : dt;
}

/** The plan starts at its saved start date, but never in the past: remaining videos are scheduled from today. */
function planStartDate() {
    const t = today();
    const s = parseISO(S.plan.start);
    return s && s > t ? s : t;
}
function addDays(d, n) {
    const x = new Date(d);
    x.setDate(x.getDate() + n);
    return x;
}
function today() {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return d;
}

function fmtDate(d, opts = {}) {
    const o = { weekday: 'short', month: 'short', day: 'numeric', ...opts };
    if (d.getFullYear() !== new Date().getFullYear()) o.year = 'numeric';
    return d.toLocaleDateString(undefined, o);
}

function fmtUpload(s) {
    if (!/^\d{8}$/.test(s || '')) return '';
    return new Date(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8)).toLocaleDateString(
        undefined,
        { year: 'numeric', month: 'short', day: 'numeric' }
    );
}

function ago(ts) {
    if (!ts) return 'never';
    const s = (Date.now() - ts) / 1000;
    if (s < 60) return 'just now';
    if (s < 3600) return `${Math.floor(s / 60)} min ago`;
    if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
    if (s < 86400 * 30) return `${Math.floor(s / 86400)} d ago`;
    return new Date(ts).toLocaleDateString();
}

/** Counts how many consecutive days ending today (or yesterday) have logged study sessions. */
function computeStreak(dailyActivity) {
    const active = new Set(
        (dailyActivity || []).filter(d => d.realSeconds > 0 || d.sessions > 0).map(d => d.dateIso)
    );
    if (!active.size) return 0;
    let d = today();
    if (!active.has(iso(d))) d = addDays(d, -1);
    let streak = 0;
    while (active.has(iso(d))) {
        streak++;
        d = addDays(d, -1);
    }
    return streak;
}

// Animated number transitions, notifications & export helpers
/** Smoothly counts a numeric label up or down when totals change. */
function tween(el, to, fmt, dur = 450) {
    const from = el._cur ?? 0;
    cancelAnimationFrame(el._raf);
    if (document.documentElement.dataset.motion === 'off' || Math.abs(from - to) < 1e-6) {
        el._cur = to;
        el.textContent = fmt(to);
        return;
    }
    const t0 = performance.now();
    const step = t => {
        const p = Math.min(1, (t - t0) / dur),
            e = 1 - Math.pow(1 - p, 3);
        el._cur = from + (to - from) * e;
        el.textContent = fmt(el._cur);
        if (p < 1) el._raf = requestAnimationFrame(step);
    };
    el._raf = requestAnimationFrame(step);
}

/** Briefly shows a notification pill in the bottom-right corner. */
function toast(msg, type = '', ms = 2600) {
    const t = document.createElement('div');
    t.className = 'toast ' + type;
    t.textContent = msg;
    $('#toasts').appendChild(t);
    setTimeout(() => {
        t.classList.add('out');
        setTimeout(() => t.remove(), 260);
    }, ms);
}

/** Triggers celebratory toast and falling confetti when every video in the playlist is watched. */
function celebrate() {
    toast('🎉 Playlist complete — nice work!', 'good', 4000);
    if (document.documentElement.dataset.motion === 'off') return;
    const c = document.createElement('div');
    c.className = 'confetti';
    const colors = ['#60a5fa', '#a78bfa', '#34d399', '#fbbf24', '#f472b6'];
    for (let i = 0; i < 90; i++) {
        const s = document.createElement('i');
        s.style.left = Math.random() * 100 + 'vw';
        s.style.background = colors[i % colors.length];
        s.style.animationDelay = Math.random() * 0.5 + 's';
        s.style.setProperty('--dx', Math.random() * 240 - 120 + 'px');
        s.style.setProperty('--r', Math.random() * 900 - 450 + 'deg');
        c.appendChild(s);
    }
    document.body.appendChild(c);
    setTimeout(() => c.remove(), 3200);
}

/** Saves generated CSV or JSON text as a downloadable file right from the browser. */
function download(name, text, type = 'text/csv') {
    // Prefix CSV with UTF-8 BOM (\uFEFF) so Excel opens emoji & accents properly
    const blob = new Blob([type === 'text/csv' ? '\uFEFF' + text : text], {
        type: type + ';charset=utf-8'
    });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/** Safely wraps one spreadsheet cell; leading =/+/-/@ get a quote so Excel never runs formulas from filenames. */
const csvCell = x => {
    x = String(x ?? '');
    if (/^[=+\-@\t\r]/.test(x)) x = "'" + x;
    return /[",\n\r]/.test(x) ? '"' + x.replace(/"/g, '""') + '"' : x;
};
const csv = rows => rows.map(r => r.map(csvCell).join(',')).join('\r\n');
const safeName = s => s.replace(/[\\/:*?"<>|]+/g, '_').slice(0, 80) || 'playlist';

async function copyText(text) {
    try {
        await navigator.clipboard.writeText(text);
        return true;
    } catch {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand('copy');
        ta.remove();
        return ok;
    }
}
