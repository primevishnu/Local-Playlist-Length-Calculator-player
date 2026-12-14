/* ==========================================================================
   DOM Event Bindings, Keyboard Shortcuts, Tooltips & App Initialization
   Wires up buttons, sliders, tables, modal popups, hotkeys, and startup
   bootstrapping after the page and earlier JS modules finish loading.
   ========================================================================== */

const folderInput = $('#folder-input');
/** Opens the best folder picker supported by the browser (Chromium API on localhost, else hidden file input). */
const openPicker = async (fromReconnect = false) => {
    if (S.view === 'loading') return;
    if (!fromReconnect) S.pendingPlay = null;
    if (window.showDirectoryPicker && window.isSecureContext) {
        try {
            const dirHandle = await window.showDirectoryPicker({ mode: 'read' });
            const res = await filesFromDirectoryHandle(dirHandle);
            await analyze(res.files, res.root, res.handle, false, true);
            return;
        } catch (err) {
            if (err && err.name === 'AbortError') {
                S.pendingPlay = null;
                return;
            }
        }
    }
    folderInput.click();
};

folderInput.addEventListener('change', e => {
    const list = Array.from(e.target.files).map(f => ({
        file: f,
        path: f.webkitRelativePath || f.name
    }));
    folderInput.value = '';
    analyze(list, null);
});
$('#open-btn').addEventListener('click', () => openPicker(false));
$('#drop-zone').addEventListener('click', () => openPicker(false));
$('#drop-zone').addEventListener('keydown', e => {
    if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openPicker(false);
    }
});
$('#load-cancel').addEventListener('click', () => {
    S.abort = true;
    $('#load-title').textContent = 'Cancelling…';
    if (typeof abortActiveProbes === 'function') abortActiveProbes();
});
$('#db-pill').addEventListener('click', () => {
    if (S.view === 'dashboard') showTab('tracker');
    else openDbModal();
});

// Global folder drag & drop
let dragDepth = 0;
const dragOverlay = $('#drag-overlay');
window.addEventListener('dragenter', e => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth++;
    dragOverlay.classList.add('show');
});
window.addEventListener('dragover', e => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
});
window.addEventListener('dragleave', e => {
    if (!hasFiles(e)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) dragOverlay.classList.remove('show');
});
window.addEventListener('drop', async e => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth = 0;
    dragOverlay.classList.remove('show');
    if (S.view === 'loading') return;
    S.pendingPlay = null; // a cancelled Reconnect dialog must not auto-play into an unrelated drop
    const { files, root } = await entriesFromDrop(e.dataTransfer);
    analyze(files, root);
});

// Standard modals
const helpModal = $('#help-modal');
const openHelp = () => {
    helpModal.classList.add('show');
    helpModal.setAttribute('aria-hidden', 'false');
};
const closeHelp = () => {
    helpModal.classList.remove('show');
    helpModal.setAttribute('aria-hidden', 'true');
};
$('#help-btn').addEventListener('click', openHelp);
helpModal.addEventListener('click', e => {
    if (e.target === helpModal || e.target.closest('[data-close]')) closeHelp();
});
videoModal.addEventListener('click', e => {
    if (e.target === videoModal || e.target.closest('[data-close]')) closeVideoModal();
});
dbModal.addEventListener('click', e => {
    if (e.target === dbModal || e.target.closest('[data-close]')) closeDbModal();
});

// Export dropdown & JSON file inputs
const menu = $('#export-menu');
$('#export-btn').addEventListener('click', e => {
    e.stopPropagation();
    menu.classList.toggle('show');
});
document.addEventListener('click', e => {
    if (!e.target.closest('.menu-wrap')) menu.classList.remove('show');
});
menu.addEventListener('click', async e => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    menu.classList.remove('show');
    const act = b.dataset.act;
    if (act === 'csv') exportCSV();
    else if (act === 'sched-csv') exportScheduleCSV();
    else if (act === 'copy')
        toast(
            (await copyText(summaryText())) ? 'Summary copied to clipboard' : 'Could not copy',
            'good'
        );
    else if (act === 'backup') backup();
    else if (act === 'restore') $('#restore-input').click();
    else if (act === 'db-export') await exportFullDB();
    else if (act === 'db-import') $('#db-import-input').click();
});

$('#restore-input').addEventListener('change', async e => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    try {
        await importPayloadFromJson(JSON.parse(await f.text()));
    } catch {
        toast('That file is not a valid progress or DB backup', 'warn');
    }
});

$('#db-import-input').addEventListener('change', async e => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    try {
        await importPayloadFromJson(JSON.parse(await f.text()));
    } catch {
        toast('Could not import database JSON', 'warn');
    }
});

// Notices & landing recent playlist cards
$('#notice').addEventListener('click', e => {
    const b = e.target.closest('[data-dismiss]');
    if (b) {
        b.closest('.notice').remove();
        return;
    }
    if (e.target.closest('[data-act="reconnect-folder"]')) reconnectFolder();
});

$('#recent').addEventListener('click', async e => {
    const card = e.target.closest('.recent-card');
    if (!card) return;
    const pid = card.dataset.id,
        root = card.dataset.root;
    if (e.target.closest('[data-forget]')) {
        if (!confirm(`Delete “${root}” and its tracked videos/bookmarks from the database?`))
            return;
        await DB.driver.deletePlaylist(pid, true);
        await HandleStore.del(pid);
        await refreshGlobalDBState();
        renderLandingDB();
        toast(`Deleted “${root}” from database`);
        return;
    }
    if (e.target.closest('[data-link-pl]')) {
        await reconnectFolder(null, root);
        return;
    }
    await openCachedPlaylist(pid);
});
$('#recent').addEventListener('keydown', async e => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const card = e.target.closest('.recent-card');
    if (!card || e.target.closest('button')) return;
    e.preventDefault();
    await openCachedPlaylist(card.dataset.id);
});

// Featured episode billboard, horizontal rail & dynamic card spotlight
$('#featured-banner')?.addEventListener('click', e => {
    const playBtn = e.target.closest('[data-feat-play]');
    if (playBtn) {
        openPlayer(+playBtn.dataset.featPlay);
        return;
    }
    const detBtn = e.target.closest('[data-feat-details]');
    if (detBtn) openVideoModal(+detBtn.dataset.featDetails);
});

$('#episode-rail-wrap')?.addEventListener('click', e => {
    const navBtn = e.target.closest('[data-rail-dir]');
    if (navBtn) {
        const rail = $('#episode-rail');
        if (rail) rail.scrollBy({ left: +navBtn.dataset.railDir * 540, behavior: 'smooth' });
        return;
    }
    const card = e.target.closest('[data-ep-play]');
    if (card) openPlayer(+card.dataset.epPlay);
});
$('#episode-rail-wrap')?.addEventListener('keydown', e => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const card = e.target.closest('[data-ep-play]');
    if (!card) return;
    e.preventDefault();
    openPlayer(+card.dataset.epPlay);
});

document.addEventListener('pointermove', e => {
    const card = e.target.closest?.('.speed-card');
    if (!card) return;
    const r = card.getBoundingClientRect();
    card.style.setProperty('--mx', e.clientX - r.left + 'px');
    card.style.setProperty('--my', e.clientY - r.top + 'px');
});

// Dashboard speed controls & progress card
document.addEventListener('click', e => {
    const del = e.target.closest('[data-del-preset]');
    if (del) {
        e.stopPropagation();
        removeCustomPreset(+del.dataset.delPreset);
        return;
    }
    const c = e.target.closest('.chip[data-speed]');
    if (!c) return;
    if (c.closest('#pv-chips')) setPlayerSpeed(+c.dataset.speed);
    else setSpeed(+c.dataset.speed);
});
$('#speed').addEventListener('input', e => setSpeed(parseFloat(e.target.value)));
const speedNum = $('#speed-num');
speedNum.addEventListener('change', e => {
    const norm = normalizeSpeed(e.target.value);
    if (norm != null) setSpeed(norm);
    e.target.value = S.speed.toFixed(2);
});
speedNum.addEventListener('keydown', e => {
    if (e.key === 'Enter') {
        e.preventDefault();
        speedNum.blur();
    }
});
$('#speed-minus').addEventListener('click', () => setSpeed(S.speed - 0.05));
$('#speed-plus').addEventListener('click', () => setSpeed(S.speed + 0.05));
$('#speed-pin-preset').addEventListener('click', () => addCustomPreset(S.speed));

$('#cards').addEventListener('click', e => {
    const card = e.target.closest('.speed-card');
    if (!card) return;
    if (card.dataset.speed === 'custom') $('#speed-num').focus();
    else setSpeed(+card.dataset.speed);
});
$('#show-seg').addEventListener('click', e => {
    const b = e.target.closest('[data-show]');
    if (!b) return;
    S.show = b.dataset.show;
    savePrefs();
    schedule('cards');
});

$('#continue-btn').addEventListener('click', () => {
    const v = firstUnwatched();
    if (v) openPlayer(v.id);
});
$('#reset-btn').addEventListener('click', async () => {
    if (
        !confirm(
            `Reset watched progress for “${S.root}”? (Notes & watch session history stay intact)`
        )
    )
        return;
    S.videos.forEach(v => {
        v.watched = false;
        v.watchedAt = null;
        v.pos = 0;
        v.maxPos = 0;
    });
    S.watched.clear();
    S.pos = {};
    wasComplete = false;
    S.wver++;
    if (S.root) await DB.driver.resetPlaylist(S.root);
    await refreshGlobalDBState();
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
    toast('Progress reset');
});
$('#kv-finish-row').addEventListener('click', () => showTab('planner'));

// Tabs & Videos toolbar/table/range
$$('.tab').forEach(b => b.addEventListener('click', () => showTab(b.dataset.tab)));
window.addEventListener('resize', debounce(moveInk, 100));

$('#search').addEventListener(
    'input',
    debounce(e => {
        S.search = e.target.value;
        schedule('table', 'tabs');
    }, 120)
);
$('#filter-seg').addEventListener('click', e => {
    const b = e.target.closest('[data-filter]');
    if (!b) return;
    S.filter = b.dataset.filter;
    schedule('table', 'tabs');
});
$('#group-toggle').addEventListener('change', e => {
    S.group = e.target.checked;
    schedule('table');
});
$('#collapse-all').addEventListener('click', () => {
    if (S.collapsed.size >= S.sections.length) S.collapsed.clear();
    else S.sections.forEach(s => S.collapsed.add(s.key));
    schedule('table');
});
$('#dur-chip').addEventListener('click', e => {
    if (e.target.closest('[data-act="clear-dur"]')) {
        S.durFilter = null;
        schedule('table', 'tabs');
    }
});

$$('th[data-sort]').forEach(th =>
    th.addEventListener('click', () => {
        if (S.sort.col === th.dataset.col) S.sort.asc = !S.sort.asc;
        else
            S.sort = {
                key: th.dataset.sort,
                col: th.dataset.col,
                asc: th.dataset.sort === 'order' || th.dataset.sort === 'title'
            };
        schedule('table');
    })
);
$('#check-all').addEventListener('click', e => {
    e.preventDefault();
    const ids = S.visibleIds;
    if (!ids.length) return;
    const all = ids.every(id => isW(S.videos[id]));
    setWatched(ids, !all);
    toast(`${all ? 'Unmarked' : 'Marked'} ${ids.length} videos`);
});

const tbody = $('#tbody');
tbody.addEventListener('click', e => {
    const el = e.target.closest('[data-act]');
    if (!el) return;
    const act = el.dataset.act;
    const row = el.closest('tr');
    if (act === 'check') {
        e.preventDefault();
        onCheck(+row.dataset.id, e.shiftKey);
    } else if (act === 'play') openPlayer(+row.dataset.id);
    else if (act === 'star') {
        const id = +row.dataset.id,
            v = S.videos[id];
        if (v) updateVideoProps(id, { starred: !v.starred });
    } else if (act === 'details') openVideoModal(+row.dataset.id);
    else if (act === 'collapse') {
        const k = row.dataset.sec;
        S.collapsed.has(k) ? S.collapsed.delete(k) : S.collapsed.add(k);
        schedule('table');
    } else if (act === 'secmark') {
        const sec = S.sections.find(s => s.key === row.dataset.sec);
        const all = sec.ids.every(id => isW(S.videos[id]));
        setWatched(sec.ids, !all);
        toast(`${all ? 'Unmarked' : 'Marked'} “${sec.name}”`);
    } else if (act === 'clear-filters') {
        S.search = '';
        $('#search').value = '';
        S.filter = 'all';
        S.durFilter = null;
        schedule('table', 'tabs');
    }
});
tbody.addEventListener('dblclick', e => {
    if (e.target.closest('[data-act], .chk')) return;
    const row = e.target.closest('tr.vrow');
    if (row) openPlayer(+row.dataset.id);
});

const onRange = () => {
    const n = S.videos.length;
    S.range.from = clamp(parseInt($('#rg-from').value) || 1, 1, n);
    S.range.to = clamp(parseInt($('#rg-to').value) || n, 1, n);
    schedule('range');
};
$('#rg-from').addEventListener('input', onRange);
$('#rg-to').addEventListener('input', onRange);
$('#rg-from').addEventListener('change', () => schedule('range'));
$('#rg-to').addEventListener('change', () => schedule('range'));
const rangeIds = () => {
    const a = Math.min(S.range.from, S.range.to),
        b = Math.max(S.range.from, S.range.to);
    return S.videos.slice(a - 1, b).map(v => v.id);
};
$('#rg-mark').addEventListener('click', () => {
    const ids = rangeIds();
    setWatched(ids, true);
    toast(`Marked #${S.range.from}–#${S.range.to} watched`);
});
$('#rg-play').addEventListener('click', () => {
    const ids = rangeIds();
    if (!ids.length) return;
    const first = ids.map(id => S.videos[id]).find(v => !isW(v)) || S.videos[ids[0]];
    if (first) openPlayer(first.id);
});

// Planner inputs
$('#pl-days').innerHTML = [1, 2, 3, 4, 5, 6, 0]
    .map(d => `<button class="day" data-day="${d}">${DAY_NAMES[d]}</button>`)
    .join('');
const planChanged = () => {
    savePrefs();
    savePlaylistMeta();
    schedule('planner', 'progress', 'tabs');
};
$('#pl-mins-range').addEventListener('input', e => {
    S.plan.mins = +e.target.value;
    $('#pl-mins').value = S.plan.mins;
    planChanged();
});
$('#pl-mins').addEventListener('input', e => {
    const v = parseInt(e.target.value);
    if (v >= 5) {
        S.plan.mins = clamp(v, 5, 720);
        planChanged();
    }
});
$('#pl-mins').addEventListener('change', e => {
    e.target.value = S.plan.mins;
});
$('#pl-days').addEventListener('click', e => {
    const b = e.target.closest('.day');
    if (!b) return;
    S.plan.days[+b.dataset.day] = S.plan.days[+b.dataset.day] ? 0 : 1;
    planChanged();
});
$('#pl-start').addEventListener('change', e => {
    if (e.target.value) {
        S.plan.start = e.target.value;
        planChanged();
    }
});
$('#pl-target').addEventListener('change', e => {
    if (e.target.value) {
        S.plan.target = e.target.value;
        savePlaylistMeta();
        schedule('planner');
    }
});
$('#tg-quick').addEventListener('click', e => {
    const b = e.target.closest('[data-add]');
    if (!b) return;
    S.plan.target = iso(addDays(parseISO(S.plan.start) || today(), +b.dataset.add));
    savePlaylistMeta();
    schedule('planner');
});
$('#tab-planner').addEventListener('click', e => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    if (b.dataset.act === 'use-mins') {
        S.plan.mins = +b.dataset.v;
        planChanged();
        toast(`Daily pace set to ${S.plan.mins} min`);
    } else if (b.dataset.act === 'use-speed') {
        setSpeed(+b.dataset.v);
        toast(`Speed set to ${fmtSpeed(S.speed)}`);
    } else if (b.dataset.act === 'sched-all') {
        S.schedAll = !S.schedAll;
        schedule('planner');
    }
});
$('#sched-csv').addEventListener('click', exportScheduleCSV);

// Stats & Tracker & DB manager handlers
$('#stats-body').addEventListener('click', e => {
    const el = e.target.closest('[data-act]');
    if (!el) return;
    if (el.dataset.act === 'play') openPlayer(+el.dataset.id);
    else if (el.dataset.act === 'hist') {
        const b = histBuckets[+el.dataset.i];
        S.durFilter = b;
        S.filter = 'all';
        showTab('videos');
        schedule('table', 'tabs');
    } else if (el.dataset.act === 'gosec') {
        const key = el.dataset.sec;
        S.group = true;
        S.collapsed.delete(key);
        S.search = '';
        $('#search').value = '';
        S.durFilter = null;
        S.filter = 'all';
        showTab('videos');
        R.table();
        R.tabs();
        const row = $$('#tbody tr.sec').find(r => r.dataset.sec === key);
        row?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
});

document.addEventListener('click', handleDbActions);
document.addEventListener('input', e => {
    if (!e.target.matches('[data-db-search]')) return;
    S.dbSearch = e.target.value;
    const filtered = filteredDbPlaylists();
    const card = e.target.closest('.db-card');
    if (card) {
        const listEl = $('[data-db-list]', card),
            cntEl = $('[data-db-count]', card);
        if (listEl) listEl.innerHTML = dbPlaylistRowsHTML(filtered);
        if (cntEl) cntEl.textContent = String(filtered.length);
    }
});

$('#tracker-body').addEventListener('input', e => {
    if (e.target.id === 'pl-notes-input') {
        S.playlistNotes = e.target.value;
        savePlaylistMeta();
    }
});
$('#tracker-body').addEventListener('change', e => {
    if (e.target.id === 'tr-all-sess') {
        S.trackerAllSessions = e.target.checked;
        R.tracker();
    }
});
$('#tracker-body').addEventListener('click', async e => {
    const tf = e.target.closest('[data-tf]');
    if (tf) {
        S.trackerFilter = tf.dataset.tf;
        R.tracker();
        return;
    }
    const tp = e.target.closest('[data-tr-play]');
    if (tp) {
        openPlayer(+tp.dataset.trPlay);
        return;
    }
    const te = e.target.closest('[data-tr-edit]');
    if (te) {
        openVideoModal(+te.dataset.trEdit);
        return;
    }
    const ts = e.target.closest('[data-tr-seek]');
    if (ts) {
        openPlayer(+ts.dataset.trSeek, +ts.dataset.t);
        return;
    }
    const ds = e.target.closest('[data-del-sess]');
    if (ds) {
        const sid = +ds.dataset.delSess;
        const sObj = S.sessions.find(x => x.id === sid);
        await DB.driver.deleteSession(sid);
        if (sObj && sObj.playlistId === S.root) {
            const v = S.videos.find(x => x.path === sObj.videoPath);
            if (v) v.watchSeconds = Math.max(0, (v.watchSeconds || 0) - (sObj.contentSeconds || 0));
        }
        await refreshGlobalDBState();
        R.tracker();
        R.tabs();
        toast('Session deleted');
        return;
    }
    if (e.target.closest('#ms-add')) {
        const vid = S.videos[+$('#ms-video').value];
        const rawMins = parseFloat($('#ms-mins').value);
        if (!vid || !isFinite(rawMins) || rawMins <= 0) {
            toast('Enter minutes watched (> 0)', 'warn');
            return;
        }
        const mins = clamp(rawMins, 0.5, 600);
        const sp = normalizeSpeed($('#ms-speed').value) || S.speed;
        const realSec = mins * 60;
        await DB.driver.addSession({
            playlistId: S.root,
            videoPath: vid.path,
            videoTitle: vid.title,
            startedAt: Date.now() - realSec * 1000,
            endedAt: Date.now(),
            realSeconds: realSec,
            contentSeconds: realSec * sp,
            avgSpeed: sp,
            completed: false,
            dateIso: iso(today())
        });
        vid.watchSeconds = (vid.watchSeconds || 0) + realSec * sp;
        await refreshGlobalDBState();
        R.tracker();
        R.tabs();
        toast(`Logged ${mins}m session at ${fmtSpeed(sp)}`, 'good');
    }
});

// Video Details Modal events
$('#vm-body').addEventListener('click', async e => {
    if (vmId == null) return;
    const v = S.videos[vmId];
    if (e.target.id === 'vm-save-speed') {
        const raw = $('#vm-speed').value.trim();
        const sp = raw ? normalizeSpeed(raw) : null;
        if (raw && sp == null) {
            toast('Enter a valid speed between 0.25x and 16x', 'warn');
            return;
        }
        updateVideoProps(vmId, { customSpeed: sp });
        renderVideoModal();
        toast(
            sp ? `Pinned ${fmtSpeed(sp)} to this video` : 'Speed set to playlist default',
            'good'
        );
    } else if (e.target.id === 'vm-clear-speed') {
        updateVideoProps(vmId, { customSpeed: null });
        renderVideoModal();
        toast('Cleared pinned video speed');
    } else if (e.target.id === 'vm-star') {
        updateVideoProps(vmId, { starred: !v.starred });
        renderVideoModal();
    } else if (e.target.closest('#vm-play')) {
        const playId = vmId;
        closeVideoModal();
        openPlayer(playId);
    } else if (e.target.closest('[data-vm-del-bm]')) {
        const bid = +e.target.closest('[data-vm-del-bm]').dataset.vmDelBm;
        await DB.driver.deleteBookmark(bid);
        S.bookmarks = S.bookmarks.filter(b => b.id !== bid);
        renderVideoModal();
        schedule('table', 'tracker', 'tabs');
        toast('Bookmark removed');
    } else if (e.target.closest('[data-vm-seek]')) {
        const sec = +e.target.closest('[data-vm-seek]').dataset.vmSeek;
        const playId = vmId;
        closeVideoModal();
        openPlayer(playId, sec);
    }
});
$('#vm-body').addEventListener(
    'input',
    debounce(e => {
        if (vmId == null || e.target.id !== 'vm-notes') return;
        updateVideoProps(vmId, { notes: e.target.value });
    }, 300)
);

// Player overlay controls, scrub/volume/PiP/fullscreen & idle wakeup bindings
$('#pv-close').addEventListener('click', closePlayer);
P.modal.addEventListener('click', e => {
    if (e.target === P.modal) closePlayer();
});
$('#pv-playpause').addEventListener('click', togglePlayPause);
$('#pv-back10')?.addEventListener('click', () => seekBy(-10));
$('#pv-fwd10')?.addEventListener('click', () => seekBy(10));
$('#pv-cc')?.addEventListener('click', toggleSubtitles);
$('#pv-prev').addEventListener('click', () => {
    if (P.id > 0) openPlayer(P.id - 1);
});
$('#pv-next').addEventListener('click', () => {
    if (P.id < S.videos.length - 1) openPlayer(P.id + 1);
});
$('#pv-err-next').addEventListener('click', () => {
    if (P.id < S.videos.length - 1) openPlayer(P.id + 1);
    else closePlayer();
});
$('#pv-reconnect-btn').addEventListener('click', () => {
    if (P.id == null) return;
    const v = S.videos[P.id];
    reconnectFolder({ path: v.path, seekSec: P.pendingSeek });
});
$('#pv-autoplay').addEventListener('change', e => {
    S.autoplay = e.target.checked;
    if (!S.autoplay) stopCountdown(); // turning autoplay off cancels a running "Up next"
    savePrefs();
    wakePlayerControls();
});
$('#pv-watched').addEventListener('click', () => {
    if (P.id != null) {
        setWatched([P.id], !isW(S.videos[P.id]));
        wakePlayerControls();
    }
});
$('#pv-star').addEventListener('click', () => {
    if (P.id != null) {
        updateVideoProps(P.id, { starred: !S.videos[P.id].starred });
        wakePlayerControls();
    }
});
$('#un-cancel').addEventListener('click', () => {
    stopCountdown();
    wakePlayerControls();
});

const pvSeek = $('#pv-seek'),
    pvSeekWrap = $('#pv-seek-wrap'),
    pvSeekTip = $('#pv-seek-tip');
pvSeek.addEventListener('pointerdown', () => {
    P.dragging = true;
    P.seeking = true;
    wakePlayerControls();
});
pvSeek.addEventListener('input', () => {
    wakePlayerControls();
    const v = P.id != null ? S.videos[P.id] : null;
    const dur =
        Number.isFinite(P.video.duration) && P.video.duration > 0
            ? P.video.duration
            : v?.duration || 0;
    if (!dur) return;
    const ratio = Math.min(1, Math.max(0, parseFloat(pvSeek.value) / 1000));
    const targetTime = ratio * dur;
    if (P.dragging) {
        P.seeking = true;
        syncPlayerTimeline(targetTime);
        scrubVideoTo(targetTime, false);
    } else {
        // Keyboard step on focused range slider: commit directly without leaving P.seeking stuck
        P.seeking = false;
        syncPlayerTimeline(targetTime);
        scrubVideoTo(targetTime, true);
    }
});
pvSeek.addEventListener('change', () => {
    const v = P.id != null ? S.videos[P.id] : null;
    const dur =
        Number.isFinite(P.video.duration) && P.video.duration > 0
            ? P.video.duration
            : v?.duration || 0;
    if (dur) {
        const ratio = Math.min(1, Math.max(0, parseFloat(pvSeek.value) / 1000));
        scrubVideoTo(ratio * dur, true);
    }
    P.seeking = false;
    P.dragging = false;
    syncPlayerTimeline();
    wakePlayerControls();
});
pvSeekWrap.addEventListener('pointermove', e => {
    const v = P.id != null ? S.videos[P.id] : null;
    const dur =
        Number.isFinite(P.video.duration) && P.video.duration > 0
            ? P.video.duration
            : v?.duration || 0;
    if (!dur) {
        pvSeekTip.classList.remove('show');
        return;
    }
    const rect = pvSeek.getBoundingClientRect();
    const pct = rect.width > 0 ? Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)) : 0;
    pvSeekTip.textContent = clock(pct * dur);
    pvSeekTip.style.left = (pct * 100).toFixed(2) + '%';
    pvSeekTip.classList.add('show');
});
pvSeekWrap.addEventListener('pointerleave', () => pvSeekTip.classList.remove('show'));

$('#pv-mute').addEventListener('click', () => {
    P.video.muted = !P.video.muted;
    if (!P.video.muted && P.video.volume === 0) P.video.volume = 0.7;
    syncVolumeUI();
    saveVolumePrefs();
    wakePlayerControls();
});
const pvVol = $('#pv-vol');
pvVol.addEventListener('pointerdown', () => {
    P.dragging = true;
    wakePlayerControls();
});
pvVol.addEventListener('input', e => {
    const val = Math.min(1, Math.max(0, parseFloat(e.target.value)));
    P.video.volume = val;
    P.video.muted = val === 0;
    syncVolumeUI();
    wakePlayerControls();
});
pvVol.addEventListener('change', () => {
    P.dragging = false;
    saveVolumePrefs();
    wakePlayerControls();
});
$('.pv-vol-wrap')?.addEventListener(
    'wheel',
    e => {
        e.preventDefault();
        const delta = e.deltaY < 0 ? 0.05 : -0.05;
        const next = clamp((P.video.muted ? 0 : P.video.volume) + delta, 0, 1);
        P.video.volume = next;
        P.video.muted = next === 0;
        syncVolumeUI();
        saveVolumePrefs();
        flashHud(`Vol ${Math.round(next * 100)}%`);
        wakePlayerControls();
    },
    { passive: false }
);

const pvPipBtn = $('#pv-pip');
if (document.pictureInPictureEnabled && pvPipBtn) {
    pvPipBtn.style.display = '';
    pvPipBtn.addEventListener('click', async () => {
        if (P.id == null || !P.video.getAttribute('src')) return;
        try {
            if (document.pictureInPictureElement === P.video) await document.exitPictureInPicture();
            else await P.video.requestPictureInPicture();
        } catch {}
        wakePlayerControls();
    });
}
$('#pv-fs').addEventListener('click', toggleFullscreen);
document.addEventListener('fullscreenchange', () => {
    syncFullscreenUI();
    wakePlayerControls();
});

P.modal.addEventListener('pointermove', onPlayerPointerMove);
P.modal.addEventListener('pointerdown', () => wakePlayerControls());
P.modal.addEventListener('touchstart', () => wakePlayerControls(), { passive: true });
P.box.addEventListener('focusin', () => wakePlayerControls());
P.box.addEventListener('focusout', () => {
    setTimeout(() => {
        if (P.id != null && canAutoHide()) wakePlayerControls();
    }, 50);
});
P.stage.addEventListener('pointerleave', () => {
    if (!P.dragging && !P.seeking && canAutoHide()) wakePlayerControls(450);
});

const releasePlayerDrag = () => {
    if (P.dragging || P.seeking) {
        if (P.seeking && P.pendingScrubTarget != null) scrubVideoTo(P.pendingScrubTarget, true);
        P.dragging = false;
        P.seeking = false;
        wakePlayerControls();
    }
};
window.addEventListener('pointerup', releasePlayerDrag);
window.addEventListener('pointercancel', releasePlayerDrag);
window.addEventListener('blur', releasePlayerDrag);

// Player custom speed studio & study drawer
const pvSpeedRange = $('#pv-speed-range');
pvSpeedRange.addEventListener('pointerdown', () => {
    P.dragging = true;
    wakePlayerControls();
});
pvSpeedRange.addEventListener('input', e => {
    setPlayerSpeed(parseFloat(e.target.value));
    wakePlayerControls();
});
pvSpeedRange.addEventListener('change', () => {
    P.dragging = false;
    wakePlayerControls();
});

const pvSpeedNum = $('#pv-speed-num');
pvSpeedNum.addEventListener('change', e => {
    const norm = normalizeSpeed(e.target.value);
    if (norm != null) setPlayerSpeed(norm);
    e.target.value = activePlayerSpeed().toFixed(2);
});
pvSpeedNum.addEventListener('keydown', e => {
    if (e.key === 'Enter') {
        e.preventDefault();
        pvSpeedNum.blur();
    }
});
$('#pv-sp-minus').addEventListener('click', () => setPlayerSpeed(activePlayerSpeed() - 0.05));
$('#pv-sp-plus').addEventListener('click', () => setPlayerSpeed(activePlayerSpeed() + 0.05));
$('#pv-sp-1x').addEventListener('click', () => setPlayerSpeed(1));
$('#pv-pin-speed').addEventListener('click', () => {
    if (P.id == null) return;
    const v = S.videos[P.id];
    if (v.customSpeed > 0) {
        updateVideoProps(P.id, { customSpeed: null });
        applyVideoRate(S.speed);
        toast(`Unpinned — using playlist speed (${fmtSpeed(S.speed)})`);
    } else {
        const sp = activePlayerSpeed();
        updateVideoProps(P.id, { customSpeed: sp });
        toast(`Pinned ${fmtSpeed(sp)} to this video`, 'good');
    }
});

$('#pv-notes-btn').addEventListener('click', () => {
    const open = $('#pv-study').classList.toggle('show');
    P.box.classList.toggle('has-study', open);
    if (open) {
        clearTimeout(P.idleTimer);
        setPlayerIdle(false);
    } else wakePlayerControls();
});

async function addBookmarkAtNow() {
    if (P.id == null) return;
    const v = S.videos[P.id];
    const t = v.file ? P.video.currentTime || 0 : S.pos[v.path] || 0;
    const inp = $('#pv-bm-label');
    const label = inp.value.trim() || `Bookmark @ ${clock(t)}`;
    const bm = await DB.driver.addBookmark({
        playlistId: S.root,
        videoPath: v.path,
        timeSec: Math.round(t),
        label
    });
    S.bookmarks.push(bm);
    inp.value = '';
    $('#pv-study').classList.add('show');
    P.box.classList.add('has-study');
    renderPlayerStudy();
    await refreshGlobalDBState();
    schedule('table', 'tracker', 'tabs');
    toast(`Saved bookmark at ${clock(t)}`, 'good');
}

$('#pv-bm-add').addEventListener('click', () => {
    $('#pv-study').classList.add('show');
    P.box.classList.add('has-study');
    addBookmarkAtNow();
});
$('#pv-bm-save').addEventListener('click', addBookmarkAtNow);
$('#pv-bm-label').addEventListener('keydown', e => {
    if (e.key === 'Enter') {
        e.preventDefault();
        addBookmarkAtNow();
    }
});
$('#pv-bm-list').addEventListener('click', async e => {
    const del = e.target.closest('[data-pv-del-bm]');
    if (del) {
        e.stopPropagation();
        const bid = +del.dataset.pvDelBm;
        await DB.driver.deleteBookmark(bid);
        S.bookmarks = S.bookmarks.filter(b => b.id !== bid);
        renderPlayerStudy();
        await refreshGlobalDBState();
        schedule('table', 'tracker', 'tabs');
        return;
    }
    const pill = e.target.closest('[data-pv-seek]');
    if (pill && P.id != null) {
        const sec = +pill.dataset.pvSeek;
        if (S.videos[P.id]?.file) {
            P.video.currentTime = sec;
            P.video.play().catch(() => {});
        } else {
            toast(`Reconnect folder to jump to ${clock(sec)}`);
        }
    }
});
let _pvNotesTimer = null;
$('#pv-notes').addEventListener('input', e => {
    if (P.id == null) return;
    const targetId = P.id;
    const textVal = e.target.value;
    $('#pv-notes-status').textContent = 'Saving…';
    clearTimeout(_pvNotesTimer);
    const flush = () => {
        clearTimeout(_pvNotesTimer);
        _pvNotesTimer = null;
        P.pendingNotesFlush = null;
        if (S.videos[targetId]) {
            updateVideoProps(targetId, { notes: textVal });
            if ($('#pv-notes-status')) $('#pv-notes-status').textContent = 'Saved to DB';
        }
    };
    P.pendingNotesFlush = flush;
    _pvNotesTimer = setTimeout(flush, 280);
});

// Floating tooltip that follows mouseover on any element with a `data-tip="..."` attribute
const tip = $('#tip');
function posTip(e) {
    const g = 14,
        r = tip.getBoundingClientRect();
    let x = e.clientX + g,
        y = e.clientY + g;
    if (x + r.width > innerWidth - 8) x = e.clientX - r.width - g;
    if (y + r.height > innerHeight - 8) y = e.clientY - r.height - g;
    tip.style.left = Math.max(8, x) + 'px';
    tip.style.top = Math.max(8, y) + 'px';
}
document.addEventListener('pointerover', e => {
    const t = e.target.closest?.('[data-tip]');
    if (!t || !t.dataset.tip || e.pointerType === 'touch') {
        tip.classList.remove('show');
        return;
    }
    tip.textContent = t.dataset.tip;
    tip.classList.add('show');
    posTip(e);
});
document.addEventListener('pointermove', e => {
    if (tip.classList.contains('show')) posTip(e);
});
document.addEventListener('scroll', () => tip.classList.remove('show'), true);

// Keyboard shortcuts (ignored while typing inside text boxes or holding Ctrl/Alt/Cmd)
document.addEventListener('keydown', e => {
    const tag = e.target.tagName;
    const typing =
        (tag === 'INPUT' && !['checkbox', 'range', 'radio', 'button'].includes(e.target.type)) ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT';
    if (e.key === 'Escape') {
        if (helpModal.classList.contains('show')) closeHelp();
        else if (videoModal.classList.contains('show')) closeVideoModal();
        else if (dbModal.classList.contains('show')) closeDbModal();
        else if (P.id != null) {
            if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
            else closePlayer();
        } else if (menu.classList.contains('show')) menu.classList.remove('show');
        else if (typing) e.target.blur();
        return;
    }
    if (typing || e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === '?') {
        openHelp();
        return;
    }
    const anyModalOpen =
        helpModal.classList.contains('show') ||
        videoModal.classList.contains('show') ||
        dbModal.classList.contains('show');
    if (k === 'o' && !anyModalOpen && P.id == null) {
        openPicker(false);
        return;
    }
    if (S.view !== 'dashboard' || anyModalOpen) return;
    const inPlayer = P.id != null;
    const step = e.shiftKey ? 0.05 : 0.25;
    if (inPlayer) {
        const isSlider = tag === 'INPUT' && e.target.type === 'range';
        wakePlayerControls();
        if (k === ' ') {
            e.preventDefault();
            togglePlayPause();
            return;
        }
        if (k === 'k') {
            e.preventDefault();
            togglePlayPause();
            return;
        }
        if (k === 'f') {
            e.preventDefault();
            toggleFullscreen();
            return;
        }
        if (k === 'c') {
            e.preventDefault();
            toggleSubtitles();
            return;
        }
        if (k === 'i') {
            e.preventDefault();
            toggleStats();
            return;
        }
        if ((k === 'arrowright' && !isSlider) || k === 'l') {
            e.preventDefault();
            seekBy(10);
            return;
        }
        if ((k === 'arrowleft' && !isSlider) || k === 'j') {
            e.preventDefault();
            seekBy(-10);
            return;
        }
        if (k === 'arrowup' && !isSlider) {
            e.preventDefault();
            const next = clamp((P.video.muted ? 0 : P.video.volume) + 0.05, 0, 1);
            P.video.volume = next;
            P.video.muted = next === 0;
            syncVolumeUI();
            saveVolumePrefs();
            flashHud(`Vol ${Math.round(next * 100)}%`);
            return;
        }
        if (k === 'arrowdown' && !isSlider) {
            e.preventDefault();
            const next = clamp((P.video.muted ? 0 : P.video.volume) - 0.05, 0, 1);
            P.video.volume = next;
            P.video.muted = next === 0;
            syncVolumeUI();
            saveVolumePrefs();
            flashHud(`Vol ${Math.round(next * 100)}%`);
            return;
        }
        if (k === 'n') {
            $('#pv-next').click();
            return;
        }
        if (k === 'p') {
            $('#pv-prev').click();
            return;
        }
        if (k === 'm') {
            $('#pv-watched').click();
            return;
        }
        if (k === 'b') {
            e.preventDefault();
            addBookmarkAtNow();
            return;
        }
        if (k === '[' || k === '{') {
            setPlayerSpeed(Math.round((activePlayerSpeed() - step) * 20) / 20);
            return;
        }
        if (k === ']' || k === '}') {
            setPlayerSpeed(Math.round((activePlayerSpeed() + step) * 20) / 20);
            return;
        }
        if (k === '0') {
            setPlayerSpeed(1);
            return;
        }
        return;
    }
    if (k === '[' || k === '{') setSpeed(Math.round((S.speed - step) * 20) / 20);
    else if (k === ']' || k === '}') setSpeed(Math.round((S.speed + step) * 20) / 20);
    else if (k === '0') setSpeed(1);
    else if (k === '/') {
        e.preventDefault();
        showTab('videos');
        $('#search').focus();
    } else if (k === '1') showTab('videos');
    else if (k === '2') showTab('planner');
    else if (k === '3') showTab('stats');
    else if (k === '4') showTab('tracker');
    else if (k === 'c') $('#continue-btn').click();
});

// Flush pending notes, resume timestamp and watch session to DB right before tab hides or closes
document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
        if (typeof P.pendingNotesFlush === 'function') {
            P.pendingNotesFlush();
            P.pendingNotesFlush = null;
        }
        flushVideoPatches();
        savePos(true);
        checkpointWatchSession();
    }
});
window.addEventListener('pagehide', () => savePos(true, true));
window.addEventListener('beforeunload', () => {
    if (typeof P.pendingNotesFlush === 'function') {
        P.pendingNotesFlush();
        P.pendingNotesFlush = null;
    }
    flushVideoPatches();
    savePos(true, true);
    flushWatchSession(true);
});

/** Runs once on page load: shows Landing screen, initializes DB, restores saved settings & library. */
async function initApp() {
    renderSpeedChips();
    updateSpeedUI(false);
    showView('landing');
    try {
        const boot = await DB.init();
        const st = boot.settings || {};
        if (st.speed != null) S.speed = clamp(+st.speed || 1.5, MIN_SPEED, MAX_SPEED);
        if (Array.isArray(st.customPresets))
            S.customPresets = st.customPresets.map(normalizeSpeed).filter(Boolean);
        if (st.show === 'remaining') S.show = 'remaining';
        if (st.mins >= 5) S.plan.mins = clamp(+st.mins, 5, 720);
        if (Array.isArray(st.days) && st.days.length === 7) S.plan.days = st.days;
        if (st.autoplay === false) S.autoplay = false;
        // Captions are opt-in (C key); legacy 'subtitlesOn' was auto-saved as true, so it is ignored
        S.subtitlesOn = st.captionsOn === true;
        S.allPlaylists = boot.playlists || [];
        S.sessions = boot.sessions || [];
        S.dbStats = boot.stats || null;
        renderSpeedChips();
        updateSpeedUI(false);
        if (S.view === 'landing') renderLandingDB();
    } catch (err) {
        console.error('DB init failed:', err);
    }
}

initApp();
