from time import time
from uuid import uuid4

import library
from errors import RequestError


INITIAL_REVISION = 1
MAX_MARKDOWN_LENGTH = 200_000
METADATA_COLUMNS = "id, note_id, provider, model, revision, created_at, updated_at"
METADATA_KEYS = ("id", "noteId", "provider", "model", "revision", "createdAt", "updatedAt")
PARAMETER_KEYS = {
    "drafts.list": {"noteId"},
    "drafts.get": {"id"},
    "drafts.save": {"id", "expectedRevision", "markdown"},
}


def initialize(database):
    database.execute("""
        CREATE TABLE drafts (
            id TEXT PRIMARY KEY NOT NULL,
            note_id TEXT NOT NULL REFERENCES library_notes(id),
            snapshot_id TEXT NOT NULL REFERENCES writing_request_snapshots(snapshot_id),
            provider TEXT NOT NULL,
            model TEXT NOT NULL,
            markdown TEXT NOT NULL,
            revision INTEGER NOT NULL CHECK (typeof(revision) = 'integer' AND revision > 0),
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
        )
    """)
    database.execute("CREATE INDEX drafts_by_note_updated_at ON drafts (note_id, updated_at DESC)")


def now_seconds():
    return int(time())


def valid_markdown(markdown):
    return library.is_utf8_string(markdown) and len(markdown) <= MAX_MARKDOWN_LENGTH


def create(database, note_id, snapshot_id, provider, model, markdown):
    if not valid_markdown(markdown) or not markdown.strip():
        raise RequestError("AI_INVALID_RESPONSE", "AI 제공자의 초안 길이 또는 형식을 확인할 수 없습니다.")
    draft_id = str(uuid4())
    timestamp = now_seconds()
    database.execute("""
        INSERT INTO drafts (id, note_id, snapshot_id, provider, model, markdown, revision, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    """, (draft_id, note_id, snapshot_id, provider, model, markdown, INITIAL_REVISION, timestamp, timestamp))
    return draft_id


def list_drafts(database, note_id):
    library.get_note(database, note_id)
    rows = database.execute(f"""
        SELECT {METADATA_COLUMNS} FROM drafts WHERE note_id = ? ORDER BY updated_at DESC, rowid DESC
    """, (note_id,))
    return [dict(zip(METADATA_KEYS, row)) for row in rows]


def get_draft(database, draft_id):
    row = database.execute(f"""
        SELECT {METADATA_COLUMNS}, markdown, snapshot_id FROM drafts WHERE id = ?
    """, (draft_id,)).fetchone()
    if row is None:
        raise RequestError("NOT_FOUND", "초안을 찾을 수 없습니다.")
    return dict(zip((*METADATA_KEYS, "markdown", "snapshotId"), row))


def save_draft(database, draft_id, expected_revision, markdown):
    with database:
        database.execute("BEGIN IMMEDIATE")
        current = get_draft(database, draft_id)
        if current["revision"] != expected_revision:
            raise RequestError("CONFLICT", "초안의 저장 버전이 바뀌었습니다.")
        timestamp = max(current["updatedAt"], now_seconds())
        database.execute("""
            UPDATE drafts SET markdown = ?, revision = revision + 1, updated_at = ? WHERE id = ?
        """, (markdown, timestamp, draft_id))
        return get_draft(database, draft_id)


def invoke(database, method, params):
    if method not in PARAMETER_KEYS:
        raise RequestError("METHOD_NOT_FOUND", "지원하지 않는 초안 기능입니다.")
    invalid_params = RequestError("INVALID_PARAMS", "초안 요청 입력을 확인하세요.")
    if params.keys() != PARAMETER_KEYS[method]:
        raise invalid_params
    identifier = params["noteId"] if method == "drafts.list" else params["id"]
    if not library.is_utf8_string(identifier) or not 1 <= len(identifier) <= 64:
        raise invalid_params
    if method == "drafts.list":
        return list_drafts(database, identifier)
    if method == "drafts.get":
        return get_draft(database, identifier)

    expected_revision = params["expectedRevision"]
    markdown = params["markdown"]
    if not library.is_revision(expected_revision) or expected_revision == 0:
        raise invalid_params
    if not valid_markdown(markdown):
        raise invalid_params
    return save_draft(database, identifier, expected_revision, markdown)
