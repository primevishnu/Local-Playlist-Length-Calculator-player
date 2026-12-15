/* ==========================================================================
   Persistence Layer: Handle Cache, SQLite REST Driver & IndexedDB Fallback
   Saves everything automatically in one of two ways:
     1. SqliteDriver -> talks to server.py on localhost to store a real SQLite file on disk.
     2. IdbDriver    -> saves directly inside the browser's IndexedDB when opened offline (file://).
   Both expose the exact same methods so the rest of the app never has to care which is active.
   ========================================================================== */

/** Remembers folder permissions (Chromium localhost only) so users can reconnect folders in 1 click. */
const HandleStore = {
    _open() {
        return new Promise((res, rej) => {
            if (!window.indexedDB) return rej(new Error('no-idb'));
            const req = indexedDB.open('PlaylistAnalyzerHandles', 1);
            req.onupgradeneeded = () => {
                if (!req.result.objectStoreNames.contains('handles'))
                    req.result.createObjectStore('handles');
            };
            req.onsuccess = () => res(req.result);
            req.onerror = () => rej(req.error);
        });
    },
    async get(key) {
        try {
            const db = await this._open();
            return await new Promise(res => {
                const r = db.transaction('handles', 'readonly').objectStore('handles').get(key);
                r.onsuccess = () => res(r.result || null);
                r.onerror = () => res(null);
            });
        } catch {
            return null;
        }
    },
    async set(key, handle) {
        if (!handle) return;
        try {
            const db = await this._open();
            await new Promise(res => {
                const tx = db.transaction('handles', 'readwrite');
                tx.objectStore('handles').put(handle, key);
                tx.oncomplete = () => res();
                tx.onerror = () => res();
            });
        } catch {}
    },
    async del(key) {
        try {
            const db = await this._open();
            await new Promise(res => {
                const tx = db.transaction('handles', 'readwrite');
                tx.objectStore('handles').delete(key);
                tx.oncomplete = () => res();
                tx.onerror = () => res();
            });
        } catch {}
    }
};

/** Backend adapter that sends JSON HTTP requests to our local Python server (server.py). */
const SqliteDriver = {
    mode: 'sqlite',
    async _req(url, opts = {}) {
        // Custom header proves the request came from our app (CSRF defense in server.py)
        const headers = { 'X-Requested-With': 'PlaylistAnalyzer', ...(opts.headers || {}) };
        if (opts.body && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
        const r = await fetch(url, { ...opts, headers });
        if (!r.ok) {
            let msg = `HTTP ${r.status}`;
            try {
                const j = await r.json();
                if (j.error) msg = j.error;
            } catch {}
            throw new Error(msg);
        }
        return r.json();
    },
    async bootstrap() {
        return this._req('/api/bootstrap');
    },
    async putSettings(updates) {
        return (await this._req('/api/settings', { method: 'PUT', body: JSON.stringify(updates) }))
            .settings;
    },
    async listPlaylists() {
        return (await this._req('/api/playlists')).playlists;
    },
    async getPlaylist(id) {
        const r = await fetch('/api/playlist?id=' + encodeURIComponent(id));
        if (r.status === 404) return null;
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
    },
    async upsertPlaylist(payload) {
        return this._req('/api/playlist/upsert', { method: 'POST', body: JSON.stringify(payload) });
    },
    async patchPlaylist(id, patch) {
        return this._req('/api/playlist', {
            method: 'PATCH',
            body: JSON.stringify({ id, ...patch })
        });
    },
    async deletePlaylist(id, includeSessions = false) {
        return this._req(
            `/api/playlist?id=${encodeURIComponent(id)}&includeSessions=${includeSessions ? 1 : 0}`,
            { method: 'DELETE' }
        );
    },
    async resetPlaylist(id) {
        return this._req('/api/playlist/reset', { method: 'POST', body: JSON.stringify({ id }) });
    },
    async patchVideos(playlistId, updates) {
        return this._req('/api/videos', {
            method: 'PATCH',
            body: JSON.stringify({ playlistId, updates })
        });
    },
    async addBookmark(bm) {
        return (await this._req('/api/bookmarks', { method: 'POST', body: JSON.stringify(bm) }))
            .bookmark;
    },
    async deleteBookmark(id) {
        return this._req('/api/bookmark?id=' + encodeURIComponent(id), { method: 'DELETE' });
    },
    async addSession(sess) {
        return (await this._req('/api/sessions', { method: 'POST', body: JSON.stringify(sess) }))
            .session;
    },
    async listSessions(playlistId = null, limit = 250) {
        const q = new URLSearchParams({ limit: String(limit) });
        if (playlistId) q.set('playlistId', playlistId);
        return (await this._req('/api/sessions?' + q)).sessions;
    },
    async deleteSession(id) {
        return this._req('/api/session?id=' + encodeURIComponent(id), { method: 'DELETE' });
    },
    async getDbStats() {
        return this._req('/api/db/stats');
    },
    async exportAll() {
        return this._req('/api/db/export');
    },
    async importAll(data, merge = true) {
        return this._req('/api/db/import', {
            method: 'POST',
            body: JSON.stringify({ data, merge })
        });
    },
    async vacuum() {
        return this._req('/api/db/vacuum', { method: 'POST', body: '{}' });
    },
    async clearAll() {
        return this._req('/api/db/clear', { method: 'POST', body: '{}' });
    }
};

/** Offline storage adapter using browser IndexedDB (with an in-memory map fallback if IDB is restricted). */
/** True when a stored video row carries anything the user would be upset to lose. */
function hasUserData(v) {
    return !!(
        v.watched ||
        String(v.notes || '').trim() ||
        v.starred ||
        v.customSpeed > 0 ||
        v.pos > 0 ||
        v.maxPos > 0 ||
        v.playCount > 0 ||
        v.watchSeconds > 0
    );
}

const IdbDriver = {
    mode: 'indexeddb',
    _db: null,
    _useMem: false,
    _mem: {
        settings: new Map(),
        playlists: new Map(),
        videos: new Map(),
        bookmarks: [],
        sessions: [],
        nextBm: 1,
        nextSess: 1
    },
    async _open() {
        if (this._useMem) return null;
        if (this._db) return this._db;
        try {
            this._db = await new Promise((res, rej) => {
                if (!window.indexedDB) return rej(new Error('no-idb'));
                const req = indexedDB.open('PlaylistAnalyzerDB', 1);
                req.onupgradeneeded = () => {
                    const db = req.result;
                    if (!db.objectStoreNames.contains('app_settings'))
                        db.createObjectStore('app_settings', { keyPath: 'key' });
                    if (!db.objectStoreNames.contains('playlists'))
                        db.createObjectStore('playlists', { keyPath: 'id' });
                    if (!db.objectStoreNames.contains('videos')) {
                        const vs = db.createObjectStore('videos', {
                            keyPath: ['playlistId', 'path']
                        });
                        vs.createIndex('by_playlist', 'playlistId', { unique: false });
                    }
                    if (!db.objectStoreNames.contains('bookmarks')) {
                        const bs = db.createObjectStore('bookmarks', {
                            keyPath: 'id',
                            autoIncrement: true
                        });
                        bs.createIndex('by_playlist', 'playlistId', { unique: false });
                    }
                    if (!db.objectStoreNames.contains('watch_sessions')) {
                        const ss = db.createObjectStore('watch_sessions', {
                            keyPath: 'id',
                            autoIncrement: true
                        });
                        ss.createIndex('by_playlist', 'playlistId', { unique: false });
                        ss.createIndex('by_date', 'dateIso', { unique: false });
                    }
                };
                req.onsuccess = () => res(req.result);
                req.onerror = () => rej(req.error);
                // Another tab holds an older version open: don't hang forever waiting for it
                req.onblocked = () => rej(new Error('IndexedDB upgrade blocked by another open tab'));
            });
            // Let a future version in another tab upgrade, and reopen if the browser closes the
            // connection (storage pressure / site data cleared) instead of failing every later write.
            this._db.onversionchange = () => {
                this._db?.close();
                this._db = null;
            };
            this._db.onclose = () => {
                this._db = null;
            };
            return this._db;
        } catch (err) {
            this._useMem = true;
            console.error('IndexedDB unavailable, using in-memory storage:', err);
            try {
                toast(
                    'Browser storage is unavailable (private window or blocked site data) — ' +
                        'progress will NOT be saved after this tab closes. ' +
                        'Use Launch Analyzer.bat for permanent SQLite storage.',
                    'warn',
                    9000
                );
            } catch {}
            return null;
        }
    },
    async _all(storeName, idxName, key) {
        const db = await this._open();
        if (!db) {
            if (storeName === 'app_settings') return [...this._mem.settings.values()];
            if (storeName === 'playlists') return [...this._mem.playlists.values()];
            if (storeName === 'videos') {
                const rows = [...this._mem.videos.values()];
                return idxName === 'by_playlist' ? rows.filter(r => r.playlistId === key) : rows;
            }
            if (storeName === 'bookmarks')
                return idxName === 'by_playlist'
                    ? this._mem.bookmarks.filter(r => r.playlistId === key)
                    : [...this._mem.bookmarks];
            if (storeName === 'watch_sessions')
                return idxName === 'by_playlist'
                    ? this._mem.sessions.filter(r => r.playlistId === key)
                    : [...this._mem.sessions];
            return [];
        }
        return new Promise((res, rej) => {
            const st = db.transaction(storeName, 'readonly').objectStore(storeName);
            const req = idxName ? st.index(idxName).getAll(key) : st.getAll();
            req.onsuccess = () => res(req.result || []);
            req.onerror = () => rej(req.error);
        });
    },
    async _tx(storeNames, mode, fn) {
        const db = await this._open();
        if (!db) {
            const m = this._mem;
            const makeSt = sn => ({
                get: k => ({
                    result:
                        sn === 'playlists'
                            ? m.playlists.get(k)
                            : sn === 'videos'
                              ? m.videos.get(k[0] + '\0' + k[1])
                              : sn === 'watch_sessions'
                                ? m.sessions.find(x => x.id === k)
                                : undefined,
                    _mem: true
                }),
                put: obj => {
                    if (sn === 'app_settings') m.settings.set(obj.key, obj);
                    else if (sn === 'playlists') m.playlists.set(obj.id, obj);
                    else if (sn === 'videos') m.videos.set(obj.playlistId + '\0' + obj.path, obj);
                },
                add: obj => {
                    if (sn === 'bookmarks') {
                        const id = m.nextBm++;
                        m.bookmarks.push({ ...obj, id });
                        return { result: id, _mem: true };
                    }
                    if (sn === 'watch_sessions') {
                        const id = m.nextSess++;
                        m.sessions.push({ ...obj, id });
                        return { result: id, _mem: true };
                    }
                    return { result: undefined, _mem: true };
                },
                delete: k => {
                    if (sn === 'playlists') m.playlists.delete(k);
                    else if (sn === 'videos') m.videos.delete(k[0] + '\0' + k[1]);
                    else if (sn === 'bookmarks') m.bookmarks = m.bookmarks.filter(x => x.id !== k);
                    else if (sn === 'watch_sessions')
                        m.sessions = m.sessions.filter(x => x.id !== k);
                },
                clear: () => {
                    if (sn === 'app_settings') m.settings.clear();
                    else if (sn === 'playlists') m.playlists.clear();
                    else if (sn === 'videos') m.videos.clear();
                    else if (sn === 'bookmarks') m.bookmarks = [];
                    else if (sn === 'watch_sessions') m.sessions = [];
                },
                getAll: () => ({
                    result:
                        sn === 'bookmarks'
                            ? [...m.bookmarks]
                            : sn === 'watch_sessions'
                              ? [...m.sessions]
                              : [],
                    _mem: true
                }),
                index: () => ({
                    getAllKeys: pid => ({
                        result:
                            sn === 'videos'
                                ? [...m.videos.values()]
                                      .filter(v => v.playlistId === pid)
                                      .map(v => [v.playlistId, v.path])
                                : sn === 'bookmarks'
                                  ? m.bookmarks.filter(b => b.playlistId === pid).map(b => b.id)
                                  : m.sessions.filter(s => s.playlistId === pid).map(s => s.id),
                        _mem: true
                    }),
                    getAll: pid => ({
                        result:
                            sn === 'videos'
                                ? [...m.videos.values()].filter(v => v.playlistId === pid)
                                : [],
                        _mem: true
                    })
                })
            });
            return await fn({ objectStore: makeSt });
        }
        return new Promise((res, rej) => {
            const tx = db.transaction(storeNames, mode);
            let out;
            Promise.resolve(fn(tx))
                .then(v => {
                    out = v;
                })
                .catch(err => {
                    try {
                        tx.abort();
                    } catch {}
                    rej(err);
                });
            tx.oncomplete = () => res(out);
            tx.onerror = () => rej(tx.error || new Error('Transaction error'));
            tx.onabort = () => rej(tx.error || new Error('Transaction aborted'));
        });
    },
    _reqP(req) {
        if (req && req._mem) return Promise.resolve(req.result);
        return new Promise((res, rej) => {
            req.onsuccess = () => res(req.result);
            req.onerror = () => rej(req.error);
        });
    },
    async getSettings() {
        const rows = await this._all('app_settings');
        const out = {};
        rows.forEach(r => {
            out[r.key] = r.value;
        });
        return out;
    },
    async putSettings(updates) {
        const ts = Date.now();
        await this._tx(['app_settings'], 'readwrite', tx => {
            const st = tx.objectStore('app_settings');
            Object.entries(updates).forEach(([key, value]) =>
                st.put({ key, value, updatedAt: ts })
            );
        });
        return this.getSettings();
    },
    async listPlaylists() {
        const [pls, vids, bms, sess] = await Promise.all([
            this._all('playlists'),
            this._all('videos'),
            this._all('bookmarks'),
            this._all('watch_sessions')
        ]);
        const vByP = new Map(),
            bByP = new Map(),
            sByP = new Map();
        vids.forEach(v => {
            if (v.order < 0) return; // detached (file missing at last scan) — kept only for its history
            if (!vByP.has(v.playlistId)) vByP.set(v.playlistId, []);
            vByP.get(v.playlistId).push(v);
        });
        bms.forEach(b => bByP.set(b.playlistId, (bByP.get(b.playlistId) || 0) + 1));
        sess.forEach(s => {
            const cur = sByP.get(s.playlistId) || { c: 0, real: 0 };
            cur.c++;
            cur.real += s.realSeconds || 0;
            sByP.set(s.playlistId, cur);
        });
        return pls
            .map(p => {
                const pv = vByP.get(p.id) || [];
                const ps = sByP.get(p.id) || { c: 0, real: 0 };
                return {
                    ...p,
                    videoCount: pv.length || p.videoCount || 0,
                    watchedCount: pv.filter(v => v.watched).length,
                    watchedSec: pv.reduce((a, v) => a + (v.watched ? v.duration : 0), 0),
                    totalDuration: pv.length
                        ? pv.reduce((a, v) => a + v.duration, 0)
                        : p.totalDuration || 0,
                    notesCount: pv.filter(v => (v.notes || '').trim()).length,
                    starredCount: pv.filter(v => v.starred).length,
                    customSpeedCount: pv.filter(v => v.customSpeed > 0).length,
                    bookmarkCount: bByP.get(p.id) || 0,
                    sessionCount: ps.c,
                    realWatchSec: ps.real
                };
            })
            .sort((a, b) => (b.lastOpenedAt || 0) - (a.lastOpenedAt || 0));
    },
    /** `includeDetached` also returns rows whose file was missing at the last scan (order < 0). */
    async getPlaylist(id, includeDetached = false) {
        const db = await this._open();
        const p = db
            ? await this._reqP(
                  db.transaction('playlists', 'readonly').objectStore('playlists').get(id)
              )
            : this._mem.playlists.get(id);
        if (!p) return null;
        const [allVideos, bookmarks, sessions] = await Promise.all([
            this._all('videos', 'by_playlist', id),
            this._all('bookmarks', 'by_playlist', id),
            this._all('watch_sessions', 'by_playlist', id)
        ]);
        const videos = includeDetached ? allVideos : allVideos.filter(v => !(v.order < 0));
        videos.sort((a, b) => (a.order || 0) - (b.order || 0));
        bookmarks.sort(
            (a, b) => collator.compare(a.videoPath, b.videoPath) || a.timeSec - b.timeSec
        );
        sessions.sort((a, b) => (b.endedAt || 0) - (a.endedAt || 0));
        return { playlist: p, videos, bookmarks, sessions: sessions.slice(0, 200) };
    },
    async upsertPlaylist(payload) {
        const pid = String(payload.id || payload.root || '').trim();
        const ts = Date.now();
        const existing = await this.getPlaylist(pid, true);
        const prevMap = new Map((existing?.videos || []).map(v => [v.path, v]));
        const prevP = existing?.playlist;
        const videos = (payload.videos || []).map((v, i) => {
            const prev = prevMap.get(v.path);
            const pos = 'pos' in v ? +v.pos : prev?.pos || 0;
            return {
                playlistId: pid,
                path: v.path,
                order: v.order || i + 1,
                section: v.section || '',
                name: v.name || '',
                title: v.title || '',
                ext: v.ext || '',
                duration: +v.duration || 0,
                width: +v.width || 0,
                height: +v.height || 0,
                size: +v.size || 0,
                uploader: v.uploader || '',
                date: v.date || '',
                plIndex: +v.plIndex || 0,
                hasInfo: !!v.hasInfo,
                dupOf: v.dupOf ?? null,
                source: v.source || 'video',
                watched: 'watched' in v ? !!v.watched : !!prev?.watched,
                watchedAt: 'watchedAt' in v ? v.watchedAt : prev?.watchedAt || null,
                pos,
                maxPos: Math.max(+v.maxPos || 0, prev?.maxPos || 0, pos),
                playCount: 'playCount' in v ? +v.playCount : prev?.playCount || 0,
                watchSeconds: 'watchSeconds' in v ? +v.watchSeconds : prev?.watchSeconds || 0,
                customSpeed: 'customSpeed' in v ? v.customSpeed : (prev?.customSpeed ?? null),
                starred: 'starred' in v ? !!v.starred : !!prev?.starred,
                notes: 'notes' in v ? String(v.notes || '') : prev?.notes || '',
                lastPlayedAt: 'lastPlayedAt' in v ? v.lastPlayedAt : prev?.lastPlayedAt || null,
                updatedAt: ts
            };
        });
        const pl = {
            id: pid,
            root: payload.root || pid,
            videoCount: videos.length,
            totalDuration: videos.reduce((s, v) => s + v.duration, 0),
            totalSize: videos.reduce((s, v) => s + v.size, 0),
            sections: payload.sections || [],
            speed: prevP ? prevP.speed : (payload.speed ?? null),
            planMins: prevP ? prevP.planMins : (payload.planMins ?? null),
            planDays: prevP ? prevP.planDays : (payload.planDays ?? null),
            planStart: prevP ? prevP.planStart : (payload.planStart ?? null),
            planTarget: prevP ? prevP.planTarget : (payload.planTarget ?? null),
            notes: prevP ? prevP.notes || '' : payload.notes || '',
            createdAt: prevP?.createdAt || ts,
            updatedAt: ts,
            lastOpenedAt: ts
        };
        await this._tx(['playlists', 'videos'], 'readwrite', async tx => {
            tx.objectStore('playlists').put(pl);
            const vs = tx.objectStore('videos');
            const oldKeys = await this._reqP(vs.index('by_playlist').getAllKeys(pid));
            const keep = new Set(videos.map(v => v.path));
            // Missing files: drop rows with no user data; detach (order = -1) rows that hold progress,
            // notes, stars or pinned speeds so a rename/move/unreadable file never destroys history.
            oldKeys.forEach(k => {
                if (keep.has(k[1])) return;
                const prev = prevMap.get(k[1]);
                if (prev && hasUserData(prev)) vs.put({ ...prev, order: -1, updatedAt: ts });
                else vs.delete(k);
            });
            videos.forEach(v => vs.put(v));
        });
        return this.getPlaylist(pid);
    },
    async patchPlaylist(id, patch) {
        const cur = await this.getPlaylist(id);
        if (!cur) return null;
        const next = { ...cur.playlist, ...patch, updatedAt: Date.now() };
        await this._tx(['playlists'], 'readwrite', tx => tx.objectStore('playlists').put(next));
        return this.getPlaylist(id);
    },
    async deletePlaylist(id, includeSessions = false) {
        const stores = includeSessions
            ? ['playlists', 'videos', 'bookmarks', 'watch_sessions']
            : ['playlists', 'videos', 'bookmarks'];
        await this._tx(stores, 'readwrite', async tx => {
            tx.objectStore('playlists').delete(id);
            for (const sn of stores.slice(1)) {
                const st = tx.objectStore(sn);
                const keys = await this._reqP(st.index('by_playlist').getAllKeys(id));
                keys.forEach(k => st.delete(k));
            }
        });
        return { ok: true };
    },
    async resetPlaylist(id) {
        const ts = Date.now();
        await this._tx(['playlists', 'videos'], 'readwrite', async tx => {
            const vs = tx.objectStore('videos');
            const rows = await this._reqP(vs.index('by_playlist').getAll(id));
            rows.forEach(v =>
                vs.put({ ...v, watched: false, watchedAt: null, pos: 0, maxPos: 0, updatedAt: ts })
            );
            const ps = tx.objectStore('playlists');
            const p = await this._reqP(ps.get(id));
            if (p) ps.put({ ...p, updatedAt: ts });
        });
        return { ok: true };
    },
    async patchVideos(playlistId, updates) {
        if (!updates?.length) return { ok: true, changed: 0 };
        const ts = Date.now();
        let changed = 0;
        const touchPlaylist = updates.some(
            u =>
                'watched' in u ||
                'customSpeed' in u ||
                'starred' in u ||
                'notes' in u ||
                'watchSecondsDelta' in u
        );
        const stores = touchPlaylist ? ['playlists', 'videos'] : ['videos'];
        await this._tx(stores, 'readwrite', async tx => {
            const vs = tx.objectStore('videos');
            for (const u of updates) {
                const cur = await this._reqP(vs.get([playlistId, u.path]));
                if (!cur) continue;
                const next = { ...cur, updatedAt: ts };
                if ('watched' in u) {
                    next.watched = !!u.watched;
                    next.watchedAt =
                        u.watchedAt !== undefined ? u.watchedAt : next.watched ? ts : null;
                }
                if ('pos' in u) {
                    next.pos = +u.pos || 0;
                    next.maxPos = Math.max(next.maxPos || 0, next.pos);
                }
                if ('maxPos' in u) next.maxPos = Math.max(next.maxPos || 0, +u.maxPos || 0);
                if ('customSpeed' in u) next.customSpeed = u.customSpeed;
                if ('starred' in u) next.starred = !!u.starred;
                if ('notes' in u) next.notes = String(u.notes || '');
                if ('playCountDelta' in u)
                    next.playCount = (next.playCount || 0) + (+u.playCountDelta || 0);
                if ('watchSecondsDelta' in u)
                    next.watchSeconds = (next.watchSeconds || 0) + (+u.watchSecondsDelta || 0);
                if ('lastPlayedAt' in u) next.lastPlayedAt = u.lastPlayedAt;
                vs.put(next);
                changed++;
            }
            if (changed && touchPlaylist) {
                const ps = tx.objectStore('playlists');
                const p = await this._reqP(ps.get(playlistId));
                if (p) ps.put({ ...p, updatedAt: ts });
            }
        });
        return { ok: true, changed };
    },
    async addBookmark(bm) {
        const item = {
            playlistId: bm.playlistId,
            videoPath: bm.videoPath,
            timeSec: +bm.timeSec || 0,
            label: String(bm.label || '').trim(),
            createdAt: Date.now()
        };
        const id = await this._tx(['bookmarks'], 'readwrite', tx =>
            this._reqP(tx.objectStore('bookmarks').add(item))
        );
        return { ...item, id };
    },
    async deleteBookmark(id) {
        await this._tx(['bookmarks'], 'readwrite', tx => tx.objectStore('bookmarks').delete(+id));
        return { ok: true };
    },
    async addSession(s) {
        const endedAt = s.endedAt || Date.now();
        const item = {
            playlistId: s.playlistId,
            videoPath: s.videoPath,
            videoTitle: s.videoTitle || '',
            startedAt: s.startedAt || endedAt - Math.round((s.realSeconds || 0) * 1000),
            endedAt,
            realSeconds: Math.max(0, +s.realSeconds || 0),
            contentSeconds: Math.max(0, +s.contentSeconds || 0),
            avgSpeed: +s.avgSpeed || 1,
            completed: !!s.completed,
            dateIso: s.dateIso || iso(new Date(endedAt))
        };
        const id = await this._tx(['watch_sessions', 'videos'], 'readwrite', async tx => {
            const sid = await this._reqP(tx.objectStore('watch_sessions').add(item));
            const vs = tx.objectStore('videos');
            const cur = await this._reqP(vs.get([item.playlistId, item.videoPath]));
            if (cur) {
                vs.put({
                    ...cur,
                    watchSeconds: (cur.watchSeconds || 0) + item.contentSeconds,
                    lastPlayedAt: Math.max(cur.lastPlayedAt || 0, endedAt),
                    updatedAt: Date.now()
                });
            }
            return sid;
        });
        return { ...item, id };
    },
    async listSessions(playlistId = null, limit = 250) {
        const rows = playlistId
            ? await this._all('watch_sessions', 'by_playlist', playlistId)
            : await this._all('watch_sessions');
        return rows.sort((a, b) => (b.endedAt || 0) - (a.endedAt || 0)).slice(0, limit);
    },
    async deleteSession(id) {
        await this._tx(['watch_sessions', 'videos'], 'readwrite', async tx => {
            const ss = tx.objectStore('watch_sessions');
            const row = await this._reqP(ss.get(+id));
            ss.delete(+id);
            if (row) {
                const vs = tx.objectStore('videos');
                const cur = await this._reqP(vs.get([row.playlistId, row.videoPath]));
                if (cur)
                    vs.put({
                        ...cur,
                        watchSeconds: Math.max(
                            0,
                            (cur.watchSeconds || 0) - (row.contentSeconds || 0)
                        ),
                        updatedAt: Date.now()
                    });
            }
        });
        return { ok: true };
    },
    async getDbStats() {
        const [settings, pls, vids, bms, sess] = await Promise.all([
            this._all('app_settings'),
            this._all('playlists'),
            this._all('videos'),
            this._all('bookmarks'),
            this._all('watch_sessions')
        ]);
        const dailyMap = new Map();
        let totalRealSeconds = 0,
            totalContentSeconds = 0;
        sess.forEach(s => {
            totalRealSeconds += s.realSeconds || 0;
            totalContentSeconds += s.contentSeconds || 0;
            const d = dailyMap.get(s.dateIso) || {
                dateIso: s.dateIso,
                realSeconds: 0,
                contentSeconds: 0,
                sessions: 0,
                completed: 0
            };
            d.realSeconds += s.realSeconds || 0;
            d.contentSeconds += s.contentSeconds || 0;
            d.sessions++;
            if (s.completed) d.completed++;
            dailyMap.set(s.dateIso, d);
        });
        const dailyActivity = [...dailyMap.values()]
            .sort((a, b) => b.dateIso.localeCompare(a.dateIso))
            .slice(0, 120);
        let dbSizeBytes = 0;
        try {
            if (navigator.storage?.estimate)
                dbSizeBytes = (await navigator.storage.estimate()).usage || 0;
        } catch {}
        return {
            engine: 'indexeddb',
            dbPath: 'Browser IndexedDB (PlaylistAnalyzerDB)',
            dbSizeBytes,
            counts: {
                settings: settings.length,
                playlists: pls.length,
                videos: vids.length,
                watchedVideos: vids.filter(v => v.watched).length,
                bookmarks: bms.length,
                sessions: sess.length
            },
            totalRealSeconds,
            totalContentSeconds,
            dailyActivity
        };
    },
    async bootstrap() {
        const [settings, playlists, sessions, stats] = await Promise.all([
            this.getSettings(),
            this.listPlaylists(),
            this.listSessions(null, 250),
            this.getDbStats()
        ]);
        return { settings, playlists, sessions, stats };
    },
    async exportAll() {
        const [settings, playlists, videos, bookmarks, watchSessions] = await Promise.all([
            this.getSettings(),
            this._all('playlists'),
            this._all('videos'),
            this._all('bookmarks'),
            this._all('watch_sessions')
        ]);
        return {
            app: 'playlist-analyzer',
            kind: 'full-db',
            schemaVersion: 1,
            exportedAt: new Date().toISOString(),
            settings,
            playlists,
            videos,
            bookmarks,
            watchSessions
        };
    },
    async importAll(data, merge = true) {
        if (!data || typeof data !== 'object') throw new Error('Backup file is not a JSON object');
        // Backup files are user-supplied: coerce every field to the type the app expects, like the
        // SQLite importer does, so one malformed value can't break startup or charts later.
        const num = (x, d = 0) => (Number.isFinite(+x) ? +x : d);
        const str = x => (x == null ? '' : String(x));
        const isoDay = x => (typeof x === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(x) ? x : null);
        const arr = x => (Array.isArray(x) ? x : []);
        if (!merge) await this.clearAll();
        const ts = Date.now();
        const imported = { playlists: 0, videos: 0, bookmarks: 0, sessions: 0 };
        if (data.settings && typeof data.settings === 'object')
            await this.putSettings(data.settings);
        await this._tx(
            ['playlists', 'videos', 'bookmarks', 'watch_sessions'],
            'readwrite',
            async tx => {
                const ps = tx.objectStore('playlists'),
                    vs = tx.objectStore('videos'),
                    bs = tx.objectStore('bookmarks'),
                    ss = tx.objectStore('watch_sessions');
                for (const p of arr(data.playlists)) {
                    if (!p || typeof p !== 'object') continue;
                    const pid = String(p.id || p.root || '').trim();
                    if (!pid) continue;
                    const ex = await this._reqP(ps.get(pid));
                    const sec = arr(p.sections).length ? p.sections : ex?.sections || [];
                    const days =
                        Array.isArray(p.planDays) && p.planDays.length === 7
                            ? p.planDays.map(x => (x ? 1 : 0))
                            : null;
                    const nNotes =
                        p.notes && String(p.notes).trim() ? String(p.notes) : ex?.notes || '';
                    ps.put({
                        id: pid,
                        root: String(p.root || ex?.root || pid),
                        videoCount: Math.max(ex?.videoCount || 0, +p.videoCount || 0),
                        totalDuration: Math.max(ex?.totalDuration || 0, +p.totalDuration || 0),
                        totalSize: Math.max(ex?.totalSize || 0, +p.totalSize || 0),
                        sections: sec,
                        speed: num(p.speed) > 0 ? +p.speed : (ex?.speed ?? null),
                        planMins: num(p.planMins) > 0 ? +p.planMins : (ex?.planMins ?? null),
                        planDays: days ?? ex?.planDays ?? null,
                        planStart: isoDay(p.planStart) ?? ex?.planStart ?? null,
                        planTarget: isoDay(p.planTarget) ?? ex?.planTarget ?? null,
                        notes: nNotes,
                        createdAt: ex?.createdAt || p.createdAt || ts,
                        updatedAt: ts,
                        lastOpenedAt: Math.max(ex?.lastOpenedAt || 0, num(p.lastOpenedAt, ts))
                    });
                    imported.playlists++;
                }
                for (const v of arr(data.videos)) {
                    if (!v || typeof v !== 'object' || !v.playlistId || !v.path) continue;
                    const playlistId = str(v.playlistId).trim(),
                        path = str(v.path);
                    const ex = await this._reqP(vs.get([playlistId, path]));
                    const vNotes =
                        v.notes && String(v.notes).trim() ? String(v.notes) : ex?.notes || '';
                    vs.put({
                        ...(ex || {}),
                        playlistId,
                        path,
                        order: ex ? ex.order : num(v.order),
                        section: str(v.section ?? ex?.section),
                        name: str(v.name ?? ex?.name),
                        title: str(v.title ?? ex?.title),
                        ext: str(v.ext ?? ex?.ext),
                        duration: num(v.duration, ex?.duration || 0),
                        width: num(v.width, ex?.width || 0),
                        height: num(v.height, ex?.height || 0),
                        size: num(v.size, ex?.size || 0),
                        uploader: str(v.uploader ?? ex?.uploader),
                        date: str(v.date ?? ex?.date),
                        plIndex: num(v.plIndex, ex?.plIndex || 0),
                        hasInfo: !!(v.hasInfo ?? ex?.hasInfo),
                        dupOf: ex?.dupOf ?? null,
                        source: str(v.source || ex?.source || 'video'),
                        watched: !!(ex?.watched || v.watched),
                        watchedAt: ex?.watchedAt || num(v.watchedAt) || null,
                        pos: (num(v.pos) > 0 ? +v.pos : ex?.pos) || 0,
                        maxPos: Math.max(ex?.maxPos || 0, num(v.maxPos)),
                        playCount: Math.max(ex?.playCount || 0, num(v.playCount)),
                        watchSeconds: Math.max(ex?.watchSeconds || 0, num(v.watchSeconds)),
                        customSpeed: num(v.customSpeed) > 0 ? +v.customSpeed : (ex?.customSpeed ?? null),
                        starred: !!(ex?.starred || v.starred),
                        notes: vNotes,
                        lastPlayedAt: Math.max(ex?.lastPlayedAt || 0, num(v.lastPlayedAt)) || null,
                        updatedAt: ts
                    });
                    imported.videos++;
                }
                const exBms = await this._reqP(bs.getAll());
                for (const b of arr(data.bookmarks)) {
                    if (!b || typeof b !== 'object' || !b.playlistId || !b.videoPath) continue;
                    if (
                        !exBms.some(
                            x =>
                                x.playlistId === b.playlistId &&
                                x.videoPath === b.videoPath &&
                                Math.abs(x.timeSec - num(b.timeSec)) < 0.5 &&
                                x.label === str(b.label)
                        )
                    ) {
                        const bm = {
                            playlistId: str(b.playlistId),
                            videoPath: str(b.videoPath),
                            timeSec: Math.max(0, num(b.timeSec)),
                            label: str(b.label),
                            createdAt: num(b.createdAt, ts)
                        };
                        bs.add(bm);
                        exBms.push(bm); // de-duplicate within the same file too
                        imported.bookmarks++;
                    }
                }
                const exSess = await this._reqP(ss.getAll());
                for (const s of arr(data.watchSessions)) {
                    if (!s || typeof s !== 'object' || !s.playlistId || !s.videoPath) continue;
                    if (
                        !exSess.some(
                            x =>
                                x.playlistId === s.playlistId &&
                                x.videoPath === s.videoPath &&
                                x.startedAt === s.startedAt &&
                                x.endedAt === s.endedAt
                        )
                    ) {
                        const endedAt = num(s.endedAt) || Date.now();
                        const sess = {
                            playlistId: str(s.playlistId),
                            videoPath: str(s.videoPath),
                            videoTitle: str(s.videoTitle),
                            startedAt: num(s.startedAt, endedAt),
                            endedAt,
                            realSeconds: Math.max(0, num(s.realSeconds)),
                            contentSeconds: Math.max(0, num(s.contentSeconds)),
                            avgSpeed: num(s.avgSpeed, 1) > 0 ? +s.avgSpeed : 1,
                            completed: !!s.completed,
                            dateIso: isoDay(s.dateIso) || iso(new Date(endedAt))
                        };
                        ss.add(sess);
                        exSess.push(sess);
                        imported.sessions++;
                    }
                }
            }
        );
        return { ok: true, imported };
    },
    async vacuum() {
        return { ok: true, dbSizeBytes: (await this.getDbStats()).dbSizeBytes };
    },
    async clearAll() {
        await this._tx(
            ['app_settings', 'playlists', 'videos', 'bookmarks', 'watch_sessions'],
            'readwrite',
            tx => {
                ['app_settings', 'playlists', 'videos', 'bookmarks', 'watch_sessions'].forEach(n =>
                    tx.objectStore(n).clear()
                );
            }
        );
        return { ok: true };
    }
};

/** Unified database facade used by all UI modules; picks SQLite if server.py answers, else IndexedDB. */
const DB = {
    driver: IdbDriver,
    info: { engine: 'indexeddb', dbPath: 'Browser IndexedDB', dbSizeBytes: 0 },
    /** Detects whether local SQLite server is alive, loads initial data, and migrates any old localStorage data. */
    async init() {
        let useSqlite = false;
        const isLoopback = ['127.0.0.1', 'localhost', '[::1]', '::1'].includes(location.hostname);
        if ((location.protocol === 'http:' || location.protocol === 'https:') && isLoopback) {
            try {
                // Give a newly started local server up to 2.5s to respond before falling back to IndexedDB
                const ac = new AbortController();
                const tm = setTimeout(() => ac.abort(), 2500);
                const res = await fetch('/api/health', { signal: ac.signal });
                clearTimeout(tm);
                if (res.ok) {
                    const h = await res.json();
                    if (h && h.app === 'playlist-analyzer' && h.engine === 'sqlite') {
                        this.driver = SqliteDriver;
                        this.info = h;
                        useSqlite = true;
                    }
                }
            } catch {}
        }
        if (!useSqlite) {
            this.driver = IdbDriver;
            try {
                await IdbDriver._open();
            } catch {}
        }
        const boot = await this.driver.bootstrap();
        await this._migrateLegacy(boot.settings || {});
        const fresh = await this.driver.bootstrap();
        this.info = { ...this.info, ...(fresh.stats || {}) };
        this.updateBadge();
        return fresh;
    },
    /** Updates the green/blue database pill in the top header bar. */
    updateBadge() {
        const pill = $('#db-pill'),
            lbl = $('#db-pill-lbl');
        if (!pill || !lbl) return;
        const isSql = this.driver.mode === 'sqlite';
        pill.classList.toggle('sqlite', isSql);
        const cnt = this.info?.counts?.playlists ?? 0;
        lbl.textContent = isSql
            ? `SQLite DB${cnt ? ' · ' + cnt : ''}`
            : `Browser DB${cnt ? ' · ' + cnt : ''}`;
        const pathTip = this.info.dbPath || 'playlist_tracker.db';
        pill.dataset.tip = isSql
            ? `SQLite database on disk (${pathTip})\n` +
              `${fmtSize(this.info.dbSizeBytes || 0)} · Click to manage`
            : 'IndexedDB browser storage (open via Launch Analyzer.bat for on-disk SQLite)\n' +
              'Click to manage & backup';
    },
    _lastErrWarn: 0,
    /** Warns the user (at most once every 6s) if the Python server was closed mid-session. */
    notifyWriteError(err) {
        if (err) console.error('Database write failed:', err);
        const now = Date.now();
        if (now - this._lastErrWarn <= 6000) return;
        this._lastErrWarn = now;
        toast(
            this.driver.mode === 'sqlite'
                ? 'Database save failed — check that the Launch Analyzer.bat server is still running'
                : `Couldn't save to browser storage${err?.name === 'QuotaExceededError' ? ' (disk quota full)' : ''} — your latest change may be lost`,
            'warn',
            5000
        );
    },
    /** One-time automatic upgrade from older localStorage-only versions into SQLite/IndexedDB. */
    async _migrateLegacy(settings) {
        if (settings.migratedLegacy || store.get('pa:migrated_v1', false)) return;
        const oldPrefs = store.get('pa:prefs', null);
        const oldRecent = store.get('pa:recent', []);
        const safeRecent = Array.isArray(oldRecent) ? oldRecent : [];
        const keys = [];
        try {
            for (let i = 0; i < localStorage.length; i++) {
                const k = localStorage.key(i);
                if (k && (k.startsWith('pa:watched:') || k.startsWith('pa:pos:'))) keys.push(k);
            }
        } catch {}
        if (!oldPrefs && !safeRecent.length && !keys.length) {
            await this.driver.putSettings({ migratedLegacy: true });
            store.set('pa:migrated_v1', true);
            return;
        }
        const payload = {
            settings: {
                ...(oldPrefs && typeof oldPrefs === 'object' ? oldPrefs : {}),
                migratedLegacy: true
            },
            playlists: [],
            videos: []
        };
        const roots = new Set(safeRecent.map(r => r?.root).filter(Boolean));
        keys.forEach(k => roots.add(k.replace(/^pa:(watched|pos):/, '')));
        for (const root of roots) {
            if (!root) continue;
            const rec = safeRecent.find(r => r?.root === root);
            const rawW = store.get('pa:watched:' + root, []);
            const rawP = store.get('pa:pos:' + root, {});
            const watched = Array.isArray(rawW) ? rawW : [];
            const pos = rawP && typeof rawP === 'object' ? rawP : {};
            const paths = new Set([...watched, ...Object.keys(pos)]);
            if (!paths.size) continue;
            payload.playlists.push({
                id: root,
                root,
                videoCount: rec?.count || paths.size,
                totalDuration: rec?.total || 0,
                lastOpenedAt: rec?.at || Date.now()
            });
            let ord = 1;
            paths.forEach(p => {
                payload.videos.push({
                    playlistId: root,
                    path: p,
                    order: ord++,
                    name: p.split('/').pop(),
                    title: p
                        .split('/')
                        .pop()
                        .replace(/\.[^.]+$/, ''),
                    watched: watched.includes(p),
                    pos: +pos[p] || 0,
                    maxPos: +pos[p] || 0
                });
            });
        }
        try {
            await this.driver.importAll(payload, true);
            store.set('pa:migrated_v1', true);
        } catch {}
    }
};
