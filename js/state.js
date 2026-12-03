/* ==========================================================================
   Application State, Render Scheduler, Speed Controls & Video Mutations
   Holds `S` (the single source of truth for the active playlist and filters),
   batches screen redraws smoothly with requestAnimationFrame, and handles
   custom playback speed changes and video progress updates.
   ========================================================================== */

// Active in-memory state of the app
const S = {
    view: 'landing',
    job: 0,
    abort: false,
    root: '',
    videos: [],
    sections: [],
    skipped: [],
    infoMatched: 0,
    watched: new Set(),
    pos: {},
    bookmarks: [],
    sessions: [],
    allPlaylists: [],
    dbStats: null,
    wver: 0,
    vver: 0,
    speed: 1.5,
    customPresets: [],
    show: 'total',
    filter: 'all',
    group: true,
    sort: { key: 'order', col: 'order', asc: true },
    search: '',
    durFilter: null,
    collapsed: new Set(),
    visibleIds: [],
    lastCheck: null,
    maxDur: 0,
    range: { from: 1, to: 1 },
    tab: 'videos',
    dirty: {},
    plan: {
        mins: 45,
        days: [1, 1, 1, 1, 1, 1, 1],
        start: iso(today()),
        target: iso(addDays(today(), 30))
    },
    playlistNotes: '',
    schedAll: false,
    lastFinish: '',
    autoplay: true,
    playing: null,
    pendingPlay: null,
    trackerFilter: 'all',
    trackerAllSessions: false,
    dbSearch: ''
};

let wasComplete = null;
// Registry where views.js, tracker.js, and player.js attach their redraw functions (R.table, R.player, etc.)
const R = {};
let _rq = null;
const _rset = new Set();
// Always redraw top-down in this order so numbers, progress bars, and active tab underlines stay in sync
const RENDER_ORDER = [
    'header',
    'notice',
    'cards',
    'progress',
    'table',
    'speedcells',
    'range',
    'planner',
    'stats',
    'tracker',
    'tabs',
    'player'
];

/**
 * Queues specific UI sections (e.g. 'cards', 'table', 'planner') to redraw
 * once before the next screen frame so rapid clicks never cause stutter.
 */
function schedule(...parts) {
    parts.forEach(p => _rset.add(p));
    if (_rq) return;
    _rq = requestAnimationFrame(() => {
        _rq = null;
        const s = new Set(_rset);
        _rset.clear();
        if (s.has('table')) s.delete('speedcells');
        for (const p of RENDER_ORDER)
            if ((s.has(p) || s.has('all')) && typeof R[p] === 'function') R[p]();
    });
}

// Small lookup helpers for the active playlist state
const isW = v => S.watched.has(v.path);
// Uses a video's pinned override speed if set, otherwise the global playlist speed
const videoSpeed = v => (v && v.customSpeed > 0 ? v.customSpeed : S.speed);
const allChips = () => [...new Set([...DEFAULT_CHIPS, ...S.customPresets])].sort((a, b) => a - b);
const bookmarksFor = path =>
    S.bookmarks.filter(b => b.videoPath === path).sort((a, b) => a.timeSec - b.timeSec);
const firstUnwatched = (after = 0) => S.videos.find(v => v.order > after && !isW(v)) || null;

// Debounced database writers so dragging sliders or typing notes doesn't spam DB writes
const savePrefs = debounce(() => {
    DB.driver
        .putSettings({
            speed: S.speed,
            customPresets: S.customPresets,
            show: S.show,
            mins: S.plan.mins,
            days: S.plan.days,
            autoplay: S.autoplay
        })
        .catch(err => DB.notifyWriteError(err));
}, 300);

const savePlaylistMeta = debounce(() => {
    if (!S.root) return;
    DB.driver
        .patchPlaylist(S.root, {
            speed: S.speed,
            planMins: S.plan.mins,
            planDays: S.plan.days,
            planStart: S.plan.start,
            planTarget: S.plan.target,
            notes: S.playlistNotes
        })
        .catch(err => DB.notifyWriteError(err));
}, 350);

let _dbRefreshSeq = 0;
/** Pulls fresh library totals, sessions, and storage stats from the DB while ignoring stale out-of-order replies. */
async function refreshGlobalDBState() {
    const seq = ++_dbRefreshSeq;
    try {
        const [playlists, sessions, stats] = await Promise.all([
            DB.driver.listPlaylists(),
            DB.driver.listSessions(null, 250),
            DB.driver.getDbStats()
        ]);
        if (seq !== _dbRefreshSeq) return;
        S.allPlaylists = playlists;
        S.sessions = sessions;
        S.dbStats = stats;
        DB.info = { ...DB.info, ...stats };
        DB.updateBadge();
    } catch {}
}

/** Summarizes total, watched, and remaining runtime (adjusted for each video's speed). */
function totals() {
    let total = 0,
        ws = 0,
        wc = 0,
        remEff = 0;
    for (const v of S.videos) {
        total += v.duration;
        if (isW(v)) {
            ws += v.duration;
            wc++;
        } else remEff += v.duration / videoSpeed(v);
    }
    return {
        total,
        count: S.videos.length,
        watchedSec: ws,
        watchedCount: wc,
        remaining: total - ws,
        remainingEff: remEff,
        remainingCount: S.videos.length - wc
    };
}

/** Computes watched/remaining totals for a single subfolder section. */
function secStats(sec) {
    let ws = 0,
        wc = 0,
        remEff = 0;
    for (const id of sec.ids) {
        const v = S.videos[id];
        if (isW(v)) {
            ws += v.duration;
            wc++;
        } else remEff += v.duration / videoSpeed(v);
    }
    return { ws, wc, rem: sec.total - ws, remEff };
}

// Speed presets & UI sync
/** Rebuilds speed preset pill buttons in both the dashboard bar and the video player. */
function renderSpeedChips() {
    const list = allChips();
    const html = list
        .map(s => {
            const isCustom = !DEFAULT_CHIPS.some(d => Math.abs(d - s) < 1e-6);
            const delBtn = isCustom
                ? `<span class="chip-x" data-del-preset="${s}" title="Remove custom preset">×</span>`
                : '';
            const cls = isCustom ? ' custom-chip' : '';
            return `<button class="chip${cls}" data-speed="${s}">${fmtSpeed(s)}${delBtn}</button>`;
        })
        .join('');
    $('#chips').innerHTML = html;
    $('#pv-chips').innerHTML = html;
}

/** Keeps slider position, numeric box, preset highlight, and column headers in sync with S.speed. */
function updateSpeedUI(bump = true) {
    const r = $('#speed');
    r.value = Math.min(SLIDER_MAX_SPEED, S.speed);
    r.style.setProperty(
        '--fill',
        ((Math.min(SLIDER_MAX_SPEED, S.speed) - MIN_SPEED) / (SLIDER_MAX_SPEED - MIN_SPEED)) * 100 +
            '%'
    );
    const num = $('#speed-num'),
        wrap = num.closest('.speed-input-wrap');
    if (document.activeElement !== num) num.value = S.speed.toFixed(2);
    if (bump && wrap) {
        wrap.classList.remove('bump');
        void wrap.offsetWidth;
        wrap.classList.add('bump');
    }
    const isKnown = allChips().some(x => Math.abs(x - S.speed) < 1e-6);
    $('#speed-pin-preset').style.display = isKnown ? 'none' : 'inline-flex';
    $$('#chips .chip[data-speed]').forEach(c =>
        c.classList.toggle('on', Math.abs(+c.dataset.speed - S.speed) < 1e-6)
    );
    $('#custom-th').textContent = S.speed.toFixed(2) + 'x';
    $$('.js-speed').forEach(e => (e.textContent = fmtSpeed(S.speed)));
    if (typeof P !== 'undefined' && P.id != null) syncPlayerSpeedUI();
}

/** Updates global playlist playback speed, persists it to DB, and refreshes time estimates. */
function setSpeed(v) {
    const norm = normalizeSpeed(v);
    if (norm == null || norm === S.speed) return;
    S.speed = norm;
    S.vver++;
    savePrefs();
    savePlaylistMeta();
    updateSpeedUI();
    schedule('cards', 'progress', 'speedcells', 'range', 'planner', 'stats', 'tabs', 'player');
}

function addCustomPreset(sp) {
    const norm = normalizeSpeed(sp);
    if (norm == null) return;
    if (!allChips().some(x => Math.abs(x - norm) < 1e-6)) {
        S.customPresets.push(norm);
        S.customPresets.sort((a, b) => a - b);
        savePrefs();
        renderSpeedChips();
        updateSpeedUI(false);
        toast(`Saved ${fmtSpeed(norm)} preset`, 'good');
    }
}

function removeCustomPreset(sp) {
    S.customPresets = S.customPresets.filter(x => Math.abs(x - sp) >= 1e-6);
    savePrefs();
    renderSpeedChips();
    updateSpeedUI(false);
}

// Watched & per-video property mutations
/** Marks/unmarks one or many videos as watched, saves to DB, and updates progress views. */
function setWatched(ids, val) {
    const ts = Date.now();
    const updates = [];
    ids.forEach(id => {
        const v = S.videos[id];
        if (!v) return;
        v.watched = !!val;
        v.watchedAt = val ? ts : null;
        if (val) S.watched.add(v.path);
        else S.watched.delete(v.path);
        updates.push({ path: v.path, watched: !!val, watchedAt: v.watchedAt });
    });
    S.wver++;
    if (updates.length && S.root)
        DB.driver
            .patchVideos(S.root, updates)
            .then(refreshGlobalDBState)
            .catch(err => DB.notifyWriteError(err));
    schedule(
        'cards',
        'progress',
        'table',
        'range',
        'planner',
        'stats',
        'tracker',
        'tabs',
        'player'
    );
}

/** Saves per-video edits (pinned speed, starred flag, or personal notes) to the database. */
function updateVideoProps(id, patch) {
    const v = S.videos[id];
    if (!v || !S.root) return;
    Object.assign(v, patch);
    S.vver++;
    DB.driver
        .patchVideos(S.root, [{ path: v.path, ...patch }])
        .then(refreshGlobalDBState)
        .catch(err => DB.notifyWriteError(err));
    schedule(
        'cards',
        'progress',
        'table',
        'speedcells',
        'range',
        'planner',
        'stats',
        'tracker',
        'tabs',
        'player'
    );
}

/** Toggles watched checkbox; holding Shift fills the entire range since the last clicked row. */
function onCheck(id, shift) {
    const val = !isW(S.videos[id]);
    if (shift && S.lastCheck != null && S.visibleIds.includes(S.lastCheck) && S.lastCheck !== id) {
        const a = S.visibleIds.indexOf(S.lastCheck),
            b = S.visibleIds.indexOf(id);
        const ids = S.visibleIds.slice(Math.min(a, b), Math.max(a, b) + 1);
        setWatched(ids, val);
        toast(`${val ? 'Marked' : 'Unmarked'} ${ids.length} videos`);
    } else setWatched([id], val);
    S.lastCheck = id;
}
