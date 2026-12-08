#!/usr/bin/env python3
"""store: SQLite FTS5 index over the brain-sync Record notes. Markdown stays the source of truth.

The db is rebuilt incrementally (by file mtime) on every open, so it never goes stale.
"""
from __future__ import annotations

import hashlib
import os
import re
import sqlite3
from pathlib import Path

import recall

DB = Path(os.environ.get('BRAIN_STATE', os.path.expanduser('~/.local/state/brain-sync'))) / 'index.db'
COLS = ('title', 'topics', 'summary', 'decisions', 'open_items', 'did')
WEIGHTS = (3.0, 2.0, 1.0, 2.0, 2.0, 1.0)


def note_id(rel: str) -> str:
    return hashlib.sha1(rel.encode()).hexdigest()[:6]


def connect() -> sqlite3.Connection:
    DB.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(DB)
    db.row_factory = sqlite3.Row
    db.executescript(f'''
        CREATE TABLE IF NOT EXISTS notes(id TEXT PRIMARY KEY, rel TEXT, project TEXT, day TEXT, title TEXT,
                                         summary TEXT, decisions TEXT, open_items TEXT, mtime REAL);
        CREATE VIRTUAL TABLE IF NOT EXISTS fts USING fts5(id UNINDEXED, {', '.join(COLS)}, tokenize='porter unicode61');
    ''')
    refresh(db)
    return db


def refresh(db: sqlite3.Connection) -> None:
    have = {r['rel']: r['mtime'] for r in db.execute('SELECT rel, mtime FROM notes')}
    paths = {p.relative_to(recall.bs.VAULT).as_posix(): p for p in recall.VAULT_RECORDS()}
    for rel in set(have) - set(paths):
        i = note_id(rel)
        db.execute('DELETE FROM notes WHERE id=?', (i,))
        db.execute('DELETE FROM fts WHERE id=?', (i,))
    stale = [rel for rel, p in paths.items() if have.get(rel) != p.stat().st_mtime]
    if not stale:
        return
    by_rel = {n['rel']: n for n in recall.load_notes()}
    for rel in stale:
        n = by_rel.get(rel)
        if not n:
            continue
        i = note_id(rel)
        db.execute('DELETE FROM notes WHERE id=?', (i,))
        db.execute('DELETE FROM fts WHERE id=?', (i,))
        db.execute('INSERT INTO notes VALUES(?,?,?,?,?,?,?,?,?)',
                   (i, rel, n['project'], n['day'], n['title'], n['summary'], '\n'.join(n['decisions']),
                    '\n'.join(n['open']), paths[rel].stat().st_mtime))
        db.execute('INSERT INTO fts(id, title, topics, summary, decisions, open_items, did) VALUES(?,?,?,?,?,?,?)',
                   (i, n['title'], ' '.join(n['topics']), n['summary'], '\n'.join(n['decisions']),
                    '\n'.join(n['open']), ' '.join(n['did'])))
    db.commit()


def _match(query: str, op: str) -> str:
    words = re.findall(r'[A-Za-z0-9]{2,}', query)
    return f' {op} '.join(f'"{w}"*' for w in words if w.lower() not in recall.STOP)


def search(query: str, n: int = 10, project: str | None = None, db: sqlite3.Connection | None = None) -> list[sqlite3.Row]:
    db = db or connect()
    weights = ', '.join(str(w) for w in (0.0, *WEIGHTS))
    for op in ('AND', 'OR'):
        q = _match(query, op)
        if not q:
            return []
        sql = (f'SELECT notes.* FROM fts JOIN notes ON notes.id = fts.id WHERE fts MATCH ? '
               + ('AND lower(notes.project)=lower(?) ' if project else '')
               + f'ORDER BY bm25(fts, {weights}) LIMIT ?')
        args = [q] + ([project] if project else []) + [n]
        try:
            rows = db.execute(sql, args).fetchall()
        except sqlite3.OperationalError:
            return []
        if rows:
            return rows
    return []


def get(prefix: str, db: sqlite3.Connection | None = None):
    db = db or connect()
    return db.execute('SELECT * FROM notes WHERE id LIKE ? ORDER BY day DESC LIMIT 1', (prefix + '%',)).fetchone()


def recent(n: int = 30, project: str | None = None, offset: int = 0, db: sqlite3.Connection | None = None) -> list[sqlite3.Row]:
    db = db or connect()
    where, args = ('WHERE lower(project)=lower(?)', [project]) if project else ('', [])
    return db.execute(f'SELECT * FROM notes {where} ORDER BY day DESC, rel DESC LIMIT ? OFFSET ?', args + [n, offset]).fetchall()


def projects(db: sqlite3.Connection | None = None) -> list[sqlite3.Row]:
    db = db or connect()
    return db.execute('SELECT project, COUNT(*) AS n, MAX(day) AS last FROM notes GROUP BY project ORDER BY last DESC').fetchall()
