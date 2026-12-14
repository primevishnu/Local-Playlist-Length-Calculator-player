/* ==========================================================================
   Views, Landing Shelf, Dashboard Overview, Table, Planner & Statistics
   Controls what screen is visible (Landing vs. Scanning vs. Dashboard) and
   renders all charts, tables, progress rings, and daily study schedules.
   ========================================================================== */

/** Switches between the main top-level views: 'landing', 'loading', or 'dashboard'. */
function showView(v) {
    S.view = v;
    $('#landing').style.display = v === 'landing' ? 'block' : 'none';
    $('#loading').style.display = v === 'loading' ? 'block' : 'none';
    $('#dashboard').style.display = v === 'dashboard' ? 'block' : 'none';
    document.body.classList.toggle('has-data', v === 'dashboard');
    leonardo.setView(v);
    $('#folder-chip').style.display = v === 'dashboard' ? 'inline-flex' : 'none';
    $('#open-lbl').textContent = v === 'dashboard' ? 'Open another' : 'Open folder';
    if (v === 'landing') renderLandingDB();
    if (v === 'dashboard') requestAnimationFrame(moveInk);
}

/** Switches the active tab inside Dashboard ('videos', 'planner', 'stats', or 'tracker') and lazily redraws it. */
function showTab(t) {
    S.tab = t;
    $$('.tab').forEach(b => b.classList.toggle('on', b.dataset.tab === t));
    $$('.tabpanel').forEach(p => p.classList.toggle('on', p.id === 'tab-' + t));
    moveInk();
    if (t === 'planner' && S.dirty.planner !== false) R.planner();
    if (t === 'stats' && S.dirty.stats !== false) R.stats();
    if (t === 'tracker' && S.dirty.tracker !== false) R.tracker();
}

/** Slides the colored underline indicator neatly under the currently active tab button. */
function moveInk() {
    const t = $('.tab.on'),
        ink = $('#tab-ink');
    if (!t || !t.offsetWidth) return;
    ink.style.left = t.offsetLeft + 'px';
    ink.style.width = t.offsetWidth + 'px';
}

const renderAll = () => {
    renderSpeedChips();
    updateSpeedUI(false);
    schedule('all');
};

/** Generates a deterministic cinema accent hue (0..359) from a playlist or section name. */
function titleHue(str) {
    let h = 2166136261;
    const s = String(str || '');
    for (let i = 0; i < s.length; i++) {
        h ^= s.charCodeAt(i);
        h = Math.imul(h, 16777619);
    }
    return Math.abs(h) % 360;
}

// Landing page DB overview & saved playlists shelf
/** Draws summary tiles and clickable Netflix-style saved-playlist poster cards on the welcome screen. */
function renderLandingDB() {
    const pls = S.allPlaylists || [];
    const st = S.dbStats || { totalRealSeconds: 0, totalContentSeconds: 0, dailyActivity: [] };
    const statsEl = $('#landing-stats');
    if (pls.length || st.totalRealSeconds > 0) {
        const totalVids = pls.reduce((s, p) => s + (p.videoCount || 0), 0);
        const watchedVids = pls.reduce((s, p) => s + (p.watchedCount || 0), 0);
        const streak = computeStreak(st.dailyActivity);
        const dbLabel = DB.driver.mode === 'sqlite' ? 'SQLite' : 'IndexedDB';
        statsEl.innerHTML = `
            <div class="lstat">
                <span>Tracked Playlists</span><b>${pls.length}</b>
                <small>${watchedVids} / ${totalVids} videos watched</small>
            </div>
            <div class="lstat">
                <span>Study Time Logged</span><b>${human(st.totalRealSeconds || 0)}</b>
                <small>${human(st.totalContentSeconds || 0)} content covered</small>
            </div>
            <div class="lstat">
                <span>Current Streak</span><b>${streak} day${streak === 1 ? '' : 's'}</b>
                <small>${st.counts?.sessions || 0} sessions in DB</small>
            </div>
            <div class="lstat">
                <span>Lite Database</span><b>${dbLabel}</b>
                <small>${fmtSize(st.dbSizeBytes || 0)}</small>
            </div>`;
    } else {
        statsEl.innerHTML = '';
    }

    const el = $('#recent');
    if (!pls.length) {
        el.innerHTML = '';
        return;
    }
    const cardsHtml = pls
        .map((x, index) => {
            const pct = x.totalDuration ? ((x.watchedSec || 0) / x.totalDuration) * 100 : 0;
            const pctRound = Math.round(pct);
            const speedMeta = x.speed ? ` · ${fmtSpeed(x.speed)}` : '';
            const countMeta = `${Number(x.watchedCount) || 0} of ${Number(x.videoCount) || 0} episodes`;
            const meta =
                `${countMeta} · ${human(x.totalDuration || 0)}${speedMeta} · ` +
                `${ago(x.lastOpenedAt || x.updatedAt)}`;
            const hue = titleHue(x.root);
            const matchText =
                pctRound >= 100 ? 'Completed' : pctRound > 0 ? `${pctRound}% watched` : 'Ready to start';
            return `
            <div class="recent-card" data-root="${esc(x.root)}" data-id="${esc(x.id)}"
                style="--hue:${hue};--art:${leonardo.poster(index)}" tabindex="0">
                <div class="rc-poster">
                    <div class="rc-poster-top">
                        <span class="rc-match">${matchText}</span>
                        <button class="icon-btn sm" data-forget aria-label="Delete from DB"
                            data-tip="Delete this playlist from database">
                            <svg class="i"><use href="#i-x"/></svg>
                        </button>
                    </div>
                    <div class="rc-poster-title">${esc(x.root)}</div>
                </div>
                <div class="rc-body">
                    <div class="rc-meta">${meta}</div>
                    <div class="pbar"><i style="width:${pct.toFixed(1)}%"></i></div>
                    <div class="rc-acts">
                        <button class="btn small nf-white" data-open-db="${esc(x.id)}">
                            <svg class="i"><use href="#i-play"/></svg>Open
                        </button>
                        <button class="btn small" data-link-pl="${esc(x.id)}">Link &amp; Play</button>
                    </div>
                </div>
            </div>`;
        })
        .join('');
    el.innerHTML =
        '<h3>Continue Watching &amp; Saved Library</h3>' +
        `<div class="recent-list">${cardsHtml}</div>`;
}

// Header, notices, cards & progress ring
R.header = () => {
    $('#folder-name').textContent = `${S.root} · ${S.videos.length} videos`;
    document.title = `${S.root} — Playlist Analyzer`;
};

R.notice = () => {
    let h = '';
    const dismissBtn =
        '<button class="icon-btn sm" data-dismiss aria-label="Dismiss">' +
        '<svg class="i"><use href="#i-x"/></svg></button>';
    const unlinked = S.videos.length && !S.videos.some(v => v.file);
    if (unlinked) {
        h += `<div class="notice info">
            <svg class="i"><use href="#i-db"/></svg>
            <div>
                <b>Loaded from Lite DB cache</b> — you can track progress, write notes, adjust
                speeds, and plan your schedule right now. Reconnect the local folder whenever
                you want to play video files.
            </div>
            <button class="btn small primary" data-act="reconnect-folder">
                <svg class="i"><use href="#i-folder"/></svg>Reconnect folder
            </button>
        </div>`;
    }
    if (S.skipped.length) {
        const plural = S.skipped.length > 1;
        const listHtml = S.skipped.map(s => `<li>${esc(s.name)} — ${esc(s.reason)}</li>`).join('');
        h += `<div class="notice warn">
            <svg class="i"><use href="#i-alert"/></svg>
            <div>
                <b>${S.skipped.length} file${plural ? 's' : ''} couldn't be read</b> — your browser
                can't decode ${plural ? 'them' : 'it'}, so ${plural ? 'they are' : 'it is'} left out
                of every total.
                <details><summary>Show files</summary><ul>${listHtml}</ul></details>
            </div>
            ${dismissBtn}
        </div>`;
    }
    const fromInfo = S.videos.filter(v => v.source === 'info').length;
    if (fromInfo) {
        const plural = fromInfo > 1;
        h += `<div class="notice info">
            <svg class="i"><use href="#i-info"/></svg>
            <div>
                <b>${fromInfo} duration${plural ? 's' : ''} came from yt-dlp metadata</b> because the
                browser couldn't decode ${plural ? 'those files' : 'that file'}. They're marked
                <span class="badge info">meta</span> and may not play in the built-in player.
            </div>
            ${dismissBtn}
        </div>`;
    } else if (S.infoMatched) {
        h += `<div class="notice info">
            <svg class="i"><use href="#i-info"/></svg>
            <div>
                Found yt-dlp metadata for <b>${S.infoMatched}</b>
                video${S.infoMatched > 1 ? 's' : ''} — showing real titles, channels and upload dates.
            </div>
            ${dismissBtn}
        </div>`;
    }
    $('#notice').innerHTML = h;
};

R.cards = () => {
    const T = totals();
    const base = S.show === 'remaining' ? T.remaining : T.total;
    $('#cards-title').innerHTML =
        S.show === 'remaining'
            ? `Remaining <span class="sub">${T.remainingCount} of ${T.count} videos left</span>`
            : `Total runtime <span class="sub">${T.count} videos</span>`;
    $$('#show-seg button').forEach(b => b.classList.toggle('on', b.dataset.show === S.show));
    $$('.speed-card').forEach(card => {
        const custom = card.dataset.speed === 'custom';
        const sp = custom ? S.speed : +card.dataset.speed;
        $('.sc-name', card).textContent = custom
            ? `Custom · ${fmtSpeed(sp)}`
            : sp === 1
              ? '1x · Normal'
              : fmtSpeed(sp);
        card.classList.toggle('on', custom ? !PRESETS.includes(S.speed) : sp === S.speed);
        const t = base / sp;
        tween($('.sc-time', card), t, x => clock(x, true));
        $('.sc-human', card).textContent = t >= 3600 ? human(t) : '';
        const saved = base - t,
            el = $('.sc-saved', card);
        el.className = 'sc-saved' + (Math.abs(saved) < 1 ? ' neutral' : saved < 0 ? ' slower' : '');
        el.textContent =
            Math.abs(saved) < 1
                ? base
                    ? 'Baseline'
                    : 'All done!'
                : saved > 0
                  ? `Saves ${human(saved)}`
                  : `Adds ${human(-saved)}`;
        $('.sc-meter i', card).style.width = Math.min(100, 100 / sp) + '%';
    });
};

R.progress = () => {
    const T = totals();
    const pct = T.total ? (T.watchedSec / T.total) * 100 : 0;
    $('#ring-val').style.strokeDashoffset = 326.73 * (1 - pct / 100);
    tween($('#ring-pct'), pct, x => Math.round(x) + '%', 800);
    $('#pc-count').textContent =
        `${T.watchedCount} of ${T.count} videos · ${human(T.watchedSec)} watched`;
    $('#kv-rem1').textContent = human(T.remaining);
    const hasPinned = S.videos.some(v => v.customSpeed > 0);
    $('#kv-rems-lbl').innerHTML = hasPinned
        ? `Remaining (your speeds)`
        : `Remaining at <span class="js-speed">${fmtSpeed(S.speed)}</span>`;
    $('#kv-rems').textContent = human(T.remainingEff);
    const plan = computePlan();
    $('#kv-finish').textContent = plan.done
        ? 'Done 🎉'
        : plan.error
          ? '—'
          : `${fmtDate(plan.finish)}`;
    const next = firstUnwatched();
    $('#continue-btn').disabled = !next;
    $('#continue-lbl').textContent = !next
        ? 'All watched'
        : T.watchedCount || S.pos[next.path]
          ? 'Continue watching'
          : 'Start watching';
    $('#continue-btn').dataset.tip = next ? `#${next.order} ${next.title}` : '';

    // Render Netflix-style Featured Episode Billboard
    const bbEl = $('#featured-banner');
    if (bbEl) {
        const feat = featuredVideo();
        if (!feat) {
            bbEl.innerHTML = '';
        } else {
            const eff = videoSpeed(feat);
            const pos = S.pos[feat.path] || 0;
            const epPct = isW(feat)
                ? 100
                : feat.duration > 0
                  ? clamp(((pos || feat.maxPos || 0) / feat.duration) * 100, 0, 100)
                  : 0;
            const eye =
                S.playing === feat.id
                    ? 'NOW PLAYING'
                    : pos > 5 && !isW(feat)
                      ? `RESUME FROM ${clock(pos)}`
                      : isW(feat)
                        ? 'SERIES COMPLETE'
                        : 'UP NEXT';
            const playTxt =
                pos > 5 && !isW(feat) ? 'Resume Episode' : isW(feat) ? 'Rewatch Episode' : 'Play Episode';
            const secTxt = feat.section ? `<span>${esc(feat.section.split('/').join(' / '))}</span>` : '';
            const resTxt = feat.height ? `<span class="badge">${fmtRes(feat)}</span>` : '';
            const progMarkup =
                epPct > 1 ? `<div class="nf-bb-prog"><i style="width:${epPct.toFixed(1)}%"></i></div>` : '';
            bbEl.innerHTML = `
                <div class="nf-billboard">
                    <span class="scene" aria-hidden="true"><i></i><i></i><i></i></span>
                    <div class="nf-bb-left">
                        <div class="nf-bb-eyebrow">
                            <span class="nf-bb-dot"></span>
                            <span>${eye} · EPISODE #${feat.order} OF ${T.count}</span>
                        </div>
                        <h2 class="nf-bb-title" title="${esc(feat.title)}">${esc(feat.title)}</h2>
                        <div class="nf-bb-meta">
                            ${secTxt}
                            <span>${clock(feat.duration)} (${clock(feat.duration / eff)} at ${fmtSpeed(eff)})</span>
                            ${resTxt}
                            ${feat.uploader ? `<span>${esc(feat.uploader)}</span>` : ''}
                        </div>
                        ${progMarkup}
                    </div>
                    <div class="nf-bb-acts">
                        <button class="btn nf-white" data-feat-play="${feat.id}">
                            <svg class="i"><use href="#i-play"/></svg>${playTxt}
                        </button>
                        <button class="btn" data-feat-details="${feat.id}">
                            <svg class="i"><use href="#i-note"/></svg>Notes &amp; Speed
                        </button>
                    </div>
                </div>`;
        }
    }

    const complete = T.count > 0 && T.remainingCount === 0;
    if (wasComplete === false && complete) celebrate();
    wasComplete = complete;
};

/** Renders the horizontal Netflix-style "Up Next & In Progress" episode carousel in the Videos tab. */
R.rail = () => {
    const wrap = $('#episode-rail-wrap');
    if (!wrap) return;
    if (!S.videos.length) {
        wrap.innerHTML = '';
        return;
    }
    // Prioritize in-progress videos, then next unwatched episodes, then first videos
    const inProg = S.videos.filter(v => !isW(v) && (S.pos[v.path] > 5 || v.pos > 5));
    const unwatched = S.videos.filter(v => !isW(v) && !inProg.includes(v));
    const picks = [...inProg, ...unwatched].slice(0, 14);
    const items = picks.length ? picks : S.videos.slice(0, 14);
    const heading = picks.length ? 'Up Next &amp; In Progress' : 'Browse Episodes';

    const cardsHtml = items
        .map((v, index) => {
            const eff = videoSpeed(v);
            const pos = S.pos[v.path] || 0;
            const pct = isW(v)
                ? 100
                : v.duration > 0
                  ? clamp(((pos || v.maxPos || 0) / v.duration) * 100, 0, 100)
                  : 0;
            const hue = titleHue(v.section || v.title);
            const subLabel =
                pos > 5 && !isW(v)
                    ? `Resume ${clock(pos)}`
                    : v.section
                      ? v.section.split('/').pop()
                      : fmtSpeed(eff);
            const progBar = pct > 1 ? `<div class="ep-prog"><i style="width:${pct.toFixed(1)}%"></i></div>` : '';
            return `
            <div class="ep-card${S.playing === v.id ? ' playing' : ''}" data-ep-play="${v.id}"
                style="--hue:${hue};--art:${leonardo.poster(index)}" tabindex="0" role="button" aria-label="Play #${v.order} ${esc(v.title)}">
                <div class="ep-thumb">
                    <div class="ep-thumb-top">
                        <span class="ep-num">#${v.order}</span>
                        <span class="ep-dur">${clock(v.duration / eff)}</span>
                    </div>
                    <div class="ep-play-badge"><svg class="i"><use href="#i-play"/></svg></div>
                    ${progBar}
                </div>
                <div class="ep-body">
                    <div class="ep-title" title="${esc(v.title)}">${esc(v.title)}</div>
                    <div class="ep-meta">${esc(subLabel)} · ${clock(v.duration)}</div>
                </div>
            </div>`;
        })
        .join('');

    wrap.innerHTML = `
        <div class="ep-rail-section">
            <div class="ep-rail-head">
                <h3><svg class="i" style="color:var(--accent)"><use href="#i-play"/></svg>${heading}</h3>
                <div class="ep-rail-nav">
                    <button class="icon-btn sm" data-rail-dir="-1" aria-label="Scroll left">
                        <svg class="i" style="transform:rotate(90deg)"><use href="#i-chev"/></svg>
                    </button>
                    <button class="icon-btn sm" data-rail-dir="1" aria-label="Scroll right">
                        <svg class="i" style="transform:rotate(-90deg)"><use href="#i-chev"/></svg>
                    </button>
                </div>
            </div>
            <div class="ep-rail" id="episode-rail">${cardsHtml}</div>
        </div>`;
};

// Videos table & filters
/** Filters videos by watch status, star, duration bucket, and search words, then sorts them. */
function filteredVideos() {
    const terms = S.search.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const list = S.videos.filter(v => {
        if (S.filter === 'todo' && isW(v)) return false;
        if (S.filter === 'done' && !isW(v)) return false;
        if (S.filter === 'starred' && !v.starred) return false;
        if (S.durFilter && (v.duration < S.durFilter.min || v.duration >= S.durFilter.max))
            return false;
        if (terms.length) {
            const hay = (
                v.title +
                ' ' +
                v.name +
                ' ' +
                v.section +
                ' ' +
                v.uploader +
                ' ' +
                (v.notes || '')
            ).toLowerCase();
            if (!terms.every(t => hay.includes(t))) return false;
        }
        return true;
    });
    const k = S.sort.key,
        dir = S.sort.asc ? 1 : -1;
    list.sort((a, b) => {
        const r =
            k === 'title'
                ? collator.compare(a.title, b.title)
                : k === 'eff' // the custom-speed column shows duration ÷ each video's own speed
                  ? a.duration / videoSpeed(a) - b.duration / videoSpeed(b)
                  : (a[k] || 0) - (b[k] || 0);
        return r ? r * dir : a.order - b.order;
    });
    return list;
}

/** Builds one HTML table row (`<tr>`) showing a video's title, tags, speed durations, and action icons. */
function rowHTML(v) {
    const w = isW(v);
    const eff = videoSpeed(v);
    const bms = bookmarksFor(v.path);
    const hasNotes = !!(v.notes && v.notes.trim()) || bms.length > 0;
    const sub = [];
    if (!S.group && v.section) {
        sub.push(
            '<span><svg class="i" style="width:12px;height:12px;vertical-align:-2px">' +
                `<use href="#i-folder"/></svg> ${esc(v.section)}</span>`
        );
    }
    if (v.uploader) sub.push(`<span>${esc(v.uploader)}</span>`);
    if (v.date) sub.push(`<span>${fmtUpload(v.date)}</span>`);
    if (v.ext) sub.push(`<span class="badge">${esc(v.ext)}</span>`);
    if (v.source === 'info') {
        sub.push(
            '<span class="badge info" data-tip="Browser couldn\'t decode this file — ' +
                'duration taken from its yt-dlp .info.json">meta</span>'
        );
    }
    if (v.dupOf) {
        sub.push(
            `<span class="badge warn" data-tip="Same size and length as #${esc(v.dupOf)} — ` +
                `probably a duplicate copy">duplicate of #${esc(v.dupOf)}</span>`
        );
    }
    if (v.customSpeed > 0) {
        sub.push(
            '<span class="badge speed" data-tip="Pinned custom speed for this video">' +
                `${fmtSpeed(v.customSpeed)} pinned</span>`
        );
    }
    const pos = S.pos[v.path];
    if (!w && pos > 5) {
        sub.push(
            '<span class="badge info" data-tip="The player will resume from here">' +
                `resume ${clock(pos)}</span>`
        );
    }
    if (bms.length) {
        const bmTip = `${bms.length} timestamped bookmark${bms.length > 1 ? 's' : ''}`;
        sub.push(`<span class="badge info" data-tip="${bmTip}">${bms.length} bm</span>`);
    }
    const progPct = w
        ? 100
        : v.duration > 0
          ? clamp(((v.maxPos || pos || 0) / v.duration) * 100, 0, 100)
          : 0;
    const lenPct = S.maxDur > 0 ? (v.duration / S.maxDur) * 100 : 0;
    const progBar =
        progPct > 2 ? `<span class="len-prog" style="width:${progPct.toFixed(1)}%"></span>` : '';
    const customSpAttr = esc(v.customSpeed > 0 ? v.customSpeed : '');
    const effClock = clock(v.duration / eff);
    const rowCls = `vrow${w ? ' done' : ''}${S.playing === v.id ? ' playing' : ''}`;

    return `<tr class="${rowCls}" data-id="${v.id}">
        <td class="c-check">
            <label class="chk">
                <input type="checkbox" data-act="check"${w ? ' checked' : ''} aria-label="Watched">
                <span></span>
            </label>
        </td>
        <td class="c-num">${v.order}</td>
        <td class="c-title">
            <span class="t-main" data-act="play" title="${esc(v.path)}">${esc(v.title)}</span>
            <div class="t-sub">${sub.join('')}</div>
            <div class="lenbar"><i style="width:${lenPct.toFixed(1)}%"></i>${progBar}</div>
        </td>
        <td class="num" style="color:var(--text);font-weight:600">${clock(v.duration)}</td>
        <td class="num hide-md">${clock(v.duration / 1.25)}</td>
        <td class="num hide-md">${clock(v.duration / 1.5)}</td>
        <td class="num hide-md">${clock(v.duration / 2)}</td>
        <td class="num c-custom" data-d="${v.duration}" data-cs="${customSpAttr}">${effClock}</td>
        <td class="num hide-sm">${fmtSize(v.size)}</td>
        <td class="num hide-sm">${fmtRes(v)}</td>
        <td class="c-play"><div class="row-acts">
            <button class="icon-btn sm${v.starred ? ' star-on' : ''}" data-act="star"
                aria-label="Star" data-tip="${v.starred ? 'Unstar' : 'Star video'}">
                <svg class="i${v.starred ? ' fill' : ''}" style="width:14px;height:14px">
                    <use href="#i-star"/>
                </svg>
            </button>
            <button class="icon-btn sm${hasNotes ? ' note-on' : ''}" data-act="details"
                aria-label="Notes &amp; Speed" data-tip="Notes, bookmarks &amp; custom speed">
                <svg class="i" style="width:14px;height:14px"><use href="#i-note"/></svg>
            </button>
            <button class="icon-btn" data-act="play" aria-label="Play"
                data-tip="Play at ${fmtSpeed(eff)}">
                <svg class="i"><use href="#i-play"/></svg>
            </button>
        </div></td>
    </tr>`;
}

/** Builds a collapsible subfolder header row with progress bar and "Mark all watched" button. */
function secHTML(sec, shown) {
    const st = secStats(sec),
        n = sec.ids.length,
        coll = S.collapsed.has(sec.key);
    const pct = sec.total ? (st.ws / sec.total) * 100 : 0;
    const countTxt = `${shown !== n ? `${shown} of ` : ''}${n} video${n > 1 ? 's' : ''} · ${human(sec.total)}`;
    const remTxt = st.rem > 0 ? `${human(st.remEff)} left` : 'Complete ✓';
    const markLbl = st.wc === n ? 'Unmark all' : 'Mark all watched';

    return `<tr class="sec${coll ? ' collapsed' : ''}" data-sec="${esc(sec.key)}"><td colspan="11">
        <div class="sec-inner">
            <button class="sec-toggle" data-act="collapse">
                <svg class="i chev"><use href="#i-chev"/></svg>
                <svg class="i" style="color:var(--accent)"><use href="#i-folder"/></svg>
                <span>${esc(sec.name)}</span>
            </button>
            <span class="sec-meta">${countTxt}</span>
            <span class="sec-meta sec-custom" data-sec-key="${esc(sec.key)}" data-d="${st.rem}">
                ${remTxt}
            </span>
            <span class="minibar" data-tip="${st.wc} of ${n} watched">
                <i style="width:${pct}%"></i>
            </span>
            <span class="spacer"></span>
            <button class="btn small ghost" data-act="secmark">${markLbl}</button>
        </div>
    </td></tr>`;
}

R.table = () => {
    const list = filteredVideos();
    const vis = [];
    let html = '';
    const grouped = S.group && S.sections.length > 1;
    if (grouped) {
        const bySec = new Map();
        list.forEach(v => {
            if (!bySec.has(v.section)) bySec.set(v.section, []);
            bySec.get(v.section).push(v);
        });
        for (const sec of S.sections) {
            const rows = bySec.get(sec.key);
            if (!rows) continue;
            html += secHTML(sec, rows.length);
            if (!S.collapsed.has(sec.key))
                rows.forEach(v => {
                    html += rowHTML(v);
                    vis.push(v.id);
                });
        }
    } else {
        list.forEach(v => {
            html += rowHTML(v);
            vis.push(v.id);
        });
    }
    if (!list.length) {
        html =
            '<tr><td colspan="11" class="empty">' +
            'No videos match these filters.<br><br>' +
            '<button class="btn small" data-act="clear-filters">Clear filters</button>' +
            '</td></tr>';
    }
    $('#tbody').innerHTML = html;
    S.visibleIds = vis;

    $$('th[data-sort]').forEach(th => {
        const on = th.dataset.col === S.sort.col;
        th.classList.toggle('sorted', on);
        th.classList.toggle('desc', on && !S.sort.asc);
        th.setAttribute('aria-sort', on ? (S.sort.asc ? 'ascending' : 'descending') : 'none');
    });
    const ca = $('#check-all');
    const wv = vis.filter(id => isW(S.videos[id])).length;
    ca.checked = vis.length > 0 && wv === vis.length;
    ca.indeterminate = wv > 0 && wv < vis.length;

    const T = totals();
    const starredCount = S.videos.filter(v => v.starred).length;
    const seg = $('#filter-seg');
    if (!$('button[data-filter="starred"]', seg)) {
        const btn = document.createElement('button');
        btn.dataset.filter = 'starred';
        btn.innerHTML = '★ <span class="n"></span>';
        seg.appendChild(btn);
    }
    $$('#filter-seg button').forEach(b => {
        b.classList.toggle('on', b.dataset.filter === S.filter);
        $('.n', b).textContent =
            b.dataset.filter === 'all'
                ? T.count
                : b.dataset.filter === 'todo'
                  ? T.remainingCount
                  : b.dataset.filter === 'done'
                    ? T.watchedCount
                    : starredCount;
    });
    $('#group-wrap').style.display = S.sections.length > 1 ? '' : 'none';
    $('#group-toggle').checked = S.group;
    $('#collapse-all').style.display = grouped ? '' : 'none';
    $('#collapse-all').textContent =
        S.collapsed.size >= S.sections.length ? 'Expand all' : 'Collapse all';
    $('#dur-chip').innerHTML = S.durFilter
        ? `<span class="filter-chip">Length ${esc(S.durFilter.label)}` +
          '<button data-act="clear-dur" aria-label="Clear length filter">' +
          '<svg class="i" style="width:14px;height:14px"><use href="#i-x"/></svg>' +
          '</button></span>'
        : '';
    const sum = list.reduce((s, v) => s + v.duration, 0);
    const effSum = list.reduce((s, v) => s + v.duration / videoSpeed(v), 0);
    $('#result-count').textContent =
        list.length === T.count
            ? `${T.count} videos · ${human(sum)}`
            : `Showing ${list.length} of ${T.count} · ${human(sum)} (${human(effSum)} at speed)`;
};

R.speedcells = () => {
    $$('#tbody td.c-custom').forEach(td => {
        const cs = parseFloat(td.dataset.cs);
        td.textContent = clock(+td.dataset.d / (cs > 0 ? cs : S.speed));
    });
    $$('#tbody .sec-custom').forEach(el => {
        const sec = S.sections.find(s => s.key === el.dataset.secKey);
        if (sec) {
            const st = secStats(sec);
            el.textContent = st.rem > 0 ? `${human(st.remEff)} left` : 'Complete ✓';
        }
    });
    $$('#tbody tr.vrow').forEach(tr => {
        const v = S.videos[+tr.dataset.id];
        const b = $('[data-act="play"].icon-btn', tr);
        if (v && b) b.dataset.tip = `Play at ${fmtSpeed(videoSpeed(v))}`;
    });
    if (S.durFilter || S.search || S.filter !== 'all') {
        const list = filteredVideos();
        const sum = list.reduce((s, v) => s + v.duration, 0);
        const effSum = list.reduce((s, v) => s + v.duration / videoSpeed(v), 0);
        if (list.length !== S.videos.length)
            $('#result-count').textContent =
                `Showing ${list.length} of ${S.videos.length} · ${human(sum)} (${human(effSum)} at speed)`;
    }
};

R.range = () => {
    const n = S.videos.length;
    const f = $('#rg-from'),
        t = $('#rg-to');
    f.max = t.max = n;
    S.range.from = clamp(S.range.from || 1, 1, n);
    S.range.to = clamp(S.range.to || n, 1, n);
    if (document.activeElement !== f) f.value = S.range.from;
    if (document.activeElement !== t) t.value = S.range.to;
    const a = Math.min(S.range.from, S.range.to),
        b = Math.max(S.range.from, S.range.to);
    let total = 0,
        rem = 0,
        effTotal = 0,
        effRem = 0,
        cnt = 0;
    for (let i = a - 1; i < b; i++) {
        const v = S.videos[i];
        if (!v) continue;
        const sp = videoSpeed(v);
        total += v.duration;
        effTotal += v.duration / sp;
        if (!isW(v)) {
            rem += v.duration;
            effRem += v.duration / sp;
        }
        cnt++;
    }
    $('#rg-out').innerHTML =
        `<b>${cnt}</b> videos · <b>${human(total)}</b> at 1x · ` +
        `<b>${human(effTotal)}</b> at speed` +
        (rem < total ? ` · ${human(effRem)} unwatched` : '');
};

R.tabs = () => {
    const shown = filteredVideos().length;
    $('#tc-videos').textContent =
        shown === S.videos.length ? S.videos.length : `${shown} / ${S.videos.length}`;
    const plan = computePlan();
    $('#tc-planner').textContent = plan.done
        ? '✓'
        : plan.finish
          ? fmtDate(plan.finish, { weekday: undefined })
          : '';
    const plSessCount = S.sessions.filter(s => s.playlistId === S.root).length;
    const trBadge = plSessCount + S.bookmarks.length;
    $('#tc-tracker').textContent = trBadge ? String(trBadge) : '';
    requestAnimationFrame(moveInk);
};

// Planner math & tab renderer
let _planMemo = { key: '', val: null };
/**
 * Distributes remaining unwatched videos across chosen study weekdays.
 * Memoized by playlist & settings key so repeated redraws don't recompute everything.
 */
function computePlan() {
    const key = [
        S.job,
        S.wver,
        S.vver,
        S.speed,
        S.plan.mins,
        S.plan.days.join(''),
        S.plan.start,
        iso(today()) // the schedule shifts when the calendar day changes
    ].join('|');
    if (_planMemo.key === key) return _planMemo.val;
    const budget = S.plan.mins * 60;
    let val;
    const todo = S.videos.filter(v => !isW(v));
    if (!todo.length) val = { done: true };
    else if (!S.plan.days.some(Boolean)) val = { error: 'Pick at least one study day.' };
    else {
        let d = planStartDate();
        const sched = [];
        let cur = null;
        const nextDay = () => {
            while (!S.plan.days[d.getDay()]) d = addDays(d, 1);
            const day = { date: new Date(d), items: [], secs: 0 };
            d = addDays(d, 1);
            return day;
        };
        for (const v of todo) {
            const c = v.duration / videoSpeed(v);
            if (!cur || (cur.secs > 0 && cur.secs + c > budget * 1.1)) {
                cur = nextDay();
                sched.push(cur);
            }
            cur.items.push(v);
            cur.secs += c;
        }
        const first = sched[0].date,
            last = sched[sched.length - 1].date;
        const total = todo.reduce((s, v) => s + v.duration / videoSpeed(v), 0);
        val = {
            sched,
            finish: last,
            sessions: sched.length,
            span: Math.round((last - first) / DAY_MS) + 1,
            total,
            budget,
            perDay: todo.length / sched.length
        };
    }
    _planMemo = { key, val };
    return val;
}

/** Renders the "Daily pace", "Finish by a date", and day-by-day schedule cards. */
R.planner = () => {
    if (S.tab !== 'planner') {
        S.dirty.planner = true;
        return;
    }
    S.dirty.planner = false;
    const mr = $('#pl-mins-range');
    mr.value = Math.min(240, S.plan.mins);
    mr.style.setProperty('--fill', ((Math.min(240, S.plan.mins) - 5) / 235) * 100 + '%');
    if (document.activeElement !== $('#pl-mins')) $('#pl-mins').value = S.plan.mins;
    $('#pl-start').value = S.plan.start;
    $('#pl-target').value = S.plan.target;
    $$('#pl-days .day').forEach(b => b.classList.toggle('on', !!S.plan.days[+b.dataset.day]));

    const plan = computePlan();
    const res = $('#pl-result');
    if (plan.done) {
        res.innerHTML =
            '<div class="result"><div class="big">🎉 Everything\'s watched</div>' +
            '<div class="small">Nothing left to schedule.</div></div>';
    } else if (plan.error) {
        res.innerHTML =
            `<div class="result"><div class="big">—</div>` +
            `<div class="small">${esc(plan.error)}</div></div>`;
    } else {
        const fin = fmtDate(plan.finish, { year: 'numeric' });
        const flashCls = S.lastFinish && S.lastFinish !== fin ? ' flash' : '';
        const sessTxt = `${plan.sessions} study session${plan.sessions > 1 ? 's' : ''}`;
        const spanTxt = `${plan.span} day${plan.span > 1 ? 's' : ''}`;
        res.innerHTML = `<div class="result">
            <div class="small">At ${S.plan.mins} min/day and ${fmtSpeed(S.speed)} you'll finish on</div>
            <div class="big${flashCls}">${fin}</div>
            <div class="small">${sessTxt} over ${spanTxt}</div>
            <div class="result-grid">
                <div class="mini-stat"><span>Left to watch</span><b>${human(plan.total)}</b></div>
                <div class="mini-stat"><span>Per session</span><b>~${human(plan.total / plan.sessions)}</b></div>
                <div class="mini-stat"><span>Videos / day</span><b>${plan.perDay.toFixed(1)}</b></div>
            </div></div>`;
        S.lastFinish = fin;
    }

    const tg = $('#tg-out');
    const T = totals();
    const start = planStartDate(),
        target = parseISO(S.plan.target);
    if (!T.remaining) {
        tg.innerHTML = '<div class="result"><div class="big">Nothing left 🎉</div></div>';
    } else if (!target || target < start) {
        tg.innerHTML =
            '<div class="result"><div class="small">' +
            'Pick a target date on or after the start date.</div></div>';
    } else {
        let days = 0,
            guard = 0;
        // Compare calendar days as strings: where DST starts at midnight, addDays lands on 01:00
        // and a Date comparison would skip the target day
        const targetIso = iso(target);
        for (let d = new Date(start); iso(d) <= targetIso && guard < 36500; d = addDays(d, 1), guard++) {
            if (S.plan.days[d.getDay()]) days++;
        }
        if (guard >= 36500) {
            tg.innerHTML =
                '<div class="result"><div class="small">' +
                'Pick a target date within 100 years of the start date.</div></div>';
        } else if (!days) {
            tg.innerHTML =
                '<div class="result"><div class="small">' +
                'No study days fall in that range — turn on more days.</div></div>';
        } else {
            const needMin = T.remainingEff / 60 / days;
            const needSpeed = T.remaining / (S.plan.mins * 60 * days);
            const useMins = clamp(Math.ceil(needMin / 5) * 5, 5, 720);
            const useSpeed = Math.ceil(needSpeed * 20) / 20;
            let speedLine;
            if (needSpeed <= 1) {
                speedLine =
                    `<div>At ${S.plan.mins} min/day, <b>1x is enough</b> — ` +
                    "you'll finish early.</div>";
            } else if (needSpeed > MAX_SPEED) {
                speedLine =
                    `<div>At ${S.plan.mins} min/day you'd need <b>${needSpeed.toFixed(1)}x</b> ` +
                    '— not realistic. Push the date or add time.</div>';
            } else {
                speedLine =
                    `<div>At ${S.plan.mins} min/day you need <b>${fmtSpeed(useSpeed)}</b></div>` +
                    `<button class="btn small" data-act="use-speed" data-v="${useSpeed}">` +
                    'Use this speed</button>';
            }
            tg.innerHTML = `<div class="result">
                <div class="small">${days} study day${days > 1 ? 's' : ''} until ${fmtDate(target)}</div>
                <div class="big">${human(needMin * 60)} / day</div>
                <div class="small">needed at current speeds to finish ${human(T.remainingEff)} of video</div>
                <div class="tg-line">
                    <div>Daily time: <b>${useMins} min</b></div>
                    <button class="btn small" data-act="use-mins" data-v="${useMins}">Use this pace</button>
                </div>
                <div class="tg-line">${speedLine}</div>
            </div>`;
        }
    }

    const list = $('#sched-list'),
        more = $('#sched-more');
    if (!plan.sched) {
        const emptyTxt = plan.done ? 'All caught up.' : esc(plan.error);
        list.innerHTML = `<div class="muted" style="padding:10px">${emptyTxt}</div>`;
        more.innerHTML = '';
        return;
    }
    const tIso = iso(today());
    const LIMIT = 40;
    const rows = S.schedAll ? plan.sched : plan.sched.slice(0, LIMIT);
    list.innerHTML = rows
        .map((day, i) => {
            const a = day.items[0],
                b = day.items[day.items.length - 1];
            const titles =
                day.items
                    .slice(0, 12)
                    .map(v => `#${v.order} ${v.title}`)
                    .join('\n') + (day.items.length > 12 ? `\n+${day.items.length - 12} more` : '');
            const fill = (day.secs / plan.budget) * 100;
            const rangeLbl = a === b ? `#${a.order}` : `#${a.order}–#${b.order}`;
            const countLbl = `${day.items.length} video${day.items.length > 1 ? 's' : ''}`;
            const todayBadge =
                iso(day.date) === tIso ? ' <span class="badge info">today</span>' : '';
            return `<div class="sched-row${iso(day.date) === tIso ? ' today' : ''}"
                style="animation-delay:${Math.min(i, 15) * 20}ms">
                <span class="sched-day">D${i + 1}</span>
                <div><b>${fmtDate(day.date)}</b>${todayBadge}</div>
                <div class="sched-videos" data-tip="${esc(titles)}">
                    <div class="sv-text">
                        ${rangeLbl} · ${countLbl} — ${esc(a.title)}${day.items.length > 1 ? ' …' : ''}
                    </div>
                    <div class="sched-fill">
                        <i class="${fill > 110 ? 'over' : ''}" style="width:${Math.min(100, fill)}%"></i>
                    </div>
                </div>
                <span class="num">${human(day.secs)}</span>
            </div>`;
        })
        .join('');
    more.innerHTML =
        plan.sched.length > LIMIT
            ? `<button class="btn small" data-act="sched-all">` +
              `${S.schedAll ? 'Show fewer' : `Show all ${plan.sched.length} days`}</button>`
            : '';
};

// Stats tab
let histBuckets = [];

function topListCard(title, list) {
    const items = list
        .map(
            v => `<li data-act="play" data-id="${v.id}">
                <span class="num muted">#${v.order}</span>
                <span class="nm">${esc(v.title)}</span>
                <span class="num">${clock(v.duration)}</span>
            </li>`
        )
        .join('');
    return `<div class="panel chart-card">
        <h3>${title}</h3>
        <p class="desc">Click to play.</p>
        <ul class="top-list">${items}</ul>
    </div>`;
}

/** Renders clickable video-length bar chart and Longest/Shortest video panels. */
function histogramSVG() {
    const maxMin = S.maxDur / 60;
    const step =
        [1, 2, 3, 5, 10, 15, 20, 30, 60, 120].find(s => maxMin / s <= 12) || Math.ceil(maxMin / 12);
    const nb = Math.max(1, Math.ceil(maxMin / step));
    const b = Array.from({ length: nb }, (_, i) => ({
        min: i * step,
        max: (i + 1) * step,
        count: 0,
        secs: 0
    }));
    S.videos.forEach(v => {
        const i = Math.min(nb - 1, Math.floor(v.duration / 60 / step));
        b[i].count++;
        b[i].secs += v.duration;
    });
    const maxC = Math.max(...b.map(x => x.count));
    let yStep = 1;
    if (maxC > 5) {
        const raw = maxC / 4,
            mag = Math.pow(10, Math.floor(Math.log10(raw))),
            n = raw / mag;
        yStep = (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * mag;
    }
    const yMax = Math.max(yStep, Math.ceil(maxC / yStep) * yStep);
    const W = 640,
        H = 250,
        ml = 34,
        mr = 6,
        mt = 18,
        mb = 40,
        iw = W - ml - mr,
        ih = H - mt - mb;
    const bw = iw / nb;
    const y = c => mt + ih - (c / yMax) * ih;
    let s = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Histogram of video lengths">`;
    for (let t = 0; t <= yMax; t += yStep) {
        s +=
            `<line class="gridline" x1="${ml}" x2="${W - mr}" y1="${y(t)}" y2="${y(t)}"/>` +
            `<text class="axis-t" x="${ml - 8}" y="${y(t) + 4}" text-anchor="end">${t}</text>`;
    }
    s += `<line class="baseline" x1="${ml}" x2="${W - mr}" y1="${mt + ih}" y2="${mt + ih}"/>`;
    const everyLabel = nb > 8 && bw < 48 ? 2 : 1;
    b.forEach((x, i) => {
        const bx = ml + i * bw + 1,
            w = Math.max(2, bw - 2),
            top = y(x.count),
            h = mt + ih - top;
        const r = Math.min(4, w / 2, h);
        const label = `${x.min}–${x.max} min`;
        const tipAttr = `${label}\n${x.count} video${x.count !== 1 ? 's' : ''} · ${human(x.secs)}`;
        s += `<g class="col" data-act="hist" data-i="${i}" data-tip="${esc(tipAttr)}">`;
        if (x.count) {
            const pathD =
                `M${bx},${mt + ih}V${top + r}Q${bx},${top} ${bx + r},${top}` +
                `H${bx + w - r}Q${bx + w},${top} ${bx + w},${top + r}V${mt + ih}Z`;
            s += `<path class="bar" style="animation-delay:${i * 35}ms" d="${pathD}"/>`;
        }
        if (x.count === maxC) {
            s +=
                `<text class="val-t" x="${bx + w / 2}" y="${top - 6}" ` +
                `text-anchor="middle">${x.count}</text>`;
        }
        s += `<rect class="hit" x="${ml + i * bw}" y="${mt}" width="${bw}" height="${ih}"/>`;
        if (i % everyLabel === 0) {
            s +=
                `<text class="axis-t" x="${bx + w / 2}" y="${mt + ih + 16}" ` +
                `text-anchor="middle">${x.min}–${x.max}</text>`;
        }
        s += `</g>`;
    });
    s +=
        `<text class="axis-t" x="${ml + iw / 2}" y="${H - 4}" ` +
        'text-anchor="middle">Length (minutes)</text></svg>';
    histBuckets = b.map((x, i) => ({
        min: x.min * 60,
        max: i === nb - 1 ? Infinity : x.max * 60,
        label: `${x.min}–${x.max} min`
    }));
    return s;
}

R.stats = () => {
    if (S.tab !== 'stats') {
        S.dirty.stats = true;
        return;
    }
    S.dirty.stats = false;
    const vs = S.videos;
    if (!vs.length) return;
    const T = totals();
    const d = vs.map(v => v.duration).sort((a, b) => a - b);
    const med = d.length % 2 ? d[(d.length - 1) / 2] : (d[d.length / 2 - 1] + d[d.length / 2]) / 2;
    const longest = vs.reduce((a, b) => (b.duration > a.duration ? b : a));
    const shortest = vs.reduce((a, b) => (b.duration < a.duration ? b : a));
    const size = vs.reduce((s, v) => s + v.size, 0);
    const dups = vs.filter(v => v.dupOf);
    const tiles = [
        [
            'Videos',
            vs.length,
            S.skipped.length
                ? `${S.skipped.length} unreadable, skipped`
                : `${S.sections.length} folder${S.sections.length > 1 ? 's' : ''}`
        ],
        ['Total runtime', human(T.total), `${human(T.total / S.speed)} at ${fmtSpeed(S.speed)}`],
        ['Average length', human(T.total / vs.length), `Median ${human(med)}`],
        ['Longest', human(longest.duration), `#${longest.order} ${longest.title}`, longest.id],
        ['Shortest', human(shortest.duration), `#${shortest.order} ${shortest.title}`, shortest.id],
        ['Library size', fmtSize(size), `${fmtSize(size / vs.length)} per video`],
        [
            'Duplicates',
            dups.length,
            dups.length
                ? `${human(dups.reduce((s, v) => s + v.duration, 0))} counted twice`
                : 'None found'
        ]
    ];
    const statsGridHtml = tiles
        .map((t, i) => {
            const clk = t[3] != null ? ' clickable' : '';
            const playAttr =
                t[3] != null ? ` data-act="play" data-id="${t[3]}" data-tip="Play this video"` : '';
            return `<div class="panel stat${clk}" style="animation-delay:${i * 40}ms"${playAttr}>
                <span>${t[0]}</span>
                <b>${esc(t[1])}</b>
                <small title="${esc(t[2])}">${esc(t[2])}</small>
            </div>`;
        })
        .join('');
    let h = `<div class="stats-grid">${statsGridHtml}</div>`;

    h += `<div class="charts">
        <div class="panel chart-card hist">
            <h3>Video length distribution</h3>
            <p class="desc">Number of videos by length. Click a bar to list those videos.</p>
            ${histogramSVG()}
        </div>`;
    if (S.sections.length > 1) {
        const maxT = S.sections.reduce((m, s) => Math.max(m, s.total || 0), 0);
        const remBg = 'color-mix(in srgb, var(--accent) 30%, var(--surface-3))';
        const secBars = S.sections
            .map((s, i) => {
                const st = secStats(s);
                const w = s.total ? (st.ws / s.total) * 100 : 0;
                const trackW = maxT > 0 ? ((s.total / maxT) * 100).toFixed(1) : '0';
                const tipTxt =
                    `${s.name}\n${s.ids.length} videos · ${human(s.total)}\n` +
                    `Watched ${human(st.ws)} (${Math.round(w)}%)`;
                const wBar = st.ws > 0 ? `<i class="w" style="width:${w}%"></i>` : '';
                const rBar = st.rem > 0 ? '<i class="r" style="flex:1"></i>' : '';
                return `<div class="sbar" data-act="gosec" data-sec="${esc(s.key)}" data-tip="${esc(tipTxt)}">
                    <span class="nm">${esc(s.name)}</span>
                    <div>
                        <div class="strack" style="width:${trackW}%;animation-delay:${Math.min(i, 20) * 25}ms">
                            ${wBar}${rBar}
                        </div>
                    </div>
                    <span class="num">${human(s.total)}</span>
                </div>`;
            })
            .join('');
        h += `<div class="panel chart-card">
            <h3>Runtime by folder</h3>
            <p class="desc">Click a folder to jump to it.</p>
            <div class="legend">
                <span><i class="sw" style="background:var(--accent)"></i>Watched</span>
                <span><i class="sw" style="background:${remBg}"></i>Remaining</span>
            </div>
            <div class="sbars">${secBars}</div>
        </div>`;
    } else {
        h += topListCard(
            'Longest videos',
            [...vs].sort((a, b) => b.duration - a.duration).slice(0, 10)
        );
    }
    h += `</div>`;
    if (S.sections.length > 1) {
        const longCard = topListCard(
            'Longest videos',
            [...vs].sort((a, b) => b.duration - a.duration).slice(0, 8)
        );
        const shortCard = topListCard(
            'Shortest videos',
            [...vs].sort((a, b) => a.duration - b.duration).slice(0, 8)
        );
        h += `<div class="charts">${longCard}${shortCard}</div>`;
    }
    $('#stats-body').innerHTML = h;
};
