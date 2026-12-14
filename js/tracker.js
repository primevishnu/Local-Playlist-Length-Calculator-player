/* ==========================================================================
   Tracker & DB Tab, Video Details Modal, Quick DB Modal, Exports & Imports
   Handles the 30-day study bar chart, manual watch session logging, notes
   overview, per-video details popup, and backing up / importing your database.
   ========================================================================== */

/** Builds an SVG bar chart showing real minutes studied on each of the past 30 days. */
function activitySVG(dailyActivity) {
    const map = new Map((dailyActivity || []).map(d => [d.dateIso, d]));
    const days = [];
    for (let i = 29; i >= 0; i--) {
        const dt = addDays(today(), -i);
        const key = iso(dt);
        const rec = map.get(key) || {
            dateIso: key,
            realSeconds: 0,
            contentSeconds: 0,
            sessions: 0
        };
        days.push({ ...rec, label: fmtDate(dt, { weekday: undefined }) });
    }
    const maxMin = Math.max(10, ...days.map(d => Math.ceil(d.realSeconds / 60)));
    const W = 640,
        H = 200,
        ml = 34,
        mr = 8,
        mt = 14,
        mb = 28,
        iw = W - ml - mr,
        ih = H - mt - mb;
    const bw = iw / days.length;
    const y = m => mt + ih - (m / maxMin) * ih;
    let s = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="30 day study activity">`;
    [0, 0.5, 1].forEach(f => {
        const v = Math.round(maxMin * f);
        s +=
            `<line class="gridline" x1="${ml}" x2="${W - mr}" y1="${y(v)}" y2="${y(v)}"/>` +
            `<text class="axis-t" x="${ml - 6}" y="${y(v) + 4}" text-anchor="end">${v}m</text>`;
    });
    s += `<line class="baseline" x1="${ml}" x2="${W - mr}" y1="${mt + ih}" y2="${mt + ih}"/>`;
    days.forEach((d, i) => {
        const mins = d.realSeconds / 60;
        const bx = ml + i * bw + 1.5,
            w = Math.max(2, bw - 3),
            top = y(mins),
            h = mt + ih - top;
        const r = Math.min(3, w / 2, h);
        const sessLabel = `${d.sessions} session${d.sessions !== 1 ? 's' : ''}`;
        const tipAttr =
            `${d.label}\n${human(d.realSeconds)} real · ${human(d.contentSeconds)} content\n` +
            sessLabel;
        s += `<g class="col" data-tip="${esc(tipAttr)}">`;
        if (mins > 0) {
            const pathD =
                `M${bx},${mt + ih}V${top + r}Q${bx},${top} ${bx + r},${top}` +
                `H${bx + w - r}Q${bx + w},${top} ${bx + w},${top + r}V${mt + ih}Z`;
            s += `<path class="bar" style="animation-delay:${i * 15}ms" d="${pathD}"/>`;
        }
        s += `<rect class="hit" x="${ml + i * bw}" y="${mt}" width="${bw}" height="${ih}"/>`;
        if (i === 0 || i === 14 || i === 29) {
            s +=
                `<text class="axis-t" x="${bx + w / 2}" y="${mt + ih + 16}" ` +
                `text-anchor="middle">${esc(d.label)}</text>`;
        }
        s += `</g>`;
    });
    s += `</svg>`;
    return s;
}

function filteredDbPlaylists() {
    const pls = S.allPlaylists || [];
    const q = S.dbSearch.trim().toLowerCase();
    return q
        ? pls.filter(
              p =>
                  (p.root || '').toLowerCase().includes(q) ||
                  (p.notes || '').toLowerCase().includes(q)
          )
        : pls;
}

function dbPlaylistRowsHTML(filteredPls) {
    if (!filteredPls.length) {
        return '<div class="muted" style="padding:8px">No matching playlists.</div>';
    }
    return filteredPls
        .map(p => {
            const activeBadge = p.id === S.root ? ' <span class="badge info">active</span>' : '';
            const sessMeta = p.sessionCount
                ? `<span>${Number(p.sessionCount)} sessions · ${human(p.realWatchSec || 0)}</span>`
                : '';
            return `<div class="sess-item">
                <div style="min-width:0">
                    <div class="st-title">${esc(p.root)}${activeBadge}</div>
                    <div class="st-meta">
                        <span>${Number(p.watchedCount) || 0}/${Number(p.videoCount) || 0} watched</span>
                        <span>${human(p.totalDuration || 0)}</span>
                        ${p.speed ? `<span>${fmtSpeed(p.speed)}</span>` : ''}
                        ${sessMeta}
                        <span>${ago(p.lastOpenedAt || p.updatedAt)}</span>
                    </div>
                </div>
                <div style="display:flex;gap:6px">
                    <button class="btn small" data-db="open-pl" data-id="${esc(p.id)}">Open</button>
                    <button class="icon-btn sm" data-db="del-pl" data-id="${esc(p.id)}"
                        data-tip="Delete playlist from DB">
                        <svg class="i" style="width:14px;height:14px"><use href="#i-trash"/></svg>
                    </button>
                </div>
            </div>`;
        })
        .join('');
}

/** Renders the reusable Lite Database card (stats, backup/import buttons, and saved playlists list). */
function dbManagerHTML(compact = false) {
    const st = S.dbStats || {
        engine: DB.driver.mode,
        dbPath: DB.info.dbPath,
        dbSizeBytes: 0,
        counts: {},
        totalRealSeconds: 0,
        totalContentSeconds: 0
    };
    const c = st.counts || {};
    const isSql = DB.driver.mode === 'sqlite';
    const pls = S.allPlaylists || [];
    const filteredPls = filteredDbPlaylists();
    const descHtml = isSql
        ? `Stored on disk at <code>${esc(st.dbPath || 'playlist_tracker.db')}</code> (${fmtSize(st.dbSizeBytes || 0)})`
        : 'Running in browser IndexedDB mode. Start with <code>Launch Analyzer.bat</code> ' +
          'for an on-disk SQLite <code>.db</code> file.';
    const sqlDlBtn = isSql
        ? `<button class="btn small" data-db="download-sqlite">
               <svg class="i"><use href="#i-save"/></svg>Download SQLite (.db)
           </button>`
        : '';
    const vacuumBtn = isSql
        ? `<button class="btn small ghost" data-db="vacuum">
               <svg class="i"><use href="#i-refresh"/></svg>Optimize (VACUUM)
           </button>`
        : '';
    return `<div class="db-card${compact ? '' : ' panel'}">
        <h3>
            <svg class="i"><use href="#i-db"/></svg>
            Lite Database (${isSql ? 'SQLite 3' : 'Browser IndexedDB'})
        </h3>
        <p class="desc">${descHtml}</p>
        <div class="db-meta-grid">
            <div class="mini-stat"><span>Playlists</span><b>${c.playlists ?? pls.length}</b></div>
            <div class="mini-stat"><span>Videos tracked</span><b>${c.videos ?? 0}</b></div>
            <div class="mini-stat"><span>Completed</span><b>${c.watchedVideos ?? 0}</b></div>
            <div class="mini-stat"><span>Bookmarks</span><b>${c.bookmarks ?? 0}</b></div>
            <div class="mini-stat"><span>Sessions</span><b>${c.sessions ?? 0}</b></div>
        </div>
        <div class="db-actions" style="margin-bottom:14px">
            <button class="btn small primary" data-db="export-json">
                <svg class="i"><use href="#i-download"/></svg>Export Full DB (.json)
            </button>
            ${sqlDlBtn}
            <button class="btn small" data-db="import-json">
                <svg class="i"><use href="#i-upload"/></svg>Import / Merge (.json)
            </button>
            ${vacuumBtn}
            <button class="btn small ghost" data-db="clear" style="color:var(--warn)">
                <svg class="i"><use href="#i-trash"/></svg>Clear DB
            </button>
        </div>
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px;flex-wrap:wrap">
            <b style="font-size:.9rem">
                Tracked Playlists (<span data-db-count>${filteredPls.length}</span>)
            </b>
            <input type="text" class="input" data-db-search placeholder="Filter saved playlists…"
                value="${esc(S.dbSearch)}" style="padding:6px 10px;font-size:.84rem;min-width:190px">
        </div>
        <div class="sess-list" data-db-list style="max-height:240px">
            ${dbPlaylistRowsHTML(filteredPls)}
        </div>
    </div>`;
}

R.tracker = () => {
    if (S.tab !== 'tracker') {
        S.dirty.tracker = true;
        return;
    }
    S.dirty.tracker = false;
    const st = S.dbStats || { totalRealSeconds: 0, totalContentSeconds: 0, dailyActivity: [] };
    const streak = computeStreak(st.dailyActivity);
    const plSess = S.sessions.filter(s => s.playlistId === S.root);
    const plReal = plSess.reduce((a, s) => a + (s.realSeconds || 0), 0);
    const plContent = plSess.reduce((a, s) => a + (s.contentSeconds || 0), 0);
    const starredCnt = S.videos.filter(v => v.starred).length;
    const notedVideos = S.videos.filter(v => {
        const hasBm = bookmarksFor(v.path).length > 0;
        const hasNote = !!(v.notes && v.notes.trim());
        if (S.trackerFilter === 'starred') return v.starred;
        if (S.trackerFilter === 'notes') return hasNote || hasBm;
        if (S.trackerFilter === 'speeds') return v.customSpeed > 0;
        return v.starred || hasNote || hasBm || v.customSpeed > 0;
    });
    const sessList = S.trackerAllSessions ? S.sessions : plSess;
    const avgMult =
        st.totalRealSeconds > 0
            ? (st.totalContentSeconds / st.totalRealSeconds).toFixed(2) + 'x'
            : fmtSpeed(S.speed);

    const notesCount = S.videos.filter(v => (v.notes || '').trim()).length;
    const customSpeedCount = S.videos.filter(v => v.customSpeed > 0).length;
    const tiles = [
        [
            'Playlist watch time',
            human(plReal),
            `${human(plContent)} content · ${plSess.length} sessions`
        ],
        [
            'All-time study',
            human(st.totalRealSeconds || 0),
            `${human(st.totalContentSeconds || 0)} content · avg ${avgMult}`
        ],
        [
            'Study streak',
            `${streak} day${streak === 1 ? '' : 's'}`,
            streak ? 'Keep the chain going!' : 'Start a session today'
        ],
        [
            'Highlights',
            `${starredCnt} ★ · ${S.bookmarks.length} bm`,
            `${notesCount} notes · ${customSpeedCount} custom speeds`
        ],
        [
            'DB Storage',
            DB.driver.mode === 'sqlite' ? 'SQLite' : 'IndexedDB',
            fmtSize(st.dbSizeBytes || 0)
        ]
    ];

    const statCards = tiles
        .map(
            (t, i) => `<div class="panel stat" style="animation-delay:${i * 35}ms">
                <span>${t[0]}</span><b>${esc(t[1])}</b><small>${esc(t[2])}</small>
            </div>`
        )
        .join('');
    let h = `<div class="stats-grid">${statCards}</div>`;

    const notedHtml = notedVideos.length
        ? notedVideos
              .map(v => {
                  const bms = bookmarksFor(v.path);
                  const speedBadge =
                      v.customSpeed > 0
                          ? `<span class="badge speed">${fmtSpeed(v.customSpeed)}</span>`
                          : '';
                  const bmPills = bms.length
                      ? `<div class="bm-row">${bms
                            .map(
                                b => `<button class="bm-pill" data-tr-seek="${v.id}" data-t="${b.timeSec}">
                                    <span class="bm-t">${clock(b.timeSec)}</span>
                                    <span>${esc(b.label || 'Bookmark')}</span>
                                </button>`
                            )
                            .join('')}</div>`
                      : '';
                  return `<div class="note-item">
                      <div class="note-item-head">
                          <span class="note-item-title" data-tr-play="${v.id}">#${v.order} ${esc(v.title)}</span>
                          <div style="display:flex;gap:4px;align-items:center">
                              ${v.starred ? '<span class="badge warn">★</span>' : ''}
                              ${speedBadge}
                              <button class="btn small ghost" data-tr-edit="${v.id}">Edit</button>
                          </div>
                      </div>
                      ${v.notes ? `<div class="note-item-body">${esc(v.notes)}</div>` : ''}
                      ${bmPills}
                  </div>`;
              })
              .join('')
        : '<div class="muted" style="padding:8px">' +
          'Star videos, add notes, pin custom speeds, or create timestamped bookmarks — ' +
          'they will show up here.' +
          '</div>';

    const sessRowsHtml = sessList.length
        ? sessList
              .slice(0, 60)
              .map(s => {
                  const plBadge = S.trackerAllSessions
                      ? `<span class="badge">${esc(s.playlistId)}</span>`
                      : '';
                  const rateMeta =
                      `${human(s.realSeconds)} real → ` +
                      `${human(s.contentSeconds)} at ${fmtSpeed(s.avgSpeed)}`;
                  return `<div class="sess-item">
                      <div style="min-width:0">
                          <div class="st-title">${esc(s.videoTitle || s.videoPath)}</div>
                          <div class="st-meta">
                              ${plBadge}
                              <span>${esc(s.dateIso)}</span>
                              <span>${rateMeta}</span>
                              ${s.completed ? '<span class="badge good">completed</span>' : ''}
                          </div>
                      </div>
                      <button class="icon-btn sm" data-del-sess="${s.id}" data-tip="Delete session">
                          <svg class="i" style="width:14px;height:14px"><use href="#i-trash"/></svg>
                      </button>
                  </div>`;
              })
              .join('')
        : '<div class="muted" style="padding:8px">' +
          'No sessions logged yet. Play a video or log one below.' +
          '</div>';

    const videoOptsHtml = S.videos
        .map(v => `<option value="${v.id}">#${v.order} ${esc(v.title.slice(0, 48))}</option>`)
        .join('');

    h += `<div class="tracker-cols">
        <div class="panel chart-card hist">
            <h3>30-Day Study Activity</h3>
            <p class="desc">Real minutes watched per day across your database.</p>
            ${activitySVG(st.dailyActivity)}
        </div>
        <div class="panel db-card">
            <h3><svg class="i"><use href="#i-note"/></svg>Playlist Notes &amp; Highlights</h3>
            <p class="desc">
                Global notes for “${esc(S.root)}” plus starred videos, notes, bookmarks &amp; speeds.
            </p>
            <textarea class="textarea" id="pl-notes-input"
                placeholder="Course goals, syllabus links, key reminders for this playlist…"
                style="min-height:66px;margin-bottom:10px">${esc(S.playlistNotes)}</textarea>
            <div class="seg" id="tr-filter-seg" style="margin-bottom:10px">
                <button data-tf="all" class="${S.trackerFilter === 'all' ? 'on' : ''}">All</button>
                <button data-tf="starred" class="${S.trackerFilter === 'starred' ? 'on' : ''}">Starred</button>
                <button data-tf="notes" class="${S.trackerFilter === 'notes' ? 'on' : ''}">Notes &amp; BM</button>
                <button data-tf="speeds" class="${S.trackerFilter === 'speeds' ? 'on' : ''}">Pinned speeds</button>
            </div>
            <div class="notes-list" style="max-height:220px">${notedHtml}</div>
        </div>
    </div>`;

    h += `<div class="tracker-cols">
        <div class="panel db-card">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:4px">
                <h3><svg class="i"><use href="#i-clock"/></svg>Watch Sessions Log</h3>
                <label class="switch">
                    <input type="checkbox" id="tr-all-sess"${S.trackerAllSessions ? ' checked' : ''}>
                    All playlists
                </label>
            </div>
            <p class="desc">Automatic playback logs plus manual logging for external players.</p>
            <div class="sess-list">${sessRowsHtml}</div>
            <div class="manual-sess">
                <select class="input" id="ms-video" style="padding:7px 9px;font-size:.84rem">
                    ${videoOptsHtml}
                </select>
                <input type="number" class="input" id="ms-mins" min="1" max="600" value="25"
                    placeholder="Min" title="Minutes watched" style="padding:7px 9px;font-size:.84rem">
                <input type="number" class="input" id="ms-speed" min="0.25" max="16" step="0.05"
                    value="${S.speed.toFixed(2)}" title="Playback speed" style="padding:7px 9px;font-size:.84rem">
                <button class="btn small primary" id="ms-add">+ Log</button>
            </div>
        </div>
        ${dbManagerHTML(false)}
    </div>`;

    $('#tracker-body').innerHTML = h;
};

// Video Details & Quick DB modals
const videoModal = $('#video-modal');
let vmId = null;

function openVideoModal(id) {
    const v = S.videos[id];
    if (!v) return;
    vmId = id;
    renderVideoModal();
    videoModal.classList.add('show');
    videoModal.setAttribute('aria-hidden', 'false');
}

function closeVideoModal() {
    // The notes box saves on a 300ms debounce; flush the last keystrokes before forgetting vmId
    const ta = $('#vm-notes');
    const v = vmId != null ? S.videos[vmId] : null;
    if (v && ta && ta.value !== (v.notes || '')) updateVideoProps(vmId, { notes: ta.value });
    vmId = null;
    videoModal.classList.remove('show');
    videoModal.setAttribute('aria-hidden', 'true');
}

function renderVideoModal() {
    if (vmId == null) return;
    const v = S.videos[vmId];
    const bms = bookmarksFor(v.path);
    const bmsHtml = bms.length
        ? bms
              .map(
                  b => `<span class="bm-pill" data-vm-seek="${b.timeSec}">
                      <span class="bm-t">${clock(b.timeSec)}</span>
                      <span>${esc(b.label || 'Bookmark')}</span>
                      <button class="bm-del" data-vm-del-bm="${b.id}">×</button>
                  </span>`
              )
              .join('')
        : '<span class="muted" style="font-size:.82rem">No bookmarks yet.</span>';
    const metaSummary =
        `${esc(v.path)} · ${clock(v.duration)} · ` +
        `${v.playCount || 0} plays · ${human(v.watchSeconds || 0)} studied`;
    const speedVal = v.customSpeed > 0 ? v.customSpeed.toFixed(2) : '';
    const clearSpeedBtn =
        v.customSpeed > 0
            ? '<button class="btn small ghost" id="vm-clear-speed">Inherit playlist speed</button>'
            : '';

    $('#vm-title').textContent = `#${v.order} ${v.title}`;
    $('#vm-body').innerHTML = `
        <div class="muted" style="font-size:.82rem;margin-bottom:12px">${metaSummary}</div>
        <div class="field">
            <label>Per-video custom playback speed (overrides playlist ${fmtSpeed(S.speed)})</label>
            <div class="field-row">
                <input type="number" class="input" id="vm-speed" min="0.25" max="16" step="0.05"
                    placeholder="Inherit (${S.speed.toFixed(2)})" value="${speedVal}" style="width:150px">
                <button class="btn small primary" id="vm-save-speed">Apply speed</button>
                ${clearSpeedBtn}
            </div>
        </div>
        <div class="field">
            <label>Notes</label>
            <textarea class="textarea" id="vm-notes" placeholder="Write notes for this video…">${esc(v.notes || '')}</textarea>
        </div>
        <div class="field">
            <label>Bookmarks (${bms.length})</label>
            <div class="bm-row" style="margin-top:0">${bmsHtml}</div>
        </div>
        <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:14px">
            <button class="btn small" id="vm-star">${v.starred ? '★ Starred' : '☆ Star'}</button>
            <button class="btn small primary" id="vm-play"><svg class="i"><use href="#i-play"/></svg>Play video</button>
        </div>`;
}

const dbModal = $('#db-modal');

async function openDbModal() {
    await refreshGlobalDBState();
    $('#dbm-body').innerHTML = dbManagerHTML(true);
    dbModal.classList.add('show');
    dbModal.setAttribute('aria-hidden', 'false');
}

function closeDbModal() {
    dbModal.classList.remove('show');
    dbModal.setAttribute('aria-hidden', 'true');
}

// Exports & JSON backup/restore
/** Exports every video's length, speed duration, watch status, and notes as a CSV spreadsheet. */
function exportCSV() {
    const sp = fmtSpeed(S.speed);
    const rows = [
        [
            '#',
            'Folder',
            'Title',
            'File',
            'Duration (sec)',
            'Duration',
            `At ${sp}`,
            'Pinned Speed',
            'Size (MB)',
            'Quality',
            'Watched',
            'Starred',
            'Plays',
            'Notes',
            'Channel',
            'Upload date',
            'Duplicate of #'
        ]
    ];
    S.videos.forEach(v =>
        rows.push([
            v.order,
            v.section,
            v.title,
            v.name,
            Math.round(v.duration),
            clock(v.duration),
            clock(v.duration / videoSpeed(v)),
            v.customSpeed || '',
            (v.size / 1048576).toFixed(1),
            fmtRes(v),
            isW(v) ? 'yes' : 'no',
            v.starred ? 'yes' : 'no',
            v.playCount || 0,
            v.notes || '',
            v.uploader,
            fmtUpload(v.date),
            v.dupOf || ''
        ])
    );
    download(`${safeName(S.root)} - videos.csv`, csv(rows));
    toast('Video list exported');
}

function exportScheduleCSV() {
    const plan = computePlan();
    if (!plan.sched) {
        toast(plan.done ? 'Nothing left to schedule' : plan.error, 'warn');
        return;
    }
    const rows = [['Day', 'Date', '#', 'Title', 'Length at speed', 'Day total']];
    plan.sched.forEach((d, i) =>
        d.items.forEach((v, j) =>
            rows.push([
                i + 1,
                iso(d.date),
                v.order,
                v.title,
                clock(v.duration / videoSpeed(v)),
                j === 0 ? clock(d.secs) : ''
            ])
        )
    );
    download(`${safeName(S.root)} - schedule.csv`, csv(rows));
    toast('Schedule exported');
}

function summaryText() {
    const T = totals(),
        plan = computePlan(),
        sp = fmtSpeed(S.speed);
    const pct = T.total ? Math.round((T.watchedSec / T.total) * 100) : 0;
    const lines = [
        `📁 ${S.root} — ${T.count} videos`,
        `Total: ${human(T.total)} at 1x · ${human(T.total / S.speed)} at ${sp}`,
        `Watched: ${T.watchedCount}/${T.count} (${pct}%) · Remaining: ${human(T.remainingEff)}`
    ];
    if (plan.finish)
        lines.push(
            `Plan: ${S.plan.mins} min/day → finish ${fmtDate(plan.finish, { year: 'numeric' })}`
        );
    if (plan.done) lines.push('Status: complete 🎉');
    return lines.join('\n');
}

function backup() {
    download(
        `${safeName(S.root)} - progress.json`,
        JSON.stringify(
            {
                app: 'playlist-analyzer',
                root: S.root,
                watched: [...S.watched],
                pos: S.pos,
                exported: new Date().toISOString()
            },
            null,
            2
        ),
        'application/json'
    );
    toast('Playlist progress backed up');
}

async function exportFullDB() {
    const dump = await DB.driver.exportAll();
    download(
        `playlist-analyzer-db-${iso(today())}.json`,
        JSON.stringify(dump, null, 2),
        'application/json'
    );
    toast('Full database exported', 'good');
}

/** Restores or merges either a full database backup (.json) or an older single-playlist progress file. */
async function importPayloadFromJson(j) {
    if (j && j.kind === 'full-db') {
        const res = await DB.driver.importAll(j, true);
        const boot = await DB.driver.bootstrap();
        if (boot.settings?.customPresets)
            S.customPresets = boot.settings.customPresets.map(normalizeSpeed).filter(Boolean);
        await refreshGlobalDBState();
        if (S.root) {
            const cur = await DB.driver.getPlaylist(S.root);
            if (cur) {
                const fileMap = new Map(S.videos.filter(v => v.file).map(v => [v.path, v.file]));
                const mergedList = cur.videos.map(v => ({
                    ...v,
                    file: fileMap.get(v.path) || null
                }));
                applyLoadedPlaylist(S.root, mergedList, S.skipped, cur);
            }
        }
        renderSpeedChips();
        if (S.view === 'landing') renderLandingDB();
        else renderAll();
        if (dbModal.classList.contains('show')) $('#dbm-body').innerHTML = dbManagerHTML(true);
        const imp = res.imported || {};
        toast(
            `Imported ${imp.playlists || 0} playlists, ${imp.videos || 0} videos, ${imp.sessions || 0} sessions`,
            'good',
            3500
        );
        return;
    }
    if (j && Array.isArray(j.watched)) {
        if (
            j.root &&
            S.root &&
            j.root !== S.root &&
            !confirm(`This backup is for “${j.root}” (active: “${S.root}”). Import anyway?`)
        )
            return;
        const ts = Date.now();
        const watchedSet = new Set(j.watched);
        const posMap = j.pos && typeof j.pos === 'object' ? j.pos : {};
        const updates = [];
        S.videos.forEach(v => {
            const w = watchedSet.has(v.path);
            const p = +posMap[v.path] || 0;
            if (w) {
                S.watched.add(v.path);
                v.watched = true;
                v.watchedAt = v.watchedAt || ts;
            }
            if (p > 5) {
                S.pos[v.path] = Math.round(p);
                v.pos = Math.round(p);
                v.maxPos = Math.max(v.maxPos || 0, Math.round(p));
            }
            if (w || p > 5)
                updates.push({
                    path: v.path,
                    watched: v.watched,
                    watchedAt: v.watchedAt,
                    pos: v.pos,
                    maxPos: v.maxPos
                });
        });
        const targetRoot = S.root || j.root;
        if (!targetRoot) throw new Error('missing root');
        if (S.videos.length && updates.length) {
            await DB.driver.patchVideos(targetRoot, updates);
        } else if (!S.videos.length) {
            const paths = [...new Set([...watchedSet, ...Object.keys(posMap)])];
            const existingPl = await DB.driver.getPlaylist(targetRoot).catch(() => null);
            if (existingPl) {
                // Restoring only ADDS progress (same as the open-playlist branch): it never un-watches
                // a video or moves a saved position backwards because an older backup lacked it.
                const existingByPath = new Map((existingPl.videos || []).map(v => [v.path, v]));
                const patchList = paths
                    .filter(p => existingByPath.has(p))
                    .map(p => {
                        const cur = existingByPath.get(p);
                        const u = { path: p };
                        if (watchedSet.has(p) && !cur.watched) {
                            u.watched = true;
                            u.watchedAt = ts;
                        }
                        const pos = +posMap[p] || 0;
                        if (pos > (cur.pos || 0)) u.pos = pos;
                        return u;
                    })
                    .filter(u => Object.keys(u).length > 1);
                if (patchList.length) await DB.driver.patchVideos(targetRoot, patchList);
            } else if (paths.length) {
                await DB.driver.importAll(
                    {
                        playlists: [
                            {
                                id: targetRoot,
                                root: targetRoot,
                                videoCount: paths.length,
                                lastOpenedAt: ts
                            }
                        ],
                        videos: paths.map((p, i) => ({
                            playlistId: targetRoot,
                            path: p,
                            order: i + 1,
                            name: p.split('/').pop(),
                            title: p
                                .split('/')
                                .pop()
                                .replace(/\.[^.]+$/, ''),
                            watched: watchedSet.has(p),
                            watchedAt: watchedSet.has(p) ? ts : null,
                            pos: +posMap[p] || 0,
                            maxPos: +posMap[p] || 0
                        }))
                    },
                    true
                );
            }
        }
        S.wver++;
        await refreshGlobalDBState();
        if (dbModal.classList.contains('show')) $('#dbm-body').innerHTML = dbManagerHTML(true);
        if (S.view === 'landing') renderLandingDB();
        else schedule('cards', 'progress', 'table', 'range', 'planner', 'stats', 'tracker', 'tabs');
        toast(
            S.videos.length
                ? `Progress restored — ${S.videos.filter(isW).length} videos marked watched`
                : `Progress restored for “${targetRoot}”`,
            'good'
        );
        return;
    }
    throw new Error('invalid');
}

/** Handles button clicks inside the Lite Database card (both on the Tracker tab and in the header modal). */
async function handleDbActions(e) {
    const btn = e.target.closest('[data-db]');
    if (!btn) return;
    const act = btn.dataset.db;
    if (act === 'export-json') await exportFullDB();
    else if (act === 'download-sqlite') window.location.href = '/api/db/download';
    else if (act === 'import-json') $('#db-import-input').click();
    else if (act === 'vacuum') {
        const r = await DB.driver.vacuum();
        await refreshGlobalDBState();
        R.tracker();
        if (dbModal.classList.contains('show')) $('#dbm-body').innerHTML = dbManagerHTML(true);
        toast(`SQLite database optimized (${fmtSize(r.dbSizeBytes || 0)})`, 'good');
    } else if (act === 'clear') {
        if (
            !confirm(
                'Permanently delete ALL playlists, watch progress, sessions, notes, and bookmarks from the database?'
            )
        )
            return;
        await DB.driver.clearAll();
        store.set('pa:migrated_v1', true);
        await DB.driver.putSettings({ migratedLegacy: true });
        await refreshGlobalDBState();
        closePlayer();
        closeVideoModal();
        S.root = '';
        S.videos = [];
        S.sections = [];
        S.bookmarks = [];
        S.playlistNotes = '';
        wasComplete = false;
        S.watched.clear();
        S.pos = {};
        S.wver++;
        S.vver++;
        if (dbModal.classList.contains('show')) $('#dbm-body').innerHTML = dbManagerHTML(true);
        showView('landing');
        toast('Database cleared');
    } else if (act === 'open-pl') {
        const id = btn.dataset.id;
        closeDbModal();
        await openCachedPlaylist(id);
    } else if (act === 'del-pl') {
        const id = btn.dataset.id;
        if (!confirm(`Delete “${id}” from database?`)) return;
        await DB.driver.deletePlaylist(id, true);
        await HandleStore.del(id);
        await refreshGlobalDBState();
        if (id === S.root) {
            closePlayer();
            closeVideoModal();
            S.root = '';
            S.videos = [];
            S.sections = [];
            S.bookmarks = [];
            S.watched.clear();
            S.pos = {};
            showView('landing');
        }
        if (dbModal.classList.contains('show')) $('#dbm-body').innerHTML = dbManagerHTML(true);
        if (S.view === 'landing') renderLandingDB();
        else if (S.tab === 'tracker') R.tracker();
        toast(`Deleted “${id}”`);
    }
}
