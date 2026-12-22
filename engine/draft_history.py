import draft_preset_changes
import library
from errors import RequestError


SUMMARY_KEYS = ("revision", "createdAt", "reason", "sourceRevision")
SUMMARY_COLUMNS = "revision, created_at, reason, source_revision"


def initialize(database):
    database.execute("""
        CREATE TABLE draft_versions (
            draft_id TEXT NOT NULL REFERENCES drafts(id),
            revision INTEGER NOT NULL CHECK (typeof(revision) = 'integer' AND revision > 0),
            created_at INTEGER NOT NULL,
            reason TEXT NOT NULL CHECK (reason IN ('baseline', 'generate', 'edit', 'lock', 'accept', 'restore')),
            source_revision INTEGER,
            markdown TEXT NOT NULL,
            PRIMARY KEY (draft_id, revision),
            FOREIGN KEY (draft_id, source_revision) REFERENCES draft_versions(draft_id, revision),
            CHECK ((reason = 'restore') = (source_revision IS NOT NULL)),
            CHECK (source_revision < revision)
        )
    """)
    database.execute("""
        CREATE TABLE draft_version_blocks (
            draft_id TEXT NOT NULL,
            revision INTEGER NOT NULL,
            position INTEGER NOT NULL,
            block_id TEXT NOT NULL,
            type TEXT NOT NULL CHECK (type IN ('heading', 'paragraph', 'code', 'image', 'raw')),
            text TEXT NOT NULL,
            locked INTEGER NOT NULL CHECK (locked IN (0, 1)),
            PRIMARY KEY (draft_id, revision, position),
            FOREIGN KEY (draft_id, revision) REFERENCES draft_versions(draft_id, revision)
        )
    """)
    database.execute("""
        INSERT INTO draft_versions (draft_id, revision, created_at, reason, source_revision, markdown)
        SELECT id, revision, updated_at, 'baseline', NULL, markdown FROM drafts
    """)
    database.execute("""
        INSERT INTO draft_version_blocks (draft_id, revision, position, block_id, type, text, locked)
        SELECT b.draft_id, d.revision, b.position, b.id, b.type, b.text, b.locked
        FROM draft_blocks AS b JOIN drafts AS d ON d.id = b.draft_id
    """)


def record(database, draft_id, reason, source_revision=None):
    database.execute("""
        INSERT INTO draft_versions (draft_id, revision, created_at, reason, source_revision, markdown)
        SELECT id, revision, updated_at, ?, ?, markdown FROM drafts WHERE id = ?
    """, (reason, source_revision, draft_id))
    database.execute("""
        INSERT INTO draft_version_blocks (draft_id, revision, position, block_id, type, text, locked)
        SELECT b.draft_id, d.revision, b.position, b.id, b.type, b.text, b.locked
        FROM draft_blocks AS b JOIN drafts AS d ON d.id = b.draft_id WHERE d.id = ?
    """, (draft_id,))


def block_results(rows):
    return [
        {"id": block_id, "type": kind, "text": text, "locked": bool(locked)}
        for block_id, kind, text, locked in rows
    ]


def list_versions(database, draft_id):
    rows = database.execute(f"""
        SELECT {SUMMARY_COLUMNS} FROM draft_versions WHERE draft_id = ? ORDER BY revision DESC
    """, (draft_id,)).fetchall()
    if not rows:
        raise RequestError("NOT_FOUND", "초안을 찾을 수 없습니다.")
    return [dict(zip(SUMMARY_KEYS, row)) for row in rows]


def get_version(database, draft_id, revision):
    row = None
    if revision <= library.MAX_SQLITE_INTEGER:
        row = database.execute(f"""
            SELECT {SUMMARY_COLUMNS}, markdown FROM draft_versions WHERE draft_id = ? AND revision = ?
        """, (draft_id, revision)).fetchone()
    if row is None:
        raise RequestError("NOT_FOUND", "초안의 해당 버전을 찾을 수 없습니다.")
    version = dict(zip((*SUMMARY_KEYS, "markdown"), row))
    version["id"] = draft_id
    version["blocks"] = block_results(database.execute("""
        SELECT block_id, type, text, locked FROM draft_version_blocks
        WHERE draft_id = ? AND revision = ? ORDER BY position
    """, (draft_id, revision)))
    version["presetChange"] = draft_preset_changes.accepted_change(database, draft_id, revision)
    return version
