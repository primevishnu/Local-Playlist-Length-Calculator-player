/* ==========================================================================
   File System Intake, Metadata Probing & Playlist Loading
   Reads local video folders chosen by the user (via folder picker or drag-and-
   drop), measures video lengths right in the browser without uploading files,
   merges optional yt-dlp .info.json metadata, and saves playlists to the DB.
   ========================================================================== */

const hasFiles = e => Array.from(e.dataTransfer?.types || []).includes('Files');

/** Recursively walks a Chromium DirectoryHandle into a flat list of `{ file, path }` entries. */
async function filesFromDirectoryHandle(dirHandle) {
    const files = [];
    async function walk(handle, prefix) {
        for await (const [name, entry] of handle.entries()) {
            if (entry.kind === 'file') {
                const file = await entry.getFile();
                files.push({ file, path: prefix + name });
            } else if (entry.kind === 'directory') {
                await walk(entry, prefix + name + '/');
            }
        }
    }
    await walk(dirHandle, '');
    return { files, root: dirHandle.name, handle: dirHandle };
}

/** Extracts dropped files and nested subfolders from a browser drag-and-drop event. */
async function entriesFromDrop(dt) {
    const entries = Array.from(dt.items || [])
        .filter(i => i.kind === 'file')
        .map(i => i.webkitGetAsEntry && i.webkitGetAsEntry())
        .filter(Boolean);
    if (!entries.length)
        return {
            files: Array.from(dt.files || []).map(f => ({ file: f, path: f.name })),
            root: null
        };
    const out = [];
    async function walk(entry, prefix) {
        if (entry.isFile) {
            const f = await new Promise(res => entry.file(res, () => res(null)));
            if (f) out.push({ file: f, path: prefix + f.name });
        } else if (entry.isDirectory) {
            const reader = entry.createReader();
            let batch;
            do {
                batch = await new Promise(res => reader.readEntries(res, () => res([])));
                await Promise.all(batch.map(e => walk(e, prefix + entry.name + '/')));
            } while (batch.length);
        }
    }
    await Promise.all(entries.map(e => walk(e, '')));
    return {
        files: out,
        root: entries.length === 1 && entries[0].isDirectory ? entries[0].name : null
    };
}

/** Runs at most `limit` async tasks at a time so probing hundreds of videos doesn't overwhelm the browser. */
async function pool(items, limit, fn) {
    let next = 0;
    const worker = async () => {
        while (next < items.length) {
            const i = next++;
            await fn(items[i], i);
        }
    };
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

/** Measures a local video's duration and pixel resolution using an offscreen <video> element. */
function probe(file, timeoutMs = 12000) {
    return new Promise(resolve => {
        const v = document.createElement('video');
        v.preload = 'metadata';
        v.muted = true;
        const url = URL.createObjectURL(file);
        let done = false;
        const finish = res => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            v.removeAttribute('src');
            try {
                v.load();
            } catch {}
            URL.revokeObjectURL(url);
            resolve(res);
        };
        const ok = () =>
            isFinite(v.duration) && v.duration > 0
                ? { duration: v.duration, width: v.videoWidth, height: v.videoHeight }
                : { error: 'no-duration' };
        const timer = setTimeout(() => finish({ error: 'timeout' }), timeoutMs);
        v.onloadedmetadata = () => {
            // Some recorded WebM files omit total duration in the header (reporting Infinity);
            // seeking far ahead forces the browser to inspect the end and compute real duration.
            if (v.duration === Infinity) {
                v.ondurationchange = v.ontimeupdate = () => {
                    if (isFinite(v.duration) && v.duration > 0) finish(ok());
                };
                v.currentTime = 1e101;
                return;
            }
            finish(ok());
        };
        v.onerror = () => finish({ error: 'unsupported' });
        v.src = url;
    });
}

function setLoad(title, done, total, file, eta) {
    if (title != null) $('#load-title').textContent = title;
    $('#load-count').textContent = total ? `${done} / ${total} videos` : '';
    $('#load-bar').style.width = (total ? (done / total) * 100 : 0) + '%';
    if (file != null) $('#load-file').textContent = file;
    $('#load-eta').textContent = eta || '';
}

function buildSections(root, videos) {
    const m = new Map();
    for (const v of videos) {
        let s = m.get(v.section);
        if (!s) {
            s = {
                key: v.section,
                name: v.section ? v.section.split('/').join(' / ') : root,
                ids: [],
                total: 0
            };
            m.set(v.section, s);
        }
        s.ids.push(v.id);
        s.total += v.duration;
    }
    return [...m.values()];
}

/** Main folder-scanning pipeline: filters video files, reads yt-dlp info, probes lengths, and saves to DB. */
async function analyze(
    list,
    rootHint,
    dirHandle = null,
    forceRescan = false,
    preservePaths = false
) {
    if (S.view === 'loading') return;
    if (!list.length) {
        toast('That folder is empty.', 'warn');
        return;
    }

    // Strip top-level wrapper folder name when all dropped paths share one common root
    let paths = list.map(x => x.path.replace(/\\/g, '/'));
    const firsts = new Set(paths.map(p => p.split('/')[0]));
    let root = rootHint;
    if (!preservePaths && firsts.size === 1 && paths.every(p => p.includes('/'))) {
        root = root || [...firsts][0];
        paths = paths.map(p => p.slice(p.indexOf('/') + 1));
    }
    root = root || 'Dropped files';

    const vids = [],
        infos = [];
    list.forEach((x, i) => {
        const n = x.file.name.toLowerCase();
        if (n.endsWith('.info.json')) {
            infos.push({ file: x.file, path: paths[i] });
            return;
        }
        const ext = n.includes('.') ? n.split('.').pop() : '';
        if (VIDEO_EXT.includes(ext) || (x.file.type || '').startsWith('video/'))
            vids.push({ file: x.file, path: paths[i], ext });
    });
    if (!vids.length) {
        toast(`No video files found in “${root}”.`, 'warn', 3500);
        return;
    }

    closePlayer();
    const token = ++S.job;
    S.abort = false;
    const prevView = S.videos.length ? 'dashboard' : 'landing';
    showView('loading');
    const t0 = performance.now();

    let cachedData = null;
    if (S.allPlaylists.some(p => p.id === root || p.root === root)) {
        try {
            cachedData = await DB.driver.getPlaylist(root);
        } catch {}
    }
    const cachedByPath = new Map((cachedData?.videos || []).map(v => [v.path, v]));

    // Parse yt-dlp metadata if present
    const infoByBase = new Map(),
        infoById = new Map();
    if (infos.length) {
        setLoad('Reading yt-dlp metadata…', 0, 0, `${infos.length} .info.json files`);
        await pool(infos, 4, async it => {
            if (S.abort) return;
            try {
                const j = JSON.parse(await it.file.text());
                if (j._type === 'playlist') return;
                const d = {
                    title: j.title || j.fulltitle,
                    uploader: j.uploader || j.channel,
                    date: j.upload_date,
                    duration: +j.duration || 0,
                    plIndex: +j.playlist_index || 0,
                    id: j.id
                };
                infoByBase.set(it.path.slice(0, -'.info.json'.length).toLowerCase(), d);
                if (d.id) infoById.set(String(d.id), d);
            } catch {}
        });
    }
    const matchInfo = it => {
        const base = it.path.replace(/\.[^./]+$/, '').toLowerCase();
        if (infoByBase.has(base)) return infoByBase.get(base);
        const m = it.file.name.match(/\[([A-Za-z0-9_-]{6,})\]\.[^.]+$/);
        return m ? infoById.get(m[1]) : null;
    };

    // Probe durations concurrently (using DB cache hit when size & path match)
    const out = [],
        skipped = [];
    let done = 0,
        cacheHits = 0;
    setLoad('Analyzing videos…', 0, vids.length, '');
    await pool(vids, 6, async it => {
        if (S.abort || S.job !== token) return;
        $('#load-file').textContent = it.path;
        const cached = !forceRescan ? cachedByPath.get(it.path) : null;
        const info = matchInfo(it);
        let r;
        if (
            cached &&
            cached.size === it.file.size &&
            cached.duration > 0 &&
            cached.source === 'video'
        ) {
            r = { duration: cached.duration, width: cached.width || 0, height: cached.height || 0 };
            cacheHits++;
        } else {
            r = await probe(it.file);
        }
        let duration = r.duration || 0,
            source = 'video';
        if (!duration && info && info.duration) {
            duration = info.duration;
            source = 'info';
        }
        if (duration > 0) {
            const name = it.file.name;
            const cut = it.path.lastIndexOf('/');
            out.push({
                path: it.path,
                name,
                ext: it.ext || '',
                file: it.file,
                size: it.file.size,
                section: cut > 0 ? it.path.slice(0, cut) : '',
                title:
                    (info && info.title) ||
                    name
                        .replace(/\.[^.]+$/, '')
                        .replace(/\s*\[[A-Za-z0-9_-]{11}\]$/, '')
                        .trim() ||
                    name,
                duration,
                width: r.width || 0,
                height: r.height || 0,
                source,
                uploader: info?.uploader || '',
                date: info?.date || '',
                plIndex: info?.plIndex || 0,
                hasInfo: !!info
            });
        } else {
            skipped.push({
                name: it.path,
                reason:
                    r.error === 'timeout'
                        ? 'timed out reading metadata'
                        : 'format/codec not supported by this browser'
            });
        }
        done++;
        const el = (performance.now() - t0) / 1000;
        const eta =
            done < vids.length
                ? `About ${human((el / done) * (vids.length - done))} left`
                : 'Finishing up…';
        setLoad(null, done, vids.length, null, eta);
    });

    if (S.job !== token) return;
    if (S.abort) {
        showView(prevView);
        toast('Analysis cancelled');
        return;
    }
    if (!out.length) {
        showView(prevView);
        toast(`None of the ${vids.length} videos could be read by this browser.`, 'warn', 4500);
        return;
    }
    if (dirHandle) await HandleStore.set(root, dirHandle);
    await commit(root, out, skipped, ((performance.now() - t0) / 1000).toFixed(1), cacheHits);
}

/** Hydrates in-memory state `S` from scanned videos merged with saved progress/notes/bookmarks from DB. */
function applyLoadedPlaylist(root, videos, skipped, dbRes) {
    const dbVidMap = new Map((dbRes?.videos || []).map(v => [v.path, v]));
    const pl = dbRes?.playlist;
    S.root = root;
    S.videos = videos.map((v, i) => {
        const dbv = dbVidMap.get(v.path);
        return {
            ...v,
            id: i,
            order: i + 1,
            watched: !!dbv?.watched,
            watchedAt: dbv?.watchedAt || null,
            pos: dbv?.pos || 0,
            maxPos: dbv?.maxPos || 0,
            playCount: dbv?.playCount || 0,
            watchSeconds: dbv?.watchSeconds || 0,
            customSpeed: dbv?.customSpeed ?? null,
            starred: !!dbv?.starred,
            notes: dbv?.notes || '',
            lastPlayedAt: dbv?.lastPlayedAt || null
        };
    });
    S.skipped = skipped || [];
    S.infoMatched = S.videos.filter(v => v.hasInfo).length;
    S.maxDur = S.videos.reduce((m, v) => Math.max(m, +v.duration || 0), 0);
    S.watched = new Set(S.videos.filter(v => v.watched).map(v => v.path));
    S.pos = {};
    S.videos.forEach(v => {
        if (v.pos > 5) S.pos[v.path] = Math.round(v.pos);
    });
    S.bookmarks = dbRes?.bookmarks || [];
    S.playlistNotes = pl?.notes || '';
    if (pl?.speed > 0) S.speed = clamp(+pl.speed, MIN_SPEED, MAX_SPEED);
    if (pl?.planMins >= 5) S.plan.mins = clamp(+pl.planMins, 5, 720);
    if (Array.isArray(pl?.planDays) && pl.planDays.length === 7) S.plan.days = pl.planDays;
    if (pl?.planStart) S.plan.start = pl.planStart;
    if (pl?.planTarget) S.plan.target = pl.planTarget;
    S.wver++;
    S.vver++;

    S.sections = buildSections(root, S.videos);
    S.group = S.sections.length > 1;
    S.collapsed.clear();
    S.search = '';
    $('#search').value = '';
    S.filter = 'all';
    S.durFilter = null;
    S.sort = { key: 'order', col: 'order', asc: true };
    S.range = { from: 1, to: Math.max(1, S.videos.length) };
    S.lastCheck = null;
    S.schedAll = false;
    wasComplete = S.videos.length > 0 && S.videos.every(isW);
}

/** Sorts videos, detects duplicate size/duration pairs, writes the playlist to DB, and opens Dashboard. */
async function commit(root, out, skipped, secs, cacheHits = 0) {
    out.sort(
        (a, b) =>
            collator.compare(a.section, b.section) ||
            (a.plIndex && b.plIndex ? a.plIndex - b.plIndex : 0) ||
            collator.compare(a.name, b.name)
    );
    const seen = new Map();
    out.forEach((v, i) => {
        v.id = i;
        v.order = i + 1;
        const k = v.size + '|' + Math.round(v.duration);
        if (seen.has(k)) v.dupOf = seen.get(k);
        else seen.set(k, v.order);
    });

    const secList = buildSections(root, out).map(s => ({
        key: s.key,
        name: s.name,
        count: s.ids.length,
        total: s.total
    }));
    const dbVideos = out.map(v => ({
        path: v.path,
        order: v.order,
        section: v.section,
        name: v.name,
        title: v.title,
        ext: v.ext,
        duration: v.duration,
        width: v.width,
        height: v.height,
        size: v.size,
        uploader: v.uploader,
        date: v.date,
        plIndex: v.plIndex,
        hasInfo: v.hasInfo,
        dupOf: v.dupOf ?? null,
        source: v.source
    }));
    const dbRes = await DB.driver.upsertPlaylist({
        id: root,
        root,
        sections: secList,
        videos: dbVideos,
        speed: S.speed,
        planMins: S.plan.mins,
        planDays: S.plan.days,
        planStart: S.plan.start,
        planTarget: S.plan.target
    });

    applyLoadedPlaylist(root, out, skipped, dbRes);
    await refreshGlobalDBState();

    showView('dashboard');
    showTab('videos');
    renderAll();

    const pending = S.pendingPlay;
    S.pendingPlay = null;
    if (pending) {
        const match = S.videos.find(v => v.path === pending.path) || S.videos[0];
        if (match && match.file) openPlayer(match.id, pending.seekSec);
    } else {
        toast(
            cacheHits
                ? `Loaded ${out.length} videos (${cacheHits} from DB cache) in ${secs}s`
                : `Analyzed ${out.length} videos in ${secs}s`,
            'good'
        );
    }
}

/** Opens a previously saved playlist straight from the database without needing its video files yet. */
async function openCachedPlaylist(playlistId) {
    S.job++;
    S.abort = true;
    const dbRes = await DB.driver.getPlaylist(playlistId);
    if (!dbRes || !dbRes.videos?.length) {
        toast('No cached videos found for this playlist', 'warn');
        return;
    }
    await DB.driver.patchPlaylist(playlistId, { lastOpenedAt: Date.now() }).catch(() => {});
    const cachedVideos = dbRes.videos.map(v => ({ ...v, file: null }));
    applyLoadedPlaylist(dbRes.playlist.root || playlistId, cachedVideos, [], dbRes);
    await refreshGlobalDBState();
    showView('dashboard');
    showTab('videos');
    renderAll();
    toast(`Opened “${S.root}” from Lite DB`, 'good');
}

/** Re-links a cached DB playlist back to its local folder so videos can play again (remembering seek spot). */
async function reconnectFolder(pendingPlay = null, targetRoot = null) {
    if (pendingPlay) S.pendingPlay = pendingPlay;
    const lookupRoot = targetRoot || S.root;
    const savedHandle = lookupRoot ? await HandleStore.get(lookupRoot) : null;
    if (savedHandle && window.isSecureContext) {
        try {
            const perm = await savedHandle.requestPermission({ mode: 'read' });
            if (perm === 'granted') {
                const res = await filesFromDirectoryHandle(savedHandle);
                await analyze(res.files, res.root, res.handle, false, true);
                return;
            }
        } catch {}
    }
    if (typeof openPicker === 'function') openPicker();
}
