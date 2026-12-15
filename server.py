#!/usr/bin/env python3
"""
Lightweight local HTTP + SQLite3 server for Playlist Analyzer.
Zero external dependencies — uses Python standard library only.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import signal
import socket
import sqlite3
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import webbrowser
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

APP_ID = "playlist-analyzer"
DEFAULT_PORT = 8765
SCHEMA_VERSION = 1

BASE_DIR = Path(__file__).resolve().parent
DEFAULT_DB_PATH = BASE_DIR / "playlist_tracker.db"
INDEX_PATH = BASE_DIR / "index.html"


def now_ms() -> int:
    return int(time.time() * 1000)


def _atomic(fn):
    """
    Runs a TrackerDB write under the lock and rolls back on ANY exception, so a request that fails
    half-way (bad row in a batch, type error) never leaves partial writes on the shared connection
    for the next request's commit() to persist.
    """

    def wrapper(self: "TrackerDB", *args: Any, **kwargs: Any) -> Any:
        with self._lock:
            try:
                return fn(self, *args, **kwargs)
            except BaseException:
                try:
                    self._conn.rollback()
                except sqlite3.Error:
                    pass
                raise

    wrapper.__name__ = fn.__name__
    wrapper.__doc__ = fn.__doc__
    return wrapper


class TrackerDB:
    """
    Thread-safe SQLite repository storing all user data in a single `.db` file:
    app_settings, playlists, videos, bookmarks, and watch_sessions.
    """

    def __init__(self, db_path: Path) -> None:
        """Opens the SQLite file, enables thread-safe access via an RLock, and creates missing tables."""
        self.db_path = Path(db_path)
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        self._conn = sqlite3.connect(str(self.db_path), check_same_thread=False, timeout=15.0)
        self._conn.row_factory = sqlite3.Row
        self._init_schema()

    def _init_schema(self) -> None:
        with self._lock:
            cur = self._conn.cursor()
            # WAL mode lets reads and writes overlap smoothly without "database is locked" errors
            cur.execute("PRAGMA journal_mode=WAL")
            cur.execute("PRAGMA synchronous=NORMAL")
            # Enforce ON DELETE CASCADE so deleting a playlist removes its child rows cleanly
            cur.execute("PRAGMA foreign_keys=ON")
            cur.executescript(
                """
                CREATE TABLE IF NOT EXISTS app_settings (
                    key TEXT PRIMARY KEY,
                    value TEXT NOT NULL,
                    updated_at INTEGER NOT NULL
                );

                CREATE TABLE IF NOT EXISTS playlists (
                    id TEXT PRIMARY KEY,
                    root TEXT NOT NULL,
                    video_count INTEGER NOT NULL DEFAULT 0,
                    total_duration REAL NOT NULL DEFAULT 0,
                    total_size INTEGER NOT NULL DEFAULT 0,
                    sections_json TEXT NOT NULL DEFAULT '[]',
                    speed REAL,
                    plan_mins INTEGER,
                    plan_days_json TEXT,
                    plan_start TEXT,
                    plan_target TEXT,
                    notes TEXT NOT NULL DEFAULT '',
                    created_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL,
                    last_opened_at INTEGER NOT NULL
                );

                CREATE TABLE IF NOT EXISTS videos (
                    playlist_id TEXT NOT NULL,
                    path TEXT NOT NULL,
                    order_idx INTEGER NOT NULL DEFAULT 0,
                    section TEXT NOT NULL DEFAULT '',
                    name TEXT NOT NULL DEFAULT '',
                    title TEXT NOT NULL DEFAULT '',
                    ext TEXT NOT NULL DEFAULT '',
                    duration REAL NOT NULL DEFAULT 0,
                    width INTEGER NOT NULL DEFAULT 0,
                    height INTEGER NOT NULL DEFAULT 0,
                    size INTEGER NOT NULL DEFAULT 0,
                    uploader TEXT NOT NULL DEFAULT '',
                    upload_date TEXT NOT NULL DEFAULT '',
                    pl_index INTEGER NOT NULL DEFAULT 0,
                    has_info INTEGER NOT NULL DEFAULT 0,
                    dup_of INTEGER,
                    source TEXT NOT NULL DEFAULT 'video',
                    watched INTEGER NOT NULL DEFAULT 0,
                    watched_at INTEGER,
                    pos REAL NOT NULL DEFAULT 0,
                    max_pos REAL NOT NULL DEFAULT 0,
                    play_count INTEGER NOT NULL DEFAULT 0,
                    watch_seconds REAL NOT NULL DEFAULT 0,
                    custom_speed REAL,
                    starred INTEGER NOT NULL DEFAULT 0,
                    notes TEXT NOT NULL DEFAULT '',
                    last_played_at INTEGER,
                    updated_at INTEGER NOT NULL,
                    PRIMARY KEY (playlist_id, path),
                    FOREIGN KEY (playlist_id) REFERENCES playlists(id) ON DELETE CASCADE
                );

                CREATE INDEX IF NOT EXISTS idx_videos_playlist_order
                    ON videos (playlist_id, order_idx);

                CREATE TABLE IF NOT EXISTS bookmarks (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    playlist_id TEXT NOT NULL,
                    video_path TEXT NOT NULL,
                    time_sec REAL NOT NULL,
                    label TEXT NOT NULL DEFAULT '',
                    created_at INTEGER NOT NULL,
                    FOREIGN KEY (playlist_id) REFERENCES playlists(id) ON DELETE CASCADE
                );

                CREATE INDEX IF NOT EXISTS idx_bookmarks_lookup
                    ON bookmarks (playlist_id, video_path, time_sec);

                CREATE TABLE IF NOT EXISTS watch_sessions (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    playlist_id TEXT NOT NULL,
                    video_path TEXT NOT NULL,
                    video_title TEXT NOT NULL DEFAULT '',
                    started_at INTEGER NOT NULL,
                    ended_at INTEGER NOT NULL,
                    real_seconds REAL NOT NULL DEFAULT 0,
                    content_seconds REAL NOT NULL DEFAULT 0,
                    avg_speed REAL NOT NULL DEFAULT 1,
                    completed INTEGER NOT NULL DEFAULT 0,
                    date_iso TEXT NOT NULL
                );

                CREATE INDEX IF NOT EXISTS idx_sessions_date
                    ON watch_sessions (date_iso DESC, ended_at DESC);

                CREATE INDEX IF NOT EXISTS idx_sessions_playlist
                    ON watch_sessions (playlist_id, ended_at DESC);
                """
            )
            self._conn.commit()

    def close(self) -> None:
        with self._lock:
            self._conn.close()

    def file_size(self) -> int:
        try:
            total = self.db_path.stat().st_size if self.db_path.exists() else 0
            wal = Path(str(self.db_path) + "-wal")
            if wal.exists():
                total += wal.stat().st_size
            return total
        except OSError:
            return 0

    def get_settings(self) -> dict[str, Any]:
        with self._lock:
            rows = self._conn.execute("SELECT key, value FROM app_settings").fetchall()
        out: dict[str, Any] = {}
        for row in rows:
            try:
                out[row["key"]] = json.loads(row["value"])
            except Exception:
                out[row["key"]] = row["value"]
        return out

    @_atomic
    def put_settings(self, updates: dict[str, Any]) -> dict[str, Any]:
        ts = now_ms()
        with self._lock:
            for k, v in updates.items():
                self._conn.execute(
                    """
                    INSERT INTO app_settings (key, value, updated_at)
                    VALUES (?, ?, ?)
                    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
                    """,
                    (str(k), json.dumps(v), ts),
                )
            self._conn.commit()
        return self.get_settings()

    def list_playlists(self) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute(
                """
                SELECT
                    p.*,
                    COALESCE(v.vc, p.video_count) AS v_count,
                    COALESCE(v.wc, 0) AS watched_count,
                    COALESCE(v.ws, 0) AS watched_sec,
                    COALESCE(v.tot, p.total_duration) AS tot_dur,
                    COALESCE(v.watch_sec_sum, 0) AS logged_watch_sec,
                    COALESCE(v.notes_count, 0) AS notes_count,
                    COALESCE(v.starred_count, 0) AS starred_count,
                    COALESCE(v.custom_speed_count, 0) AS custom_speed_count,
                    COALESCE(s.sess_count, 0) AS session_count,
                    COALESCE(s.real_sum, 0) AS real_watch_sec,
                    COALESCE(b.bm_count, 0) AS bookmark_count
                FROM playlists p
                LEFT JOIN (
                    SELECT
                        playlist_id,
                        COUNT(*) AS vc,
                        SUM(CASE WHEN watched = 1 THEN 1 ELSE 0 END) AS wc,
                        SUM(CASE WHEN watched = 1 THEN duration ELSE 0 END) AS ws,
                        SUM(duration) AS tot,
                        SUM(watch_seconds) AS watch_sec_sum,
                        SUM(CASE WHEN TRIM(notes) != '' THEN 1 ELSE 0 END) AS notes_count,
                        SUM(CASE WHEN starred = 1 THEN 1 ELSE 0 END) AS starred_count,
                        SUM(CASE WHEN custom_speed IS NOT NULL THEN 1 ELSE 0 END) AS custom_speed_count
                    FROM videos
                    WHERE order_idx >= 0
                    GROUP BY playlist_id
                ) v ON v.playlist_id = p.id
                LEFT JOIN (
                    SELECT playlist_id, COUNT(*) AS sess_count, SUM(real_seconds) AS real_sum
                    FROM watch_sessions
                    GROUP BY playlist_id
                ) s ON s.playlist_id = p.id
                LEFT JOIN (
                    SELECT playlist_id, COUNT(*) AS bm_count
                    FROM bookmarks
                    GROUP BY playlist_id
                ) b ON b.playlist_id = p.id
                ORDER BY p.last_opened_at DESC, p.updated_at DESC
                """
            ).fetchall()
        return [self._playlist_summary_row(r) for r in rows]

    @staticmethod
    def _playlist_summary_row(r: sqlite3.Row) -> dict[str, Any]:
        return {
            "id": r["id"],
            "root": r["root"],
            "videoCount": r["v_count"],
            "watchedCount": r["watched_count"],
            "watchedSec": float(r["watched_sec"] or 0),
            "totalDuration": float(r["tot_dur"] or 0),
            "totalSize": int(r["total_size"] or 0),
            "sections": json.loads(r["sections_json"] or "[]"),
            "speed": r["speed"],
            "planMins": r["plan_mins"],
            "planDays": json.loads(r["plan_days_json"]) if r["plan_days_json"] else None,
            "planStart": r["plan_start"],
            "planTarget": r["plan_target"],
            "notes": r["notes"] or "",
            "notesCount": int(r["notes_count"] or 0),
            "starredCount": int(r["starred_count"] or 0),
            "customSpeedCount": int(r["custom_speed_count"] or 0),
            "bookmarkCount": int(r["bookmark_count"] or 0),
            "sessionCount": int(r["session_count"] or 0),
            "realWatchSec": float(r["real_watch_sec"] or 0),
            "createdAt": r["created_at"],
            "updatedAt": r["updated_at"],
            "lastOpenedAt": r["last_opened_at"],
        }

    @staticmethod
    def _video_row(r: sqlite3.Row) -> dict[str, Any]:
        return {
            "playlistId": r["playlist_id"],
            "path": r["path"],
            "order": r["order_idx"],
            "section": r["section"],
            "name": r["name"],
            "title": r["title"],
            "ext": r["ext"],
            "duration": float(r["duration"] or 0),
            "width": int(r["width"] or 0),
            "height": int(r["height"] or 0),
            "size": int(r["size"] or 0),
            "uploader": r["uploader"],
            "date": r["upload_date"],
            "plIndex": int(r["pl_index"] or 0),
            "hasInfo": bool(r["has_info"]),
            "dupOf": r["dup_of"],
            "source": r["source"],
            "watched": bool(r["watched"]),
            "watchedAt": r["watched_at"],
            "pos": float(r["pos"] or 0),
            "maxPos": float(r["max_pos"] or 0),
            "playCount": int(r["play_count"] or 0),
            "watchSeconds": float(r["watch_seconds"] or 0),
            "customSpeed": r["custom_speed"],
            "starred": bool(r["starred"]),
            "notes": r["notes"] or "",
            "lastPlayedAt": r["last_played_at"],
            "updatedAt": r["updated_at"],
        }

    @staticmethod
    def _bookmark_row(r: sqlite3.Row) -> dict[str, Any]:
        return {
            "id": r["id"],
            "playlistId": r["playlist_id"],
            "videoPath": r["video_path"],
            "timeSec": float(r["time_sec"] or 0),
            "label": r["label"] or "",
            "createdAt": r["created_at"],
        }

    @staticmethod
    def _session_row(r: sqlite3.Row) -> dict[str, Any]:
        return {
            "id": r["id"],
            "playlistId": r["playlist_id"],
            "videoPath": r["video_path"],
            "videoTitle": r["video_title"] or "",
            "startedAt": r["started_at"],
            "endedAt": r["ended_at"],
            "realSeconds": float(r["real_seconds"] or 0),
            "contentSeconds": float(r["content_seconds"] or 0),
            "avgSpeed": float(r["avg_speed"] or 1),
            "completed": bool(r["completed"]),
            "dateIso": r["date_iso"],
        }

    def get_playlist(self, playlist_id: str) -> dict[str, Any] | None:
        with self._lock:
            prow = self._conn.execute("SELECT * FROM playlists WHERE id = ?", (playlist_id,)).fetchone()
            if not prow:
                return None
            # order_idx < 0 marks a "detached" row: its file was missing at the last scan but it holds
            # user progress, so it is kept (and restored if the file comes back) yet hidden from the UI.
            vrows = self._conn.execute(
                "SELECT * FROM videos WHERE playlist_id = ? AND order_idx >= 0 ORDER BY order_idx ASC",
                (playlist_id,),
            ).fetchall()
            brows = self._conn.execute(
                "SELECT * FROM bookmarks WHERE playlist_id = ? ORDER BY video_path ASC, time_sec ASC",
                (playlist_id,),
            ).fetchall()
            srows = self._conn.execute(
                "SELECT * FROM watch_sessions WHERE playlist_id = ? ORDER BY ended_at DESC LIMIT 200",
                (playlist_id,),
            ).fetchall()
        playlist = {
            "id": prow["id"],
            "root": prow["root"],
            "videoCount": prow["video_count"],
            "totalDuration": float(prow["total_duration"] or 0),
            "totalSize": int(prow["total_size"] or 0),
            "sections": json.loads(prow["sections_json"] or "[]"),
            "speed": prow["speed"],
            "planMins": prow["plan_mins"],
            "planDays": json.loads(prow["plan_days_json"]) if prow["plan_days_json"] else None,
            "planStart": prow["plan_start"],
            "planTarget": prow["plan_target"],
            "notes": prow["notes"] or "",
            "createdAt": prow["created_at"],
            "updatedAt": prow["updated_at"],
            "lastOpenedAt": prow["last_opened_at"],
        }
        return {
            "playlist": playlist,
            "videos": [self._video_row(r) for r in vrows],
            "bookmarks": [self._bookmark_row(r) for r in brows],
            "sessions": [self._session_row(r) for r in srows],
        }

    @_atomic
    def upsert_playlist(self, payload: dict[str, Any]) -> dict[str, Any]:
        if not isinstance(payload, dict):
            raise ValueError("Payload must be a JSON object")
        pid = str(payload.get("id") or payload.get("root") or "").strip()
        if not pid:
            raise ValueError("Playlist id is required")
        root = str(payload.get("root") or pid)
        videos = payload.get("videos") or []
        if not isinstance(videos, list):
            raise ValueError("videos must be a list")
        sections = payload.get("sections") or []
        ts = now_ms()
        total_dur = float(sum(float(v.get("duration") or 0) for v in videos))
        total_size = int(sum(int(v.get("size") or 0) for v in videos))

        with self._lock:
            existing = self._conn.execute(
                "SELECT id, created_at FROM playlists WHERE id = ?",
                (pid,),
            ).fetchone()
            created_at = existing["created_at"] if existing else ts
            self._conn.execute(
                """
                INSERT INTO playlists (
                    id, root, video_count, total_duration, total_size, sections_json,
                    speed, plan_mins, plan_days_json, plan_start, plan_target, notes,
                    created_at, updated_at, last_opened_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET
                    root = excluded.root,
                    video_count = excluded.video_count,
                    total_duration = excluded.total_duration,
                    total_size = excluded.total_size,
                    sections_json = excluded.sections_json,
                    updated_at = excluded.updated_at,
                    last_opened_at = excluded.last_opened_at
                """,
                (
                    pid,
                    root,
                    len(videos),
                    total_dur,
                    total_size,
                    json.dumps(sections),
                    payload.get("speed"),
                    payload.get("planMins"),
                    json.dumps(payload["planDays"]) if payload.get("planDays") is not None else None,
                    payload.get("planStart"),
                    payload.get("planTarget"),
                    str(payload.get("notes") or ""),
                    created_at,
                    ts,
                    ts,
                ),
            )

            # Fetch existing tracked progress so re-analyzing preserves watched, pos, speeds, notes, counts
            prev_rows = self._conn.execute(
                "SELECT * FROM videos WHERE playlist_id = ?", (pid,)
            ).fetchall()
            prev_map = {r["path"]: r for r in prev_rows}

            new_paths = []
            for idx, v in enumerate(videos):
                path = str(v["path"])
                new_paths.append(path)
                prev = prev_map.get(path)
                watched = (
                    int(bool(v["watched"]))
                    if "watched" in v
                    else (prev["watched"] if prev else 0)
                )
                watched_at = (
                    v.get("watchedAt")
                    if "watchedAt" in v
                    else (prev["watched_at"] if prev else None)
                )
                pos = float(v["pos"]) if "pos" in v else (float(prev["pos"]) if prev else 0.0)
                max_pos = max(
                    float(v.get("maxPos") or 0),
                    float(prev["max_pos"]) if prev else 0.0,
                    pos,
                )
                play_count = (
                    int(v["playCount"])
                    if "playCount" in v
                    else (int(prev["play_count"]) if prev else 0)
                )
                watch_seconds = (
                    float(v["watchSeconds"])
                    if "watchSeconds" in v
                    else (float(prev["watch_seconds"]) if prev else 0.0)
                )
                custom_speed = (
                    v["customSpeed"]
                    if "customSpeed" in v
                    else (prev["custom_speed"] if prev else None)
                )
                starred = (
                    int(bool(v["starred"]))
                    if "starred" in v
                    else (prev["starred"] if prev else 0)
                )
                notes = str(v["notes"]) if "notes" in v else (prev["notes"] if prev else "")
                last_played_at = (
                    v.get("lastPlayedAt")
                    if "lastPlayedAt" in v
                    else (prev["last_played_at"] if prev else None)
                )

                self._conn.execute(
                    """
                    INSERT INTO videos (
                        playlist_id, path, order_idx, section, name, title, ext,
                        duration, width, height, size, uploader, upload_date, pl_index,
                        has_info, dup_of, source,
                        watched, watched_at, pos, max_pos, play_count, watch_seconds,
                        custom_speed, starred, notes, last_played_at, updated_at
                    ) VALUES (
                        ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
                        ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
                    )
                    ON CONFLICT(playlist_id, path) DO UPDATE SET
                        order_idx = excluded.order_idx,
                        section = excluded.section,
                        name = excluded.name,
                        title = excluded.title,
                        ext = excluded.ext,
                        duration = excluded.duration,
                        width = excluded.width,
                        height = excluded.height,
                        size = excluded.size,
                        uploader = excluded.uploader,
                        upload_date = excluded.upload_date,
                        pl_index = excluded.pl_index,
                        has_info = excluded.has_info,
                        dup_of = excluded.dup_of,
                        source = excluded.source,
                        watched = excluded.watched,
                        watched_at = excluded.watched_at,
                        pos = excluded.pos,
                        max_pos = excluded.max_pos,
                        play_count = excluded.play_count,
                        watch_seconds = excluded.watch_seconds,
                        custom_speed = excluded.custom_speed,
                        starred = excluded.starred,
                        notes = excluded.notes,
                        last_played_at = excluded.last_played_at,
                        updated_at = excluded.updated_at
                    """,
                    (
                        pid,
                        path,
                        int(v.get("order") or idx + 1),
                        str(v.get("section") or ""),
                        str(v.get("name") or ""),
                        str(v.get("title") or ""),
                        str(v.get("ext") or ""),
                        float(v.get("duration") or 0),
                        int(v.get("width") or 0),
                        int(v.get("height") or 0),
                        int(v.get("size") or 0),
                        str(v.get("uploader") or ""),
                        str(v.get("date") or ""),
                        int(v.get("plIndex") or 0),
                        1 if v.get("hasInfo") else 0,
                        v.get("dupOf"),
                        str(v.get("source") or "video"),
                        watched,
                        watched_at,
                        pos,
                        max_pos,
                        play_count,
                        watch_seconds,
                        custom_speed,
                        starred,
                        notes,
                        last_played_at,
                        ts,
                    ),
                )

            # Files missing from this scan: rows without user data are pruned; rows WITH progress, notes,
            # stars or pinned speeds are detached (order_idx = -1) instead, so a renamed/moved/unreadable
            # file never silently destroys the user's history and gets it back if it reappears.
            stale_paths = set(prev_map.keys()) - set(new_paths)
            if stale_paths:

                def has_user_data(r: sqlite3.Row) -> bool:
                    return bool(
                        r["watched"]
                        or (r["notes"] or "").strip()
                        or r["starred"]
                        or r["custom_speed"] is not None
                        or (r["pos"] or 0) > 0
                        or (r["max_pos"] or 0) > 0
                        or (r["play_count"] or 0) > 0
                        or (r["watch_seconds"] or 0) > 0
                    )

                detach = [p for p in stale_paths if has_user_data(prev_map[p])]
                drop = [p for p in stale_paths if not has_user_data(prev_map[p])]
                if detach:
                    self._conn.executemany(
                        "UPDATE videos SET order_idx = -1, updated_at = ? WHERE playlist_id = ? AND path = ?",
                        [(ts, pid, p) for p in detach],
                    )
                if drop:
                    self._conn.executemany(
                        "DELETE FROM videos WHERE playlist_id = ? AND path = ?",
                        [(pid, p) for p in drop],
                    )
            self._conn.commit()
        return self.get_playlist(pid) or {}

    @_atomic
    def patch_playlist(self, payload: dict[str, Any]) -> dict[str, Any] | None:
        pid = str(payload.get("id") or "").strip()
        if not pid:
            raise ValueError("Playlist id is required")
        field_map = {
            "root": "root",
            "speed": "speed",
            "planMins": "plan_mins",
            "planStart": "plan_start",
            "planTarget": "plan_target",
            "notes": "notes",
            "lastOpenedAt": "last_opened_at",
        }
        sets = ["updated_at = ?"]
        vals: list[Any] = [now_ms()]
        for js_key, col in field_map.items():
            if js_key in payload:
                sets.append(f"{col} = ?")
                vals.append(payload[js_key])
        if "planDays" in payload:
            sets.append("plan_days_json = ?")
            vals.append(json.dumps(payload["planDays"]) if payload["planDays"] is not None else None)
        vals.append(pid)
        with self._lock:
            cur = self._conn.execute(f"UPDATE playlists SET {', '.join(sets)} WHERE id = ?", vals)
            self._conn.commit()
            if cur.rowcount == 0:
                return None
        return self.get_playlist(pid)

    @_atomic
    def delete_playlist(self, playlist_id: str, include_sessions: bool = False) -> bool:
        with self._lock:
            cur = self._conn.execute("DELETE FROM playlists WHERE id = ?", (playlist_id,))
            if include_sessions:
                self._conn.execute("DELETE FROM watch_sessions WHERE playlist_id = ?", (playlist_id,))
            self._conn.commit()
            return cur.rowcount > 0

    @_atomic
    def reset_playlist(self, playlist_id: str) -> None:
        ts = now_ms()
        with self._lock:
            self._conn.execute(
                """
                UPDATE videos
                SET watched = 0, watched_at = NULL, pos = 0, max_pos = 0, updated_at = ?
                WHERE playlist_id = ?
                """,
                (ts, playlist_id),
            )
            self._conn.execute("UPDATE playlists SET updated_at = ? WHERE id = ?", (ts, playlist_id))
            self._conn.commit()

    @_atomic
    def patch_videos(self, playlist_id: str, updates: list[dict[str, Any]]) -> int:
        if not updates:
            return 0
        ts = now_ms()
        changed = 0
        with self._lock:
            for item in updates:
                path = item.get("path")
                if not path:
                    continue
                sets = ["updated_at = ?"]
                vals: list[Any] = [ts]
                if "watched" in item:
                    w = 1 if item["watched"] else 0
                    sets.append("watched = ?")
                    vals.append(w)
                    sets.append("watched_at = ?")
                    vals.append(
                        item.get("watchedAt")
                        if item.get("watchedAt") is not None
                        else (ts if w else None)
                    )
                max_pos_val: float | None = None
                if "pos" in item:
                    pos = float(item["pos"] or 0)
                    sets.append("pos = ?")
                    vals.append(pos)
                    max_pos_val = pos
                if "maxPos" in item:
                    mp = float(item["maxPos"] or 0)
                    max_pos_val = mp if max_pos_val is None else max(max_pos_val, mp)
                if max_pos_val is not None:
                    sets.append("max_pos = MAX(max_pos, ?)")
                    vals.append(max_pos_val)
                if "customSpeed" in item:
                    sets.append("custom_speed = ?")
                    vals.append(item["customSpeed"])
                if "starred" in item:
                    sets.append("starred = ?")
                    vals.append(1 if item["starred"] else 0)
                if "notes" in item:
                    sets.append("notes = ?")
                    vals.append(str(item["notes"] or ""))
                if "playCountDelta" in item:
                    sets.append("play_count = play_count + ?")
                    vals.append(int(item["playCountDelta"] or 0))
                if "watchSecondsDelta" in item:
                    sets.append("watch_seconds = watch_seconds + ?")
                    vals.append(float(item["watchSecondsDelta"] or 0))
                if "lastPlayedAt" in item:
                    sets.append("last_played_at = ?")
                    vals.append(item["lastPlayedAt"])
                vals.extend([playlist_id, path])
                cur = self._conn.execute(
                    f"UPDATE videos SET {', '.join(sets)} WHERE playlist_id = ? AND path = ?",
                    vals,
                )
                changed += cur.rowcount
            touch_playlist = any(
                k in item
                for item in updates
                for k in ("watched", "customSpeed", "starred", "notes", "watchSecondsDelta")
            )
            if changed and touch_playlist:
                self._conn.execute("UPDATE playlists SET updated_at = ? WHERE id = ?", (ts, playlist_id))
            self._conn.commit()
        return changed

    @_atomic
    def add_bookmark(self, payload: dict[str, Any]) -> dict[str, Any]:
        pid = str(payload["playlistId"])
        vpath = str(payload["videoPath"])
        time_sec = float(payload["timeSec"])
        label = str(payload.get("label") or "").strip()
        ts = now_ms()
        with self._lock:
            cur = self._conn.execute(
                """
                INSERT INTO bookmarks (playlist_id, video_path, time_sec, label, created_at)
                VALUES (?, ?, ?, ?, ?)
                """,
                (pid, vpath, time_sec, label, ts),
            )
            self._conn.commit()
            row = self._conn.execute("SELECT * FROM bookmarks WHERE id = ?", (cur.lastrowid,)).fetchone()
        return self._bookmark_row(row)

    @_atomic
    def delete_bookmark(self, bookmark_id: int) -> bool:
        with self._lock:
            cur = self._conn.execute("DELETE FROM bookmarks WHERE id = ?", (bookmark_id,))
            self._conn.commit()
            return cur.rowcount > 0

    @_atomic
    def add_session(self, payload: dict[str, Any]) -> dict[str, Any]:
        pid = str(payload["playlistId"])
        vpath = str(payload["videoPath"])
        vtitle = str(payload.get("videoTitle") or "")
        ended_at = int(payload.get("endedAt") or now_ms())
        real_sec = max(0.0, float(payload.get("realSeconds") or 0))
        content_sec = max(0.0, float(payload.get("contentSeconds") or 0))
        started_at = int(payload.get("startedAt") or max(0, ended_at - int(real_sec * 1000)))
        avg_speed = float(payload.get("avgSpeed") or 1.0)
        completed = 1 if payload.get("completed") else 0
        date_iso = str(payload.get("dateIso") or time.strftime("%Y-%m-%d", time.localtime(ended_at / 1000)))

        with self._lock:
            cur = self._conn.execute(
                """
                INSERT INTO watch_sessions (
                    playlist_id, video_path, video_title, started_at, ended_at,
                    real_seconds, content_seconds, avg_speed, completed, date_iso
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    pid, vpath, vtitle, started_at, ended_at,
                    real_sec, content_sec, avg_speed, completed, date_iso,
                ),
            )
            self._conn.execute(
                """
                UPDATE videos
                SET watch_seconds = watch_seconds + ?,
                    last_played_at = MAX(COALESCE(last_played_at, 0), ?),
                    updated_at = ?
                WHERE playlist_id = ? AND path = ?
                """,
                (content_sec, ended_at, now_ms(), pid, vpath),
            )
            self._conn.commit()
            row = self._conn.execute("SELECT * FROM watch_sessions WHERE id = ?", (cur.lastrowid,)).fetchone()
        return self._session_row(row)

    def list_sessions(self, playlist_id: str | None = None, limit: int = 200) -> list[dict[str, Any]]:
        limit = max(1, min(1000, int(limit)))
        with self._lock:
            if playlist_id:
                rows = self._conn.execute(
                    "SELECT * FROM watch_sessions WHERE playlist_id = ? ORDER BY ended_at DESC LIMIT ?",
                    (playlist_id, limit),
                ).fetchall()
            else:
                rows = self._conn.execute(
                    "SELECT * FROM watch_sessions ORDER BY ended_at DESC LIMIT ?",
                    (limit,),
                ).fetchall()
        return [self._session_row(r) for r in rows]

    @_atomic
    def delete_session(self, session_id: int) -> bool:
        with self._lock:
            row = self._conn.execute(
                "SELECT playlist_id, video_path, content_seconds FROM watch_sessions WHERE id = ?",
                (session_id,),
            ).fetchone()
            if not row:
                return False
            cur = self._conn.execute("DELETE FROM watch_sessions WHERE id = ?", (session_id,))
            if cur.rowcount > 0:
                self._conn.execute(
                    """
                    UPDATE videos
                    SET watch_seconds = MAX(0, watch_seconds - ?), updated_at = ?
                    WHERE playlist_id = ? AND path = ?
                    """,
                    (float(row["content_seconds"] or 0), now_ms(), row["playlist_id"], row["video_path"]),
                )
            self._conn.commit()
            return cur.rowcount > 0

    def get_db_stats(self) -> dict[str, Any]:
        with self._lock:
            counts = {
                "settings": self._conn.execute("SELECT COUNT(*) FROM app_settings").fetchone()[0],
                "playlists": self._conn.execute("SELECT COUNT(*) FROM playlists").fetchone()[0],
                "videos": self._conn.execute("SELECT COUNT(*) FROM videos").fetchone()[0],
                "watchedVideos": self._conn.execute(
                    "SELECT COUNT(*) FROM videos WHERE watched = 1"
                ).fetchone()[0],
                "bookmarks": self._conn.execute("SELECT COUNT(*) FROM bookmarks").fetchone()[0],
                "sessions": self._conn.execute("SELECT COUNT(*) FROM watch_sessions").fetchone()[0],
            }
            sums = self._conn.execute(
                """
                SELECT
                    COALESCE(SUM(real_seconds), 0) AS total_real,
                    COALESCE(SUM(content_seconds), 0) AS total_content
                FROM watch_sessions
                """
            ).fetchone()
            daily_rows = self._conn.execute(
                """
                SELECT
                    date_iso,
                    SUM(real_seconds) AS real_seconds,
                    SUM(content_seconds) AS content_seconds,
                    COUNT(*) AS sessions,
                    SUM(completed) AS completed
                FROM watch_sessions
                GROUP BY date_iso
                ORDER BY date_iso DESC
                LIMIT 120
                """
            ).fetchall()
        return {
            "engine": "sqlite",
            "sqliteVersion": sqlite3.sqlite_version,
            "dbPath": str(self.db_path),
            "dbSizeBytes": self.file_size(),
            "counts": counts,
            "totalRealSeconds": float(sums["total_real"] or 0),
            "totalContentSeconds": float(sums["total_content"] or 0),
            "dailyActivity": [
                {
                    "dateIso": r["date_iso"],
                    "realSeconds": float(r["real_seconds"] or 0),
                    "contentSeconds": float(r["content_seconds"] or 0),
                    "sessions": int(r["sessions"] or 0),
                    "completed": int(r["completed"] or 0),
                }
                for r in daily_rows
            ],
        }

    def export_all(self) -> dict[str, Any]:
        with self._lock:
            settings = self.get_settings()
            playlists = [
                {
                    "id": r["id"],
                    "root": r["root"],
                    "videoCount": r["video_count"],
                    "totalDuration": float(r["total_duration"] or 0),
                    "totalSize": int(r["total_size"] or 0),
                    "sections": json.loads(r["sections_json"] or "[]"),
                    "speed": r["speed"],
                    "planMins": r["plan_mins"],
                    "planDays": json.loads(r["plan_days_json"]) if r["plan_days_json"] else None,
                    "planStart": r["plan_start"],
                    "planTarget": r["plan_target"],
                    "notes": r["notes"] or "",
                    "createdAt": r["created_at"],
                    "updatedAt": r["updated_at"],
                    "lastOpenedAt": r["last_opened_at"],
                }
                for r in self._conn.execute("SELECT * FROM playlists ORDER BY last_opened_at DESC").fetchall()
            ]
            videos = [
                self._video_row(r)
                for r in self._conn.execute(
                    "SELECT * FROM videos ORDER BY playlist_id, order_idx"
                ).fetchall()
            ]
            bookmarks = [
                self._bookmark_row(r)
                for r in self._conn.execute("SELECT * FROM bookmarks ORDER BY id").fetchall()
            ]
            sessions = [
                self._session_row(r)
                for r in self._conn.execute("SELECT * FROM watch_sessions ORDER BY id").fetchall()
            ]
        return {
            "app": APP_ID,
            "kind": "full-db",
            "schemaVersion": SCHEMA_VERSION,
            "exportedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            "settings": settings,
            "playlists": playlists,
            "videos": videos,
            "bookmarks": bookmarks,
            "watchSessions": sessions,
        }

    def import_all(self, data: dict[str, Any], merge: bool = True) -> dict[str, int]:
        if not isinstance(data, dict):
            raise ValueError("Import payload must be a JSON object")
        ts = now_ms()
        imported = {"playlists": 0, "videos": 0, "bookmarks": 0, "sessions": 0}
        with self._lock:
            try:
                if not merge:
                    self._conn.execute("DELETE FROM bookmarks")
                    self._conn.execute("DELETE FROM watch_sessions")
                    self._conn.execute("DELETE FROM videos")
                    self._conn.execute("DELETE FROM playlists")
                if isinstance(data.get("settings"), dict):
                    for k, v in data["settings"].items():
                        self._conn.execute(
                            """
                            INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)
                            ON CONFLICT(key) DO UPDATE SET
                                value = excluded.value,
                                updated_at = excluded.updated_at
                            """,
                            (str(k), json.dumps(v), ts),
                        )
                for p in data.get("playlists") or []:
                    pid = str(p.get("id") or p.get("root") or "").strip()
                    if not pid:
                        continue
                    self._conn.execute(
                        """
                        INSERT INTO playlists (
                            id, root, video_count, total_duration, total_size, sections_json,
                            speed, plan_mins, plan_days_json, plan_start, plan_target, notes,
                            created_at, updated_at, last_opened_at
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        ON CONFLICT(id) DO UPDATE SET
                            root = excluded.root,
                            video_count = MAX(playlists.video_count, excluded.video_count),
                            total_duration = MAX(playlists.total_duration, excluded.total_duration),
                            total_size = MAX(playlists.total_size, excluded.total_size),
                            sections_json = CASE
                                WHEN excluded.sections_json != '[]' THEN excluded.sections_json
                                ELSE playlists.sections_json
                            END,
                            speed = COALESCE(excluded.speed, playlists.speed),
                            plan_mins = COALESCE(excluded.plan_mins, playlists.plan_mins),
                            plan_days_json = COALESCE(excluded.plan_days_json, playlists.plan_days_json),
                            plan_start = COALESCE(excluded.plan_start, playlists.plan_start),
                            plan_target = COALESCE(excluded.plan_target, playlists.plan_target),
                            notes = CASE
                                WHEN excluded.notes != '' THEN excluded.notes
                                ELSE playlists.notes
                            END,
                            updated_at = excluded.updated_at,
                            last_opened_at = MAX(playlists.last_opened_at, excluded.last_opened_at)
                        """,
                        (
                            pid,
                            str(p.get("root") or pid),
                            int(p.get("videoCount") or 0),
                            float(p.get("totalDuration") or 0),
                            int(p.get("totalSize") or 0),
                            json.dumps(p.get("sections") or []),
                            float(p["speed"]) if p.get("speed") is not None else None,
                            int(p["planMins"]) if p.get("planMins") is not None else None,
                            json.dumps(p["planDays"]) if p.get("planDays") is not None else None,
                            p.get("planStart"),
                            p.get("planTarget"),
                            str(p.get("notes") or ""),
                            int(p.get("createdAt") or ts),
                            ts,
                            int(p.get("lastOpenedAt") or ts),
                        ),
                    )
                    imported["playlists"] += 1

                for v in data.get("videos") or []:
                    pid = str(v.get("playlistId") or "").strip()
                    path = str(v.get("path") or "").strip()
                    if not pid or not path:
                        continue
                    dup_of = int(v["dupOf"]) if v.get("dupOf") not in (None, "") else None
                    cspeed = float(v["customSpeed"]) if v.get("customSpeed") not in (None, "") else None
                    self._conn.execute(
                        """
                        INSERT INTO videos (
                            playlist_id, path, order_idx, section, name, title, ext,
                            duration, width, height, size, uploader, upload_date, pl_index,
                            has_info, dup_of, source,
                            watched, watched_at, pos, max_pos, play_count, watch_seconds,
                            custom_speed, starred, notes, last_played_at, updated_at
                        ) VALUES (
                            ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
                            ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
                        )
                        ON CONFLICT(playlist_id, path) DO UPDATE SET
                            watched = MAX(videos.watched, excluded.watched),
                            watched_at = COALESCE(videos.watched_at, excluded.watched_at),
                            pos = CASE WHEN excluded.pos > 0 THEN excluded.pos ELSE videos.pos END,
                            max_pos = MAX(videos.max_pos, excluded.max_pos),
                            play_count = MAX(videos.play_count, excluded.play_count),
                            watch_seconds = MAX(videos.watch_seconds, excluded.watch_seconds),
                            custom_speed = COALESCE(excluded.custom_speed, videos.custom_speed),
                            starred = MAX(videos.starred, excluded.starred),
                            notes = CASE WHEN excluded.notes != '' THEN excluded.notes ELSE videos.notes END,
                            last_played_at = NULLIF(
                                MAX(COALESCE(videos.last_played_at, 0), COALESCE(excluded.last_played_at, 0)),
                                0
                            ),
                            updated_at = excluded.updated_at
                        """,
                        (
                            pid,
                            path,
                            int(v.get("order") or 0),
                            str(v.get("section") or ""),
                            str(v.get("name") or ""),
                            str(v.get("title") or ""),
                            str(v.get("ext") or ""),
                            float(v.get("duration") or 0),
                            int(v.get("width") or 0),
                            int(v.get("height") or 0),
                            int(v.get("size") or 0),
                            str(v.get("uploader") or ""),
                            str(v.get("date") or ""),
                            int(v.get("plIndex") or 0),
                            1 if v.get("hasInfo") else 0,
                            dup_of,
                            str(v.get("source") or "video"),
                            1 if v.get("watched") else 0,
                            int(v["watchedAt"]) if v.get("watchedAt") is not None else None,
                            float(v.get("pos") or 0),
                            float(v.get("maxPos") or 0),
                            int(v.get("playCount") or 0),
                            float(v.get("watchSeconds") or 0),
                            cspeed,
                            1 if v.get("starred") else 0,
                            str(v.get("notes") or ""),
                            int(v["lastPlayedAt"]) if v.get("lastPlayedAt") is not None else None,
                            ts,
                        ),
                    )
                    imported["videos"] += 1

                for b in data.get("bookmarks") or []:
                    pid = str(b.get("playlistId") or "").strip()
                    vpath = str(b.get("videoPath") or "").strip()
                    if not pid or not vpath:
                        continue
                    tsec = float(b.get("timeSec") or 0)
                    lbl = str(b.get("label") or "")
                    dup = self._conn.execute(
                        """
                        SELECT id FROM bookmarks
                        WHERE playlist_id = ? AND video_path = ? AND ABS(time_sec - ?) < 0.5 AND label = ?
                        """,
                        (pid, vpath, tsec, lbl),
                    ).fetchone()
                    if not dup:
                        self._conn.execute(
                            """
                            INSERT INTO bookmarks (playlist_id, video_path, time_sec, label, created_at)
                            VALUES (?, ?, ?, ?, ?)
                            """,
                            (pid, vpath, tsec, lbl, int(b.get("createdAt") or ts)),
                        )
                        imported["bookmarks"] += 1

                for s in data.get("watchSessions") or []:
                    pid = str(s.get("playlistId") or "").strip()
                    vpath = str(s.get("videoPath") or "").strip()
                    if not pid or not vpath:
                        continue
                    started = int(s.get("startedAt") or 0)
                    ended = int(s.get("endedAt") or 0)
                    date_iso = str(
                        s.get("dateIso")
                        or (time.strftime("%Y-%m-%d", time.localtime(ended / 1000)) if ended else "")
                    )
                    dup = self._conn.execute(
                        """
                        SELECT id FROM watch_sessions
                        WHERE playlist_id = ? AND video_path = ? AND started_at = ? AND ended_at = ?
                        """,
                        (pid, vpath, started, ended),
                    ).fetchone()
                    if not dup:
                        self._conn.execute(
                            """
                            INSERT INTO watch_sessions (
                                playlist_id, video_path, video_title, started_at, ended_at,
                                real_seconds, content_seconds, avg_speed, completed, date_iso
                            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                            """,
                            (
                                pid,
                                vpath,
                                str(s.get("videoTitle") or ""),
                                started,
                                ended,
                                float(s.get("realSeconds") or 0),
                                float(s.get("contentSeconds") or 0),
                                float(s.get("avgSpeed") or 1),
                                1 if s.get("completed") else 0,
                                date_iso,
                            ),
                        )
                        imported["sessions"] += 1
                self._conn.commit()
            except Exception:
                self._conn.rollback()
                raise
        return imported

    def backup_bytes(self) -> bytes:
        fd, tmp_name = tempfile.mkstemp(suffix=".db")
        os.close(fd)
        try:
            with self._lock:
                dst = sqlite3.connect(tmp_name)
                try:
                    self._conn.backup(dst)
                finally:
                    dst.close()
            return Path(tmp_name).read_bytes()
        finally:
            try:
                os.unlink(tmp_name)
            except OSError:
                pass

    def vacuum(self) -> int:
        with self._lock:
            self._conn.execute("VACUUM")
            self._conn.commit()
        return self.file_size()

    @_atomic
    def clear_all(self) -> None:
        with self._lock:
            self._conn.executescript(
                """
                DELETE FROM bookmarks;
                DELETE FROM watch_sessions;
                DELETE FROM videos;
                DELETE FROM playlists;
                DELETE FROM app_settings;
                """
            )
            self._conn.commit()


def make_handler(db: TrackerDB, index_path: Path):
    LOCAL_HOSTS = {"127.0.0.1", "localhost", "::1", "[::1]"}
    MAX_JSON_BYTES = 64 * 1024 * 1024
    STATIC_ASSET_RE = re.compile(r"^/(css|js|svg|jpg|png)/([A-Za-z0-9][A-Za-z0-9._-]*)\.(css|js|svg|jpg|png)$")
    STATIC_MIME = {
        "css": "text/css; charset=utf-8",
        "js": "application/javascript; charset=utf-8",
        "svg": "image/svg+xml",
        "jpg": "image/jpeg",
        "png": "image/png",
    }
    ROOT_STATIC_FILES = {
        "/site.webmanifest": "application/manifest+json; charset=utf-8",
        "/robots.txt": "text/plain; charset=utf-8",
        "/sitemap.xml": "application/xml; charset=utf-8",
        "/llms.txt": "text/plain; charset=utf-8",
    }
    static_root = index_path.parent.resolve()

    def _host_only(val: str) -> str:
        val = (val or "").strip().lower()
        if val.startswith("["):
            end = val.find("]")
            return val[: end + 1] if end != -1 else val
        return val.split(":", 1)[0]

    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, format: str, *args: Any) -> None:
            # Keep terminal output quiet unless debugging
            pass

        def _check_local_request(self, mutating: bool = False) -> bool:
            """
            Blocks untrusted external websites from talking to this local server:
            checks the Host header on all requests and Origin/Referer + custom header on writes.
            """
            host = _host_only(self.headers.get("Host") or "")
            if host and host not in LOCAL_HOSTS:
                self._send_json(HTTPStatus.FORBIDDEN, {"error": "Forbidden host"})
                return False
            if mutating:
                own_port = self.server.server_address[1]
                for hdr in ("Origin", "Referer"):
                    raw = self.headers.get(hdr)
                    if raw:
                        parsed = urllib.parse.urlparse(raw)
                        try:
                            port = parsed.port or (443 if parsed.scheme == "https" else 80)
                        except ValueError:
                            port = -1
                        # Same host is not enough: another app on localhost:3000 must not write here
                        if (
                            parsed.scheme != "http"
                            or (parsed.hostname or "").lower() not in {"127.0.0.1", "localhost", "::1"}
                            or port != own_port
                        ):
                            self._send_json(HTTPStatus.FORBIDDEN, {"error": f"Cross-origin {hdr} blocked"})
                            return False
                raw_cl = (self.headers.get("Content-Length") or "0").strip()
                length = int(raw_cl) if raw_cl.isdigit() else 0
                ctype = (self.headers.get("Content-Type") or "").split(";", 1)[0].strip().lower()
                xrw = self.headers.get("X-Requested-With") or ""
                if length > 0 and ctype != "application/json" and xrw != "PlaylistAnalyzer":
                    self._send_json(
                        HTTPStatus.UNSUPPORTED_MEDIA_TYPE,
                        {"error": "JSON Content-Type required"},
                    )
                    return False
            return True

        def _send_json(self, code: int, obj: Any) -> None:
            body = json.dumps(obj, separators=(",", ":")).encode("utf-8")
            # Error replies may leave the request body unread; closing the connection stops that body
            # from being parsed as a smuggled second request (e.g. POST /api/db/clear).
            closing = int(code) >= 400
            if closing:
                self.close_connection = True
            try:
                self.send_response(code)
                if closing:
                    self.send_header("Connection", "close")
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                self.wfile.write(body)
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                pass

        def _send_bytes(self, code: int, content_type: str, data: bytes, filename: str | None = None) -> None:
            try:
                self.send_response(code)
                self.send_header("Content-Type", content_type)
                self.send_header("Content-Length", str(len(data)))
                self.send_header("Cache-Control", "no-store")
                if filename:
                    self.send_header("Content-Disposition", f'attachment; filename="{filename}"')
                self.end_headers()
                self.wfile.write(data)
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                pass

        def _read_json(self) -> Any:
            raw_len = (self.headers.get("Content-Length") or "0").strip()
            try:
                length = int(raw_len)
            except ValueError as exc:
                raise ValueError("Invalid Content-Length") from exc
            if length < 0 or length > MAX_JSON_BYTES:
                raise ValueError("Request body size out of bounds")
            if length == 0:
                return {}
            raw = self.rfile.read(length)
            try:
                return json.loads(raw.decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError) as exc:
                raise ValueError("Invalid JSON payload") from exc

        def _parse_url(self) -> tuple[str, dict[str, list[str]]]:
            u = urllib.parse.urlparse(self.path)
            return u.path, urllib.parse.parse_qs(u.query, keep_blank_values=True)

        def do_GET(self) -> None:
            if not self._check_local_request(False):
                return
            path, qs = self._parse_url()
            try:
                if path == "/favicon.ico":
                    fav_png = (static_root / "png" / "icon-192.png").resolve()
                    if fav_png.is_relative_to(static_root) and fav_png.is_file():
                        self._send_bytes(HTTPStatus.OK, "image/png", fav_png.read_bytes())
                        return
                    self.send_response(HTTPStatus.NO_CONTENT)
                    self.end_headers()
                    return
                if path in ROOT_STATIC_FILES:
                    root_file = (static_root / path.lstrip("/")).resolve()
                    if not root_file.is_relative_to(static_root) or not root_file.is_file():
                        self._send_json(HTTPStatus.NOT_FOUND, {"error": "Asset not found"})
                        return
                    self._send_bytes(HTTPStatus.OK, ROOT_STATIC_FILES[path], root_file.read_bytes())
                    return
                if path in ("/", "/index.html"):
                    if not index_path.exists():
                        self._send_json(HTTPStatus.NOT_FOUND, {"error": "index.html not found"})
                        return
                    self._send_bytes(HTTPStatus.OK, "text/html; charset=utf-8", index_path.read_bytes())
                elif (
                    (asset_match := STATIC_ASSET_RE.match(path))
                    and asset_match.group(1) == asset_match.group(3)
                ):
                    # Serve only static assets in their matching folder next to index.html;
                    # resolves paths first so trick URLs like /css/../server.py are rejected safely.
                    folder, stem, ext = asset_match.groups()
                    asset = (static_root / folder / f"{stem}.{ext}").resolve()
                    if not asset.is_relative_to(static_root) or not asset.is_file():
                        self._send_json(HTTPStatus.NOT_FOUND, {"error": "Asset not found"})
                        return
                    self._send_bytes(HTTPStatus.OK, STATIC_MIME[ext], asset.read_bytes())
                elif path == "/api/health":
                    self._send_json(
                        HTTPStatus.OK,
                        {
                            "ok": True,
                            "app": APP_ID,
                            "engine": "sqlite",
                            "sqliteVersion": sqlite3.sqlite_version,
                            "dbPath": str(db.db_path),
                            "dbSizeBytes": db.file_size(),
                            "pid": os.getpid(),
                        },
                    )
                elif path == "/api/bootstrap":
                    self._send_json(
                        HTTPStatus.OK,
                        {
                            "settings": db.get_settings(),
                            "playlists": db.list_playlists(),
                            "sessions": db.list_sessions(limit=250),
                            "stats": db.get_db_stats(),
                        },
                    )
                elif path == "/api/playlists":
                    self._send_json(HTTPStatus.OK, {"playlists": db.list_playlists()})
                elif path == "/api/playlist":
                    pid = (qs.get("id") or [""])[0]
                    data = db.get_playlist(pid)
                    if not data:
                        self._send_json(HTTPStatus.NOT_FOUND, {"error": "Playlist not found"})
                        return
                    self._send_json(HTTPStatus.OK, data)
                elif path == "/api/sessions":
                    pid = (qs.get("playlistId") or [None])[0]
                    limit = int((qs.get("limit") or ["200"])[0])
                    self._send_json(HTTPStatus.OK, {"sessions": db.list_sessions(pid, limit)})
                elif path == "/api/db/stats":
                    self._send_json(HTTPStatus.OK, db.get_db_stats())
                elif path == "/api/db/export":
                    data = json.dumps(db.export_all(), indent=2).encode("utf-8")
                    self._send_bytes(
                        HTTPStatus.OK,
                        "application/json; charset=utf-8",
                        data,
                        filename="playlist-analyzer-db-backup.json",
                    )
                elif path == "/api/db/download":
                    data = db.backup_bytes()
                    self._send_bytes(
                        HTTPStatus.OK,
                        "application/x-sqlite3",
                        data,
                        filename=db.db_path.name,
                    )
                else:
                    self._send_json(HTTPStatus.NOT_FOUND, {"error": "Not found"})
            except ValueError as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            except Exception:
                self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": "Internal server error"})

        def do_POST(self) -> None:
            if not self._check_local_request(True):
                return
            path, _ = self._parse_url()
            try:
                body = self._read_json()
                if not isinstance(body, dict):
                    raise ValueError("JSON body must be an object")
                if path == "/api/playlist/upsert":
                    res = db.upsert_playlist(body)
                    self._send_json(HTTPStatus.OK, res)
                elif path == "/api/playlist/reset":
                    pid = str(body.get("id") or "")
                    db.reset_playlist(pid)
                    self._send_json(HTTPStatus.OK, {"ok": True})
                elif path == "/api/bookmarks":
                    bm = db.add_bookmark(body)
                    self._send_json(HTTPStatus.CREATED, {"bookmark": bm})
                elif path == "/api/sessions":
                    sess = db.add_session(body)
                    self._send_json(HTTPStatus.CREATED, {"session": sess})
                elif path == "/api/db/import":
                    merge = bool(body.get("merge", True))
                    payload = body.get("data") if isinstance(body.get("data"), dict) else body
                    counts = db.import_all(payload, merge=merge)
                    self._send_json(HTTPStatus.OK, {"ok": True, "imported": counts})
                elif path == "/api/db/vacuum":
                    size = db.vacuum()
                    self._send_json(HTTPStatus.OK, {"ok": True, "dbSizeBytes": size})
                elif path == "/api/db/clear":
                    db.clear_all()
                    self._send_json(HTTPStatus.OK, {"ok": True})
                else:
                    self._send_json(HTTPStatus.NOT_FOUND, {"error": "Not found"})
            except (ValueError, KeyError, TypeError, sqlite3.IntegrityError) as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            except Exception:
                self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": "Internal server error"})

        def do_PUT(self) -> None:
            if not self._check_local_request(True):
                return
            path, _ = self._parse_url()
            try:
                body = self._read_json()
                if not isinstance(body, dict):
                    raise ValueError("JSON body must be an object")
                if path == "/api/settings":
                    settings = db.put_settings(body)
                    self._send_json(HTTPStatus.OK, {"settings": settings})
                else:
                    self._send_json(HTTPStatus.NOT_FOUND, {"error": "Not found"})
            except (ValueError, TypeError) as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            except Exception:
                self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": "Internal server error"})

        def do_PATCH(self) -> None:
            if not self._check_local_request(True):
                return
            path, _ = self._parse_url()
            try:
                body = self._read_json()
                if not isinstance(body, dict):
                    raise ValueError("JSON body must be an object")
                if path == "/api/playlist":
                    res = db.patch_playlist(body)
                    if not res:
                        self._send_json(HTTPStatus.NOT_FOUND, {"error": "Playlist not found"})
                        return
                    self._send_json(HTTPStatus.OK, res)
                elif path == "/api/videos":
                    pid = str(body.get("playlistId") or "")
                    updates = body.get("updates") or []
                    if not isinstance(updates, list):
                        raise ValueError("updates must be a list")
                    changed = db.patch_videos(pid, updates)
                    self._send_json(HTTPStatus.OK, {"ok": True, "changed": changed})
                else:
                    self._send_json(HTTPStatus.NOT_FOUND, {"error": "Not found"})
            except (ValueError, KeyError, TypeError) as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            except Exception:
                self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": "Internal server error"})

        def do_DELETE(self) -> None:
            if not self._check_local_request(True):
                return
            path, qs = self._parse_url()
            try:
                if path == "/api/playlist":
                    pid = (qs.get("id") or [""])[0]
                    inc_sess = (qs.get("includeSessions") or ["0"])[0] in ("1", "true")
                    ok = db.delete_playlist(pid, include_sessions=inc_sess)
                    self._send_json(HTTPStatus.OK, {"ok": ok})
                elif path == "/api/bookmark":
                    bid = int((qs.get("id") or ["0"])[0])
                    ok = db.delete_bookmark(bid)
                    self._send_json(HTTPStatus.OK, {"ok": ok})
                elif path == "/api/session":
                    sid = int((qs.get("id") or ["0"])[0])
                    ok = db.delete_session(sid)
                    self._send_json(HTTPStatus.OK, {"ok": ok})
                else:
                    self._send_json(HTTPStatus.NOT_FOUND, {"error": "Not found"})
            except ValueError as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            except Exception:
                self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": "Internal server error"})

    return Handler


def check_existing_server(port: int, db_path: Path) -> bool:
    """Checks if another Playlist Analyzer server for the same SQLite DB is already running on `port`."""
    if port <= 0:
        return False
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/health", timeout=0.6) as resp:
            data = json.loads(resp.read().decode("utf-8"))
            if data.get("app") == APP_ID and Path(data.get("dbPath", "")).resolve() == db_path.resolve():
                return True
    except Exception:
        pass
    return False


def pick_port(preferred: int, db_path: Path) -> tuple[int, bool]:
    """
    Finds an unused localhost port starting at `preferred` (scanning up to +29 ports),
    or tells `main()` to reuse an already-running server instance serving the same DB.
    """
    if preferred <= 0:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            s.bind(("127.0.0.1", 0))
            return int(s.getsockname()[1]), False
    free_port: int | None = None
    for port in range(preferred, preferred + 30):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            try:
                s.bind(("127.0.0.1", port))
                if free_port is None:
                    free_port = port
                continue
            except OSError:
                pass
        if check_existing_server(port, db_path):
            return port, True
    if free_port is not None:
        return free_port, False
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1]), False


def main(argv: list[str] | None = None) -> int:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")

    parser = argparse.ArgumentParser(description="Playlist Analyzer local SQLite server")
    parser.add_argument("--port", type=int, default=DEFAULT_PORT, help="Preferred localhost port")
    parser.add_argument("--db", type=Path, default=DEFAULT_DB_PATH, help="Path to SQLite database file")
    parser.add_argument("--no-browser", action="store_true", help="Do not open a browser tab automatically")
    args = parser.parse_args(argv)

    port, already_running = pick_port(args.port, args.db)

    if already_running:
        url = f"http://127.0.0.1:{port}/"
        print(f"Playlist Analyzer is already running at {url}")
        if not args.no_browser:
            webbrowser.open(url)
        return 0

    db = TrackerDB(args.db)
    handler_cls = make_handler(db, INDEX_PATH)
    server = ThreadingHTTPServer(("127.0.0.1", port), handler_cls)
    server.daemon_threads = True
    actual_port = int(server.server_address[1])
    url = f"http://127.0.0.1:{actual_port}/"

    def stop_handler(_sig: int, _frame: Any) -> None:
        threading.Thread(target=server.shutdown, daemon=True).start()

    signal.signal(signal.SIGINT, stop_handler)
    signal.signal(signal.SIGTERM, stop_handler)

    print("============================================================")
    print("  Playlist Analyzer — Local SQLite Database Server")
    print(f"  App URL : {url}")
    print(f"  SQLite  : {args.db} (SQLite {sqlite3.sqlite_version})")
    print("  Keep this window open while using. Press Ctrl+C to stop.")
    print("============================================================")

    if not args.no_browser:
        threading.Timer(0.25, lambda: webbrowser.open(url)).start()

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
        db.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
