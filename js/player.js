/* ==========================================================================
   Cinema Video Player: Auto-Hide Overlay, Timeline, Speed Studio & Sessions
   Manages the theater player, timeline & buffer bar, zero-blip resume seeking,
   throttled scrubbing, local .vtt/.srt subtitles, 2.5s inactivity auto-hide,
   study sessions, and a playback-health monitor (stats overlay on "I").

   Performance rule: nothing in here may read the video file or run per-frame
   work while a video plays. The <video> element owns the disk; the UI updates
   from `timeupdate` (~4Hz), which is plenty for a 1000-step seek bar.
   ========================================================================== */

// Tracks player elements, timers, playback rate guard, and pointer drag state
const P = {
    modal: $('#player-modal'),
    box: $('#player-modal .player'),
    stage: $('#pv-stage'),
    video: $('#pv'),
    url: null,
    id: null,
    loadSeq: 0,
    wantAutoplay: false,
    lastSave: 0,
    cd: null,
    resumed: false,
    loading: false,
    settingRate: false,
    requestedRate: 1,
    pendingSeek: null,
    hudTimer: null,
    skipTimer: null,
    spinnerTimer: null,
    lastTimeStr: '',
    lastSeekVal: -1,
    lastBufScale: '',
    scrubTimer: null,
    lastScrubAt: 0,
    pendingScrubTarget: null,
    countedPlay: false,
    sess: null,
    idleTimer: null,
    ptrIdleTimer: null,
    lastHideAt: 0,
    lastPtr: { x: -1, y: -1 },
    dragging: false,
    seeking: false,
    clickTimer: null,
    subUrls: [],
    lastSeekAt: 0,
    health: null,
    hwDecode: null,
    statsTimer: null,
    pendingNotesFlush: null
};

const PLAYER_IDLE_MS = 2500;
const SCRUB_THROTTLE_MS = 90;

// Restore previous volume and mute choices saved in browser storage
try {
    const savedVol = parseFloat(localStorage.getItem('pa_vol'));
    if (isFinite(savedVol) && savedVol >= 0 && savedVol <= 1) P.video.volume = savedVol;
    if (localStorage.getItem('pa_muted') === '1') P.video.muted = true;
} catch {}

const activePlayerSpeed = () => (P.id != null ? videoSpeed(S.videos[P.id]) : S.speed);

// Buffering spinner (debounced so brief decoder/disk catch-ups never flash)
function setBuffering(on) {
    clearTimeout(P.spinnerTimer);
    P.spinnerTimer = null;
    const sp = $('#pv-spinner');
    if (!sp) return;
    if (!on) {
        sp.classList.remove('show');
        return;
    }
    P.spinnerTimer = setTimeout(() => {
        if (P.id != null && P.video.getAttribute('src') && P.video.readyState < 3)
            sp.classList.add('show');
    }, 350);
}

// Idle overlay controller
function isTypingInPlayer() {
    const ae = document.activeElement;
    return !!(
        ae &&
        P.box.contains(ae) &&
        (ae.tagName === 'TEXTAREA' ||
            (ae.tagName === 'INPUT' && !['range', 'checkbox', 'button', 'radio'].includes(ae.type)))
    );
}

/** Returns true when it is safe to hide the controls (even if paused or pointer rests on bars). */
function canAutoHide() {
    if (P.id == null || !P.modal.classList.contains('show')) return false;
    if (
        P.loading ||
        P.dragging ||
        P.seeking ||
        P.video.ended ||
        !P.video.getAttribute('src')
    )
        return false;
    if ($('#pv-err').classList.contains('show') || $('#upnext-ov').classList.contains('show'))
        return false;
    if ($('#pv-study').classList.contains('show')) return false;
    return !isTypingInPlayer();
}

/** Returns true when the mouse pointer should hide after inactivity inside the player modal. */
function canHidePointer() {
    if (P.id == null || !P.modal.classList.contains('show')) return false;
    if (P.dragging || P.seeking || P.video.ended) return false;
    if ($('#pv-err').classList.contains('show') || $('#upnext-ov').classList.contains('show'))
        return false;
    if (P.box.querySelector('.pv-study:hover')) return false;
    return !isTypingInPlayer();
}

/** Applies or removes the CSS `.is-idle` state to fade bars in/out smoothly. */
function setPlayerIdle(idle) {
    if (idle && !canAutoHide()) return;
    const cur = P.box.classList.contains('is-idle');
    if (idle === cur) return;
    if (idle) P.lastHideAt = performance.now();
    P.box.classList.toggle('is-idle', idle);
    if (idle) $('#tip')?.classList.remove('show');
    else if (P.id != null && P.video.getAttribute('src')) syncPlayerTimeline();
}

/** Applies or removes the CSS `.is-ptr-idle` state to hide the mouse cursor independently. */
function setPointerIdle(idle) {
    if (idle && !canHidePointer()) return;
    const curModal = P.modal.classList.contains('is-ptr-idle');
    const curBox = P.box.classList.contains('is-ptr-idle');
    if (idle === curModal && idle === curBox) return;
    if (idle) P.lastHideAt = performance.now();
    P.modal.classList.toggle('is-ptr-idle', idle);
    P.box.classList.toggle('is-ptr-idle', idle);
    if (idle) $('#tip')?.classList.remove('show');
}

/** Shows player bars and pointer immediately and restarts the 2.5s countdown before hiding again. */
function wakePlayerControls(ms = PLAYER_IDLE_MS) {
    clearTimeout(P.idleTimer);
    clearTimeout(P.ptrIdleTimer);
    P.idleTimer = null;
    P.ptrIdleTimer = null;
    setPlayerIdle(false);
    setPointerIdle(false);
    if (P.id == null || !P.modal.classList.contains('show')) return;
    P.idleTimer = setTimeout(() => {
        if (canAutoHide()) setPlayerIdle(true);
    }, ms);
    P.ptrIdleTimer = setTimeout(() => {
        if (canHidePointer()) setPointerIdle(true);
    }, ms);
}

function onPlayerPointerMove(e) {
    const cx = e.clientX ?? -999,
        cy = e.clientY ?? -999;
    const isHidden =
        P.box.classList.contains('is-idle') || P.modal.classList.contains('is-ptr-idle');
    if (
        P.lastPtr.x === -999 &&
        isHidden &&
        performance.now() - P.lastHideAt < 150 &&
        e.clientX != null
    ) {
        P.lastPtr.x = cx;
        P.lastPtr.y = cy;
        return;
    }
    const dx = Math.abs(cx - P.lastPtr.x),
        dy = Math.abs(cy - P.lastPtr.y);
    // Guard against synthetic zero-delta pointermove events browsers emit when cursor/bars hide
    if ((isHidden || performance.now() - P.lastHideAt < 400) && dx < 2 && dy < 2) return;
    if (e.clientX != null) {
        P.lastPtr.x = cx;
        P.lastPtr.y = cy;
    }
    wakePlayerControls();
}

// Overlay transport, seekbar, bookmark ticks, volume, subtitles & fullscreen
function syncPlayPauseUI() {
    const btn = $('#pv-playpause');
    if (!btn) return;
    const paused = P.video.paused || P.video.ended || !P.video.getAttribute('src');
    $('use', btn).setAttribute('href', paused ? '#i-play' : '#i-pause');
    btn.setAttribute('aria-label', paused ? 'Play' : 'Pause');
    P.box.classList.toggle('is-paused', paused);
}

function togglePlayPause() {
    if (P.id == null) return;
    const v = S.videos[P.id];
    if (!v || !v.file) return;
    if (P.video.paused || P.video.ended) {
        P.video.play().catch(() => {});
        flashHud('Play');
    } else {
        P.video.pause();
        flashHud('Pause');
    }
    wakePlayerControls();
}

function seekBy(deltaSec) {
    if (P.id == null || !P.video.getAttribute('src')) return;
    const v = S.videos[P.id];
    const dur =
        Number.isFinite(P.video.duration) && P.video.duration > 0
            ? P.video.duration
            : v?.duration || 0;
    const base = P.loading ? (P.pendingSeek ?? (S.pos[v?.path] || 0)) : P.video.currentTime || 0;
    const next = clamp(base + deltaSec, 0, dur || 1e9);
    // Before metadata arrives, a direct currentTime write would be overridden by the resume seek
    if (P.loading) P.pendingSeek = next;
    else P.video.currentTime = next;
    syncPlayerTimeline(next);
    flashSkip(deltaSec < 0 ? 'back' : 'fwd', `${deltaSec > 0 ? '+' : ''}${deltaSec}s`);
    wakePlayerControls();
}

/** Throttled keyframe scrubbing while dragging so high-bitrate 1080p/4K videos never stall. */
function scrubVideoTo(targetTime, isFinal = false) {
    if (!P.video.getAttribute('src')) return;
    const dur = Number.isFinite(P.video.duration) ? P.video.duration : 0;
    const t = dur > 0 ? clamp(targetTime, 0, dur) : Math.max(0, targetTime);
    if (P.loading) {
        P.pendingSeek = t; // applied by loadedmetadata instead of the saved resume position
        return;
    }
    if (isFinal) {
        clearTimeout(P.scrubTimer);
        P.scrubTimer = null;
        P.pendingScrubTarget = null;
        if (Math.abs((P.video.currentTime || 0) - t) > 0.05) P.video.currentTime = t;
        P.lastScrubAt = performance.now();
        return;
    }
    P.pendingScrubTarget = t;
    if (P.scrubTimer) return;
    const wait = Math.max(40, SCRUB_THROTTLE_MS - (performance.now() - P.lastScrubAt));
    P.scrubTimer = setTimeout(() => {
        P.scrubTimer = null;
        if (P.pendingScrubTarget == null || !P.video.getAttribute('src')) return;
        const val = P.pendingScrubTarget;
        P.pendingScrubTarget = null;
        P.lastScrubAt = performance.now();
        if (typeof P.video.fastSeek === 'function') P.video.fastSeek(val);
        else P.video.currentTime = val;
    }, wait);
}

function syncPlayerTimeline(overrideTime = null) {
    const seekEl = $('#pv-seek'),
        timeEl = $('#pv-time'),
        bufEl = $('#pv-buf');
    if (!seekEl || !timeEl) return;
    const v = P.id != null ? S.videos[P.id] : null;
    const dur =
        Number.isFinite(P.video.duration) && P.video.duration > 0
            ? P.video.duration
            : v?.duration || 0;
    const cur =
        overrideTime != null
            ? overrideTime
            : P.video.getAttribute('src')
              ? P.video.currentTime || 0
              : v
                ? S.pos[v.path] || 0
                : 0;
    const ratio = dur > 0 ? Math.min(1, Math.max(0, cur / dur)) : 0;
    const stepVal = Math.round(ratio * 1000);
    if (stepVal !== P.lastSeekVal) {
        P.lastSeekVal = stepVal;
        if (!P.seeking || overrideTime != null) seekEl.value = String(stepVal);
        seekEl.style.setProperty('--fill', (ratio * 100).toFixed(2) + '%');
    }
    if (bufEl) {
        let bufRatio = 0;
        if (dur > 0 && P.video.buffered && P.video.buffered.length) {
            let end = 0;
            for (let i = 0; i < P.video.buffered.length; i++) {
                if (P.video.buffered.start(i) <= cur + 1 && P.video.buffered.end(i) > end)
                    end = P.video.buffered.end(i);
            }
            bufRatio = Math.min(1, end / dur);
        }
        const bufStr = bufRatio.toFixed(3);
        if (bufStr !== P.lastBufScale) {
            P.lastBufScale = bufStr;
            bufEl.style.transform = `translateY(-50%) scaleX(${bufStr})`;
        }
    }
    const tStr = `${clock(cur)} / ${clock(dur)}`;
    if (tStr !== P.lastTimeStr) {
        P.lastTimeStr = tStr;
        timeEl.textContent = tStr;
    }
}

function renderSeekBookmarks() {
    const wrap = $('#pv-bm-marks');
    if (!wrap) return;
    if (P.id == null) {
        wrap.innerHTML = '';
        return;
    }
    const v = S.videos[P.id];
    const dur =
        Number.isFinite(P.video.duration) && P.video.duration > 0
            ? P.video.duration
            : v?.duration || 0;
    if (!dur) {
        wrap.innerHTML = '';
        return;
    }
    const bms = bookmarksFor(v.path);
    wrap.innerHTML = bms
        .map(b => {
            const pct = Math.min(100, Math.max(0, (b.timeSec / dur) * 100));
            return `<i style="left:${pct.toFixed(2)}%"></i>`;
        })
        .join('');
}

function syncVolumeUI() {
    const volEl = $('#pv-vol'),
        muteBtn = $('#pv-mute');
    if (!volEl || !muteBtn) return;
    const muted = P.video.muted || P.video.volume === 0;
    const level = P.video.muted ? 0 : P.video.volume;
    volEl.value = String(level);
    volEl.style.setProperty('--fill', (level * 100).toFixed(1) + '%');
    $('use', muteBtn).setAttribute('href', muted ? '#i-mute' : '#i-vol');
    muteBtn.setAttribute('aria-label', muted ? 'Unmute' : 'Mute');
}

function saveVolumePrefs() {
    try {
        localStorage.setItem('pa_vol', String(P.video.volume));
        localStorage.setItem('pa_muted', P.video.muted ? '1' : '0');
    } catch {}
}

function syncFullscreenUI() {
    const btn = $('#pv-fs');
    if (!btn) return;
    const fs = document.fullscreenElement === P.box;
    $('use', btn).setAttribute('href', fs ? '#i-min' : '#i-max');
    btn.setAttribute('aria-label', fs ? 'Exit fullscreen (F)' : 'Fullscreen (F)');
}

async function toggleFullscreen() {
    if (P.id == null) return;
    try {
        if (document.fullscreenElement === P.box) await document.exitFullscreen();
        else await P.box.requestFullscreen();
    } catch {}
    syncFullscreenUI();
    wakePlayerControls();
}

// Local subtitle tracks (.vtt / .srt -> WebVTT)
function srtToVtt(srtText) {
    const clean = String(srtText || '')
        .replace(/^\uFEFF/, '')
        .replace(/\r\n?/g, '\n');
    const converted = clean.replace(
        /(\d{1,2}:\d{2}:\d{2}),(\d{3})\s*-->\s*(\d{1,2}:\d{2}:\d{2}),(\d{3})/g,
        '$1.$2 --> $3.$4'
    );
    return 'WEBVTT\n\n' + converted;
}

/**
 * Strips YouTube auto-caption karaoke markup (`<00:00:01.234>` word timestamps and `<c>` spans).
 * Left in, every word boundary re-renders the cue box over the video — many layouts per second
 * at 1.75x, which shows up as stutter.
 */
function cleanVttCues(vttText) {
    return String(vttText || '')
        .replace(/^\uFEFF/, '')
        .replace(/<\d{1,2}:\d{2}:\d{2}[.,]\d{3}>/g, '')
        .replace(/<\/?c(?:\.[\w.-]+)?>/g, '');
}

function clearSubtitles() {
    P.video.querySelectorAll('track').forEach(tr => tr.remove());
    P.subUrls.forEach(u => URL.revokeObjectURL(u));
    P.subUrls = [];
    const btn = $('#pv-cc');
    if (btn) btn.style.display = 'none';
}

function syncSubtitleUI() {
    const btn = $('#pv-cc');
    if (!btn) return;
    const tracks = Array.from(P.video.textTracks || []);
    if (!tracks.length) {
        btn.style.display = 'none';
        return;
    }
    btn.style.display = 'inline-flex';
    const active = tracks.find(t => t.mode === 'showing');
    btn.classList.toggle('good', !!active);
    const lbl = $('#pv-cc-lbl');
    if (lbl) lbl.textContent = active ? active.label || 'CC' : 'CC Off';
}

async function loadSubtitlesForVideo(v, seq) {
    clearSubtitles();
    if (!v || !Array.isArray(v.subtitles) || !v.subtitles.length) return;
    // Captions off: don't read caption files at all while the video starts; just offer the CC button
    if (!S.subtitlesOn) {
        const btn = $('#pv-cc');
        if (btn) btn.style.display = 'inline-flex';
        const lbl = $('#pv-cc-lbl');
        if (lbl) lbl.textContent = 'CC Off';
        btn?.classList.remove('good');
        return;
    }
    for (let i = 0; i < v.subtitles.length; i++) {
        const sub = v.subtitles[i];
        try {
            const raw = await sub.file.text();
            if (P.loadSeq !== seq || P.id !== v.id) return;
            const vtt = cleanVttCues(sub.ext === 'srt' ? srtToVtt(raw) : raw);
            const blobUrl = URL.createObjectURL(new Blob([vtt], { type: 'text/vtt;charset=utf-8' }));
            P.subUrls.push(blobUrl);
            const tr = document.createElement('track');
            tr.kind = 'subtitles';
            tr.label = sub.label || 'CC';
            tr.srclang = sub.lang || 'en';
            tr.src = blobUrl;
            if (i === 0 && S.subtitlesOn) tr.default = true;
            P.video.appendChild(tr);
        } catch {}
    }
    const tracks = Array.from(P.video.textTracks || []);
    tracks.forEach((t, idx) => {
        t.mode = S.subtitlesOn && idx === 0 ? 'showing' : 'disabled';
    });
    syncSubtitleUI();
}

async function toggleSubtitles() {
    let tracks = Array.from(P.video.textTracks || []);
    if (!tracks.length) {
        // Captions were never loaded for this video (they're lazy) — load them now and turn them on
        const v = P.id != null ? S.videos[P.id] : null;
        if (!v?.subtitles?.length) return;
        S.subtitlesOn = true;
        savePrefs();
        await loadSubtitlesForVideo(v, P.loadSeq);
        const first = P.video.textTracks?.[0];
        flashHud(`CC: ${first?.label || 'On'}`);
        wakePlayerControls();
        return;
    }
    const curIdx = tracks.findIndex(t => t.mode === 'showing');
    tracks.forEach(t => (t.mode = 'disabled'));
    const nextIdx = curIdx + 1;
    if (nextIdx < tracks.length) {
        tracks[nextIdx].mode = 'showing';
        S.subtitlesOn = true;
        flashHud(`CC: ${tracks[nextIdx].label || 'On'}`);
    } else {
        S.subtitlesOn = false;
        flashHud('CC: Off');
    }
    savePrefs();
    syncSubtitleUI();
    wakePlayerControls();
}

// Playback health: every mid-playback stall is classified as disk-bound or decoder-bound
/** Seconds of media the browser already holds beyond the playhead. */
function bufferedAhead() {
    const b = P.video.buffered,
        cur = P.video.currentTime || 0;
    for (let i = 0; i < b.length; i++) {
        if (b.start(i) <= cur + 0.25 && b.end(i) > cur) return b.end(i) - cur;
    }
    return 0;
}

function resetHealth() {
    P.health = { stalls: 0, ioStalls: 0, decodeStalls: 0, stallStart: 0, stallMs: 0, hinted: false };
    P.lastSeekAt = performance.now();
    P.hwDecode = null;
}

function codecLabel(v) {
    const c = String(v?.vcodec || '').toLowerCase();
    if (!c) return '';
    if (c.startsWith('av01') || c === 'av1') return 'AV1';
    if (c.startsWith('vp09') || c === 'vp9') return 'VP9';
    if (c.startsWith('vp8')) return 'VP8';
    if (c.startsWith('avc') || c.startsWith('h264')) return 'H.264';
    if (c.startsWith('hev') || c.startsWith('hvc') || c.startsWith('h265')) return 'HEVC';
    return c.split('.')[0].toUpperCase();
}

/** Asks the browser whether this video's codec is hardware-decoded (only possible when yt-dlp told us the codec). */
function detectHwDecode(v, seq) {
    if (!v?.vcodec || !navigator.mediaCapabilities?.decodingInfo) return;
    const container = v.ext === 'webm' ? 'webm' : 'mp4';
    navigator.mediaCapabilities
        .decodingInfo({
            type: 'file',
            video: {
                contentType: `video/${container}; codecs="${v.vcodec}"`,
                width: v.width || 1920,
                height: v.height || 1080,
                bitrate: v.duration > 0 ? Math.round((v.size * 8) / v.duration) : 4e6,
                framerate: v.fps || 30
            }
        })
        .then(r => {
            if (P.loadSeq === seq) P.hwDecode = r.supported ? !!r.powerEfficient : null;
        })
        .catch(() => {});
}

function onPlaybackStall() {
    const h = P.health;
    if (!h || P.id == null || P.loading || !P.resumed || P.video.seeking || P.video.paused) return;
    if (performance.now() - P.lastSeekAt < 1500) return; // refilling after a seek is expected
    h.stalls++;
    h.stallStart = performance.now();
    const decodeBound = bufferedAhead() >= 1.5; // data was there, frames weren't
    if (decodeBound) h.decodeStalls++;
    else h.ioStalls++;
    if (h.hinted || h.stalls < 2) return; // one hiccup is noise; explain repeat offenders once
    h.hinted = true;
    const v = S.videos[P.id];
    const rate = fmtSpeed(P.video.playbackRate || 1);
    if (decodeBound) {
        const what = [codecLabel(v), v?.height ? v.height + 'p' : ''].filter(Boolean).join(' ');
        toast(
            `Stutter cause: frames weren't decoded in time for ${what || 'this video'} at ${rate} ` +
                `even though the data was loaded — the decoder can't keep up. Press I for stats.`,
            'warn',
            7000
        );
    } else {
        toast(
            'Stutter cause: the file is being read from disk too slowly. If this folder is in ' +
                'OneDrive, right-click it → "Always keep on this device". Press I for stats.',
            'warn',
            7000
        );
    }
}

function onPlaybackResumed() {
    const h = P.health;
    if (h && h.stallStart) {
        h.stallMs += performance.now() - h.stallStart;
        h.stallStart = 0;
    }
}

// "Stats for nerds" overlay (I key): what the decoder and disk are actually doing
function renderStats() {
    const el = $('#pv-stats');
    if (!el || P.id == null) return;
    const v = S.videos[P.id];
    const dur = Number.isFinite(P.video.duration) && P.video.duration > 0 ? P.video.duration : v.duration;
    const mbps = dur > 0 && v.size ? (v.size * 8) / dur / 1e6 : 0;
    const rate = P.video.playbackRate || 1;
    const q = P.video.getVideoPlaybackQuality?.();
    const dropped = q ? q.droppedVideoFrames : 0,
        total = q ? q.totalVideoFrames : 0;
    const h = P.health || { stalls: 0, ioStalls: 0, decodeStalls: 0, stallMs: 0 };
    const w = P.video.videoWidth || v.width,
        ht = P.video.videoHeight || v.height;
    const decode =
        P.hwDecode == null
            ? 'unknown (no codec info)'
            : P.hwDecode
              ? 'GPU-capable for this codec'
              : 'likely CPU (no power-efficient decoder)';
    const rows = [
        ['Video', `${w}×${ht}${v.fps ? ' · ' + v.fps + 'fps' : ''} · ${codecLabel(v) || (v.ext || '?').toUpperCase()}`],
        ['Decode', decode],
        ['Bitrate', `${mbps.toFixed(1)} Mbps avg → ${(mbps * rate).toFixed(1)} Mbps at ${fmtSpeed(rate)}`],
        ['Buffer', `${bufferedAhead().toFixed(1)} s ahead · ready ${P.video.readyState}/4`],
        [
            'Frames',
            `${dropped.toLocaleString()} dropped / ${total.toLocaleString()}` +
                (total ? ` (${((dropped / total) * 100).toFixed(1)}%)` : '')
        ],
        [
            'Stalls',
            `${h.stalls} (disk ${h.ioStalls} · decoder ${h.decodeStalls}) · ${(h.stallMs / 1000).toFixed(1)} s`
        ]
    ];
    el.innerHTML = rows.map(([k, val]) => `<b>${k}</b><span>${esc(val)}</span>`).join('');
}

function setStatsVisible(show) {
    const el = $('#pv-stats');
    if (!el) return;
    clearInterval(P.statsTimer);
    P.statsTimer = null;
    el.classList.toggle('show', show);
    if (!show) return;
    renderStats();
    P.statsTimer = setInterval(renderStats, 1000);
}

function toggleStats() {
    if (P.id == null) return;
    setStatsVisible(!$('#pv-stats')?.classList.contains('show'));
}

// Speed studio & HUD feedback inside player
function flashHud(text) {
    const hud = $('#pv-hud');
    if (!hud) return;
    hud.textContent = text;
    hud.classList.add('show');
    clearTimeout(P.hudTimer);
    P.hudTimer = setTimeout(() => hud.classList.remove('show'), 950);
}

function flashSkip(dir, text) {
    const el = $('#pv-skip-hud');
    if (!el) {
        flashHud(text);
        return;
    }
    el.textContent = text;
    el.classList.remove('back', 'fwd', 'show');
    void el.offsetWidth;
    el.classList.add(dir, 'show');
    clearTimeout(P.skipTimer);
    P.skipTimer = setTimeout(() => el.classList.remove('show'), 650);
}

/** Updates both the top-right OSD badge ("1.50x", "+10s") and `<video>.playbackRate` safely. */
function applyVideoRate(rate, showHud = true) {
    const norm = normalizeSpeed(rate);
    if (norm == null) return;
    P.requestedRate = norm;
    if (P.video.playbackRate === norm && P.video.defaultPlaybackRate === norm) {
        if (showHud) flashHud(fmtSpeed(norm));
        return;
    }
    P.settingRate = true;
    try {
        if (P.video.defaultPlaybackRate !== norm) P.video.defaultPlaybackRate = norm;
        if (P.video.playbackRate !== norm) P.video.playbackRate = norm;
    } catch {
        toast(`Browser cannot play at ${fmtSpeed(norm)}`, 'warn');
    } finally {
        setTimeout(() => {
            P.settingRate = false;
        }, 0);
    }
    if (showHud) flashHud(fmtSpeed(norm));
}

function setPlayerSpeed(val) {
    const norm = normalizeSpeed(val);
    if (norm == null) return;
    if (P.id != null) {
        const v = S.videos[P.id];
        if (v && v.customSpeed > 0) {
            updateVideoProps(P.id, { customSpeed: norm });
            applyVideoRate(norm);
            syncPlayerSpeedUI();
            return;
        }
    }
    setSpeed(norm);
    applyVideoRate(norm);
}

function syncPlayerSpeedUI() {
    const sp = activePlayerSpeed();
    const v = P.id != null ? S.videos[P.id] : null;
    const isPinned = !!(v && v.customSpeed > 0);
    const r = $('#pv-speed-range'),
        num = $('#pv-speed-num');
    if (r) {
        r.value = Math.min(SLIDER_MAX_SPEED, sp);
        r.style.setProperty(
            '--fill',
            ((Math.min(SLIDER_MAX_SPEED, sp) - MIN_SPEED) / (SLIDER_MAX_SPEED - MIN_SPEED)) * 100 +
                '%'
        );
    }
    if (num && document.activeElement !== num) num.value = sp.toFixed(2);
    $$('#pv-chips .chip[data-speed]').forEach(c =>
        c.classList.toggle('on', Math.abs(+c.dataset.speed - sp) < 1e-6)
    );
    const pinBtn = $('#pv-pin-speed'),
        pinLbl = $('#pv-pin-lbl');
    if (pinBtn && pinLbl) {
        pinBtn.classList.toggle('good', isPinned);
        pinLbl.textContent = isPinned ? `Pinned ${fmtSpeed(v.customSpeed)}` : 'Pin to video';
    }
    const warn = $('#pv-audio-warn');
    if (warn) warn.style.display = sp > 4 ? 'inline' : 'none';
    if (P.id != null && !P.loading && Math.abs(P.requestedRate - sp) > 1e-6) {
        applyVideoRate(sp, false);
    }
}

// Watch session telemetry
/** Accumulates real clock seconds vs. speed-adjusted video seconds since the last tick. */
function tickWatchSession(forcePause = false) {
    if (!P.sess) return;
    const nowP = performance.now();
    if (!P.video.paused && !P.video.ended && P.sess.lastTickMs != null) {
        const dtReal = Math.min(15, Math.max(0, (nowP - P.sess.lastTickMs) / 1000));
        const rate = P.video.playbackRate || activePlayerSpeed();
        P.sess.realAcc += dtReal;
        P.sess.contentAcc += dtReal * rate;
    }
    P.sess.lastTickMs = forcePause || P.video.paused || P.video.ended ? null : nowP;
}

function beginWatchSession(v) {
    P.sess = {
        videoPath: v.path,
        videoTitle: v.title,
        startedAt: Date.now(),
        realAcc: 0,
        contentAcc: 0,
        lastTickMs: performance.now(),
        completed: false
    };
}

/**
 * Tab hidden: persist the session so far while the page is still fully alive (IndexedDB writes
 * started during unload are often aborted), then keep counting in a fresh session if still playing.
 */
function checkpointWatchSession() {
    if (!P.sess || P.id == null) return;
    const playing = !P.video.paused && !P.video.ended;
    flushWatchSession();
    const v = S.videos[P.id];
    if (playing && v) beginWatchSession(v);
}

/** Saves the finished watch session (>= 3s) into SQLite/IndexedDB (using sendBeacon if tab is closing). */
function flushWatchSession(useBeacon = false) {
    if (!P.sess) return;
    tickWatchSession(true);
    const sess = P.sess;
    P.sess = null;
    if (sess.realAcc < 3 || !S.root) return;
    const payload = {
        playlistId: S.root,
        videoPath: sess.videoPath,
        videoTitle: sess.videoTitle,
        startedAt: sess.startedAt,
        endedAt: Date.now(),
        realSeconds: +sess.realAcc.toFixed(1),
        contentSeconds: +sess.contentAcc.toFixed(1),
        avgSpeed: +(
            sess.realAcc > 0 ? sess.contentAcc / sess.realAcc : activePlayerSpeed()
        ).toFixed(2),
        completed: !!sess.completed,
        dateIso: iso(today())
    };
    const v = S.videos.find(x => x.path === sess.videoPath);
    if (v) {
        v.watchSeconds = (v.watchSeconds || 0) + payload.contentSeconds;
        v.lastPlayedAt = payload.endedAt;
    }
    if (useBeacon && DB.driver.mode === 'sqlite' && navigator.sendBeacon) {
        navigator.sendBeacon(
            '/api/sessions',
            new Blob([JSON.stringify(payload)], { type: 'application/json' })
        );
        return;
    }
    DB.driver
        .addSession(payload)
        .then(() => {
            refreshGlobalDBState().then(() => schedule('tracker', 'tabs'));
        })
        .catch(() => {});
}

// Lifecycle & playback position persistence
/** Opens the modal player for video #id (or seeks directly if already playing that video). */
function openPlayer(id, seekSec = null) {
    const v = S.videos[id];
    if (!v) return;
    if (
        P.id === id &&
        P.modal.classList.contains('show') &&
        v.file &&
        P.video.getAttribute('src')
    ) {
        if (seekSec != null && isFinite(seekSec)) {
            if (P.loading) {
                P.pendingSeek = seekSec; // loadedmetadata will jump here instead of the resume point
                return;
            }
            P.video.currentTime = seekSec;
            P.video.play().catch(() => {});
            toast(`Jumped to ${clock(seekSec)}`);
        }
        return;
    }
    if (typeof P.pendingNotesFlush === 'function') {
        P.pendingNotesFlush();
        P.pendingNotesFlush = null;
    }
    if (P.id != null) {
        savePos(true);
        flushWatchSession();
    }
    stopCountdown();
    clearTimeout(P.scrubTimer);
    P.scrubTimer = null;
    P.pendingScrubTarget = null;
    clearTimeout(P.clickTimer); // a pending single-click must not toggle the NEXT video
    P.clickTimer = null;
    setBuffering(false);
    clearSubtitles();
    const oldUrl = P.url; // revoked only after the element has switched to the new source
    P.url = null;

    const seq = ++P.loadSeq;
    resetHealth();
    P.id = id;
    S.playing = id;
    P.resumed = false;
    P.pendingSeek = seekSec;
    P.countedPlay = false;
    P.autoMarked = false;
    P.lastTimeStr = '';
    P.lastSeekVal = -1;
    P.lastBufScale = '';

    const errEl = $('#pv-err'),
        errMsg = $('#pv-err-msg'),
        recBtn = $('#pv-reconnect-btn');
    if (!v.file) {
        P.loading = false;
        P.wantAutoplay = false;
        P.video.removeAttribute('src');
        P.video.load();
        if (oldUrl) URL.revokeObjectURL(oldUrl);
        errMsg.innerHTML =
            '<b style="color:#fff">Local folder isn\'t linked yet.</b><br>' +
            `This playlist was loaded from your Lite DB. Reconnect “${esc(S.root)}” ` +
            'to play the video file — your progress, notes &amp; speeds are ready.';
        recBtn.style.display = 'inline-flex';
        errEl.classList.add('show');
    } else {
        P.loading = true;
        P.wantAutoplay = true;
        recBtn.style.display = 'none';
        errMsg.innerHTML =
            '<b style="color:#fff">This browser can\'t play this file.</b><br>' +
            "Its codec isn't supported (common with some .mkv / .avi files). " +
            'Open it in your media player instead — you can still mark it watched here.';
        errEl.classList.remove('show');
        setBuffering(true);
        P.url = URL.createObjectURL(v.file);
        detectHwDecode(v, seq);

        const sp = activePlayerSpeed();
        P.requestedRate = sp;
        P.settingRate = true;
        P.video.preload = 'auto';
        P.video.disableRemotePlayback = true;
        P.video.defaultPlaybackRate = sp;
        P.video.src = P.url;
        try {
            P.video.playbackRate = sp;
        } catch {}
        if (oldUrl) URL.revokeObjectURL(oldUrl);
        setTimeout(() => {
            P.settingRate = false;
        }, 0);
        loadSubtitlesForVideo(v, seq);
    }

    P.modal.classList.add('show');
    P.modal.setAttribute('aria-hidden', 'false');
    // Theater mode: stop painting/compositing the dashboard (blurred sticky bars) behind the video
    document.body.classList.add('player-open');
    P.dragging = false;
    P.seeking = false;
    P.lastPtr.x = -999;
    P.lastPtr.y = -999;
    setPlayerIdle(false);
    setPointerIdle(false);
    R.player();
    if (v.file) wakePlayerControls();
    else {
        clearTimeout(P.idleTimer);
        clearTimeout(P.ptrIdleTimer);
        P.idleTimer = null;
        P.ptrIdleTimer = null;
    }
    $$('#tbody tr.vrow.playing').forEach(r => r.classList.remove('playing'));
    $(`#tbody tr.vrow[data-id="${id}"]`)?.classList.add('playing');
}

/** Saves current position, logs session time, frees blob URLs cleanly, and closes the player modal. */
function closePlayer() {
    if (P.id == null) return;
    if (typeof P.pendingNotesFlush === 'function') {
        P.pendingNotesFlush();
        P.pendingNotesFlush = null;
    }
    savePos(true);
    flushWatchSession();
    stopCountdown();
    setStatsVisible(false);
    setBuffering(false);
    clearTimeout(P.idleTimer);
    P.idleTimer = null;
    clearTimeout(P.ptrIdleTimer);
    P.ptrIdleTimer = null;
    clearTimeout(P.clickTimer);
    P.clickTimer = null;
    clearTimeout(P.scrubTimer);
    P.scrubTimer = null;
    P.pendingScrubTarget = null;
    P.loadSeq++;
    P.wantAutoplay = false;
    P.lastTimeStr = '';
    P.lastSeekVal = -1;
    P.lastBufScale = '';
    P.dragging = false;
    P.seeking = false;
    P.loading = false;
    P.resumed = false;
    P.video.pause();
    P.video.removeAttribute('src');
    P.video.load();
    clearSubtitles();
    if (P.url) URL.revokeObjectURL(P.url);
    P.url = null;
    P.id = null;
    S.playing = null;
    document.body.classList.remove('player-open');
    if (document.fullscreenElement === P.box) document.exitFullscreen().catch(() => {});
    $('#pv-study')?.classList.remove('show');
    P.box.classList.remove('has-study');
    setPlayerIdle(false);
    setPointerIdle(false);
    syncPlayPauseUI();
    syncFullscreenUI();
    P.modal.classList.remove('show');
    P.modal.setAttribute('aria-hidden', 'true');
    $$('#tbody tr.vrow.playing').forEach(r => r.classList.remove('playing'));
    schedule('cards', 'progress', 'rail', 'table', 'range', 'planner', 'stats', 'tracker', 'tabs');
    // DB summary reads were deferred during playback; refresh once now
    flushVideoPatches().then(() => refreshGlobalDBState()).then(() => schedule('tracker', 'tabs'));
}

/** Periodically stores playback timestamp (>5s and >10s before end) so next open resumes there. */
function savePos(force, fromUnload = false) {
    if (P.id == null || P.loading || !P.resumed || !P.video.getAttribute('src')) return;
    const now = Date.now();
    if (!force && now - P.lastSave < 30000) return;
    P.lastSave = now;
    const v = S.videos[P.id],
        t = P.video.currentTime;
    if (!v || !isFinite(t) || !v.file) return;
    const dur = P.video.duration || v.duration;
    const pos = t > 5 && t < dur - 10 ? Math.round(t) : 0;
    if (pos > 0) S.pos[v.path] = pos;
    else delete S.pos[v.path];
    v.pos = pos;
    v.maxPos = Math.max(v.maxPos || 0, Math.round(t));
    const body = { playlistId: S.root, updates: [{ path: v.path, pos, maxPos: v.maxPos }] };
    if (fromUnload && DB.driver.mode === 'sqlite') {
        try {
            fetch('/api/videos', {
                method: 'PATCH',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Requested-With': 'PlaylistAnalyzer'
                },
                body: JSON.stringify(body),
                keepalive: true
            }).catch(() => {});
            return;
        } catch {}
    }
    DB.driver.patchVideos(S.root, body.updates).catch(err => DB.notifyWriteError(err));
}

function renderPlayerStudy() {
    if (P.id == null) return;
    const v = S.videos[P.id];
    const bms = bookmarksFor(v.path);
    $('#pv-bm-count').textContent = String(bms.length);
    $('#pv-watch-stat').textContent =
        `${v.playCount || 0} plays · ${human(v.watchSeconds || 0)} studied`;
    $('#pv-bm-list').innerHTML = bms.length
        ? bms
              .map(
                  b => `<span class="bm-pill" data-pv-seek="${b.timeSec}">
                      <span class="bm-t">${clock(b.timeSec)}</span>
                      <span>${esc(b.label || 'Bookmark')}</span>
                      <button class="bm-del" data-pv-del-bm="${b.id}" title="Delete bookmark">×</button>
                  </span>`
              )
              .join('')
        : '<span class="muted" style="font-size:.8rem">' +
          'No bookmarks yet. Press <b>B</b> or click <b>+ Bookmark</b> while watching.' +
          '</span>';
    const notesEl = $('#pv-notes');
    // Refresh when not being typed in, and ALWAYS when it still shows another video's notes
    // (autoplay switches videos without moving focus; the next keystroke would save A's text into B)
    if (document.activeElement !== notesEl || notesEl.dataset.vid !== String(P.id)) {
        notesEl.value = v.notes || '';
        notesEl.dataset.vid = String(P.id);
    }
    renderSeekBookmarks();
}

R.player = () => {
    if (P.id == null) return;
    const v = S.videos[P.id];
    const sp = videoSpeed(v);
    $('#pv-title').textContent = v.title;
    const secPart = v.section ? ' · ' + v.section.split('/').join(' / ') : '';
    $('#pv-sub').textContent =
        `#${v.order} of ${S.videos.length}${secPart} · ` +
        `${clock(v.duration)} · ${clock(v.duration / sp)} at ${fmtSpeed(sp)}`;
    const w = isW(v);
    const btn = $('#pv-watched');
    btn.className = 'btn small' + (w ? ' good' : '');
    btn.innerHTML = w ? `<svg class="i"><use href="#i-check"/></svg>Watched` : 'Mark watched';
    const starBtn = $('#pv-star');
    starBtn.classList.toggle('star-on', !!v.starred);
    $('svg', starBtn).classList.toggle('fill', !!v.starred);
    $('#pv-prev').disabled = v.order <= 1;
    $('#pv-next').disabled = v.order >= S.videos.length;
    $('#pv-autoplay').checked = S.autoplay;
    const nx = nextEpisode(v);
    $('#pv-upnext').textContent = nx
        ? `Up next: #${nx.order} ${nx.title}`
        : 'Last video in the playlist';
    syncPlayerSpeedUI();
    syncPlayPauseUI();
    syncPlayerTimeline();
    syncVolumeUI();
    syncFullscreenUI();
    syncSubtitleUI();
    renderPlayerStudy();
};

/** The episode "Up next" points at: next unwatched one, else simply the following video. */
function nextEpisode(v) {
    return firstUnwatched(v.order) || S.videos[v.id + 1] || null;
}

function stopCountdown() {
    clearInterval(P.cd);
    P.cd = null;
    $('#upnext-ov').classList.remove('show');
}

function startCountdown(next) {
    stopCountdown();
    let n = 5;
    $('#un-title').textContent = `#${next.order} ${next.title}`;
    $('#un-count').textContent = n;
    $('#upnext-ov').classList.add('show');
    clearTimeout(P.idleTimer);
    setPlayerIdle(false);
    $('#un-play').onclick = () => openPlayer(next.id);
    P.cd = setInterval(() => {
        n--;
        $('#un-count').textContent = Math.max(0, n);
        if (n <= 0) {
            stopCountdown();
            openPlayer(next.id);
        }
    }, 1000);
}

// Media element event bindings
P.video.addEventListener('loadedmetadata', () => {
    if (P.id == null || !P.video.getAttribute('src')) return;
    const sp = activePlayerSpeed();
    applyVideoRate(sp, false);
    P.loading = false;
    const v = S.videos[P.id];
    const isSeek = P.pendingSeek != null;
    const pos = isSeek
        ? clamp(P.pendingSeek, 0, Math.max(0, (P.video.duration || 0) - 0.5))
        : v && S.pos[v.path];
    const maxSeek = isSeek
        ? Math.max(0, P.video.duration - 0.25)
        : Math.max(0, P.video.duration - 2);
    // Seek BEFORE calling play() so the decoder jumps straight to target keyframe with zero audio/frame blip
    if (!P.resumed && pos != null && pos > 0 && pos < maxSeek) {
        P.video.currentTime = pos;
        if (isSeek) toast(`Jumped to ${clock(pos)}`);
        else if (pos > 5) toast(`Resumed at ${clock(pos)}`);
    }
    P.pendingSeek = null;
    P.resumed = true;
    syncPlayerSpeedUI();
    syncPlayerTimeline();
    renderSeekBookmarks();
    syncPlayPauseUI();
    syncSubtitleUI();
    if (P.wantAutoplay) {
        P.wantAutoplay = false;
        P.video.play().catch(() => {
            syncPlayPauseUI();
            wakePlayerControls();
        });
    }
});

P.video.addEventListener('canplay', () => setBuffering(false));
P.video.addEventListener('playing', () => {
    setBuffering(false);
    onPlaybackResumed();
});
P.video.addEventListener('waiting', () => {
    if (P.id != null && P.video.getAttribute('src')) {
        setBuffering(true);
        onPlaybackStall();
    }
});
P.video.addEventListener('seeking', () => {
    P.lastSeekAt = performance.now();
    if (P.cd) stopCountdown(); // user rewound after the end: don't yank them to the next video
});
P.video.addEventListener('seeked', () => {
    setBuffering(false);
    onPlaybackResumed();
    syncPlayerTimeline();
});

P.video.addEventListener('play', () => {
    if (P.cd) stopCountdown(); // replaying after the end cancels "Up next"
    syncPlayPauseUI();
    wakePlayerControls();
    if (P.id == null) return;
    const v = S.videos[P.id];
    if (!v) return;
    if (!P.countedPlay) {
        P.countedPlay = true;
        v.playCount = (v.playCount || 0) + 1;
        v.lastPlayedAt = Date.now();
        DB.driver
            .patchVideos(S.root, [
                { path: v.path, playCountDelta: 1, lastPlayedAt: v.lastPlayedAt }
            ])
            .catch(() => {});
    }
    if (!P.sess || P.sess.videoPath !== v.path) beginWatchSession(v);
    else P.sess.lastTickMs = performance.now();
});

P.video.addEventListener('pause', () => {
    tickWatchSession(true);
    savePos(true);
    syncPlayPauseUI();
    wakePlayerControls();
});

P.video.addEventListener('timeupdate', () => {
    if (P.id == null) return;
    if (P.spinnerTimer && P.video.readyState >= 3) setBuffering(false);
    if (!P.seeking && !P.box.classList.contains('is-idle')) syncPlayerTimeline();
    tickWatchSession(false);
    savePos(false);
    const v = S.videos[P.id],
        dur = P.video.duration;
    if (!v || !dur) return;
    const pct = P.video.currentTime / dur;
    if (pct > 0.95 && !P.autoMarked) {
        P.autoMarked = true; // once per load, so un-marking near the end sticks
        if (!isW(v)) {
            setWatched([v.id], true);
            toast('Marked as watched ✓', 'good');
        }
    }
});

P.video.addEventListener('ended', () => {
    setBuffering(false);
    const dur = P.video.duration || S.videos[P.id]?.duration || 0;
    syncPlayerTimeline(dur);
    syncPlayPauseUI();
    clearTimeout(P.idleTimer);
    clearTimeout(P.ptrIdleTimer);
    P.idleTimer = null;
    P.ptrIdleTimer = null;
    setPlayerIdle(false);
    setPointerIdle(false);
    const v = S.videos[P.id];
    if (!v) return;
    if (P.sess) P.sess.completed = true;
    flushWatchSession();
    delete S.pos[v.path];
    v.pos = 0;
    v.maxPos = Math.round(dur);
    DB.driver.patchVideos(S.root, [{ path: v.path, pos: 0, maxPos: v.maxPos }]).catch(() => {});
    if (!isW(v)) setWatched([v.id], true);
    const next = nextEpisode(v);
    if (S.autoplay && next) startCountdown(next);
});

P.video.addEventListener('error', () => {
    setBuffering(false);
    P.loading = false;
    P.wantAutoplay = false;
    clearTimeout(P.idleTimer);
    clearTimeout(P.ptrIdleTimer);
    P.idleTimer = null;
    P.ptrIdleTimer = null;
    setPlayerIdle(false);
    setPointerIdle(false);
    syncPlayPauseUI();
    if (P.id != null && P.video.getAttribute('src')) $('#pv-err').classList.add('show');
});

P.video.addEventListener('volumechange', syncVolumeUI);

P.video.addEventListener('click', e => {
    if (e.button !== 0) return;
    clearTimeout(P.clickTimer);
    P.clickTimer = setTimeout(() => {
        P.clickTimer = null;
        togglePlayPause();
    }, 170);
});

P.video.addEventListener('dblclick', e => {
    clearTimeout(P.clickTimer);
    P.clickTimer = null;
    e.preventDefault();
    const rect = P.video.getBoundingClientRect();
    const relX = (e.clientX - rect.left) / (rect.width || 1);
    // Double-click left/right 22% edges to skip ±10s like Netflix/YouTube; center toggles fullscreen
    if (relX < 0.22) seekBy(-10);
    else if (relX > 0.78) seekBy(10);
    else toggleFullscreen();
});

P.video.addEventListener('ratechange', () => {
    if (P.id == null || P.loading || P.settingRate || !P.video.getAttribute('src')) return;
    const rate = P.video.playbackRate;
    if (Math.abs(rate - P.requestedRate) > 1e-4 && Math.abs(rate - activePlayerSpeed()) > 1e-4) {
        if (P.requestedRate > 4 && rate <= 4.01) return;
        P.requestedRate = rate;
        setPlayerSpeed(rate);
    }
});
