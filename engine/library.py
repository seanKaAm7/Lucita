import sqlite3
from uuid import uuid4

from errors import RequestError


LEGACY_ID = "legacy"
MAX_NOTE_LENGTH = 100_000
MAX_SQLITE_INTEGER = (1 << 63) - 1
PARAMETER_KEYS = {
    "library.list": set(),
    "library.create": set(),
    "library.get": {"noteId"},
    "library.save": {"noteId", "text", "expectedRevision"},
    "library.versions": {"noteId"},
    "library.version": {"noteId", "revision"},
    "library.preview": {"noteId", "revision"},
}


def initialize(database):
    database.execute("""
        CREATE TABLE IF NOT EXISTS working_note (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            text TEXT NOT NULL,
            revision INTEGER NOT NULL CHECK (typeof(revision) = 'integer' AND revision >= 0)
        )
    """)
    database.execute("INSERT OR IGNORE INTO working_note (id, text, revision) VALUES (1, '', 0)")
    database.execute("""
        CREATE TABLE library_notes (
            id TEXT PRIMARY KEY NOT NULL,
            text TEXT,
            revision INTEGER,
            CHECK (
                (id = 'legacy' AND text IS NULL AND revision IS NULL)
                OR (id <> 'legacy' AND text IS NOT NULL AND typeof(revision) = 'integer' AND revision >= 0)
            )
        )
    """)
    database.execute("""
        CREATE TABLE library_note_versions (
            note_id TEXT NOT NULL REFERENCES library_notes(id),
            revision INTEGER NOT NULL CHECK (typeof(revision) = 'integer' AND revision >= 0),
            text TEXT NOT NULL,
            PRIMARY KEY (note_id, revision)
        )
    """)
    database.execute("INSERT INTO library_notes (id) VALUES (?)", (LEGACY_ID,))
    database.execute("""
        INSERT INTO library_note_versions (note_id, revision, text)
        SELECT ?, revision, text FROM working_note WHERE id = 1
    """, (LEGACY_ID,))
    # 기존 앱도 working_note에 저장하므로 새 리비전을 같은 트랜잭션에서 기록한다.
    database.execute("""
        CREATE TRIGGER record_legacy_note_version AFTER UPDATE ON working_note
        WHEN NEW.revision > OLD.revision
        BEGIN
            INSERT INTO library_note_versions (note_id, revision, text)
            VALUES ('legacy', NEW.revision, NEW.text)
            ON CONFLICT (note_id, revision) DO NOTHING;
        END
    """)


def is_utf8_string(value):
    if not isinstance(value, str):
        return False
    try:
        value.encode("utf-8")
    except UnicodeEncodeError:
        return False
    return True


def is_revision(value):
    return type(value) is int and value >= 0


def title_for(text):
    for line in text.splitlines():
        title = line.strip()
        if title:
            return title[:60]
    return "새 메모"


def note_result(note_id, text, revision):
    return {"id": note_id, "text": text, "revision": revision}


def get_note(database, note_id):
    if note_id == LEGACY_ID:
        row = database.execute("SELECT text, revision FROM working_note WHERE id = 1").fetchone()
        if row is None:
            raise sqlite3.DatabaseError("working_note row is missing")
    else:
        row = database.execute("SELECT text, revision FROM library_notes WHERE id = ?", (note_id,)).fetchone()
        if row is None:
            raise RequestError("NOT_FOUND", "메모를 찾을 수 없습니다.")
    return note_result(note_id, *row)


def list_notes(database):
    rows = database.execute("""
        SELECT notes.id,
            CASE WHEN notes.id = 'legacy' THEN legacy.text ELSE notes.text END,
            CASE WHEN notes.id = 'legacy' THEN legacy.revision ELSE notes.revision END
        FROM library_notes AS notes CROSS JOIN working_note AS legacy
        WHERE legacy.id = 1
        ORDER BY notes.rowid
    """)
    return [{"id": note_id, "title": title_for(text), "revision": revision} for note_id, text, revision in rows]


def record_version(database, note_id, text, revision):
    database.execute("""
        INSERT INTO library_note_versions (note_id, text, revision) VALUES (?, ?, ?)
    """, (note_id, text, revision))


def create_note(database, init_request):
    note_id = str(uuid4())
    with database:
        database.execute("BEGIN IMMEDIATE")
        database.execute("INSERT INTO library_notes (id, text, revision) VALUES (?, '', 0)", (note_id,))
        record_version(database, note_id, "", 0)
        init_request(database, note_id)
    return note_result(note_id, "", 0)


def save_note(database, note_id, text, expected_revision):
    conflict = RequestError("CONFLICT", "메모의 저장 버전이 바뀌었습니다.")
    with database:
        database.execute("BEGIN IMMEDIATE")
        if get_note(database, note_id)["revision"] != expected_revision:
            raise conflict
        if note_id == LEGACY_ID:
            updated = database.execute("UPDATE working_note SET text = ?, revision = revision + 1 WHERE id = 1", (text,))
        else:
            updated = database.execute("""
                UPDATE library_notes SET text = ?, revision = revision + 1 WHERE id = ?
            """, (text, note_id))
        if updated.rowcount != 1:
            raise conflict
        if note_id != LEGACY_ID:
            record_version(database, note_id, text, expected_revision + 1)
    return note_result(note_id, text, expected_revision + 1)


def list_versions(database, note_id):
    get_note(database, note_id)
    rows = database.execute("""
        SELECT revision, text FROM library_note_versions WHERE note_id = ? ORDER BY revision DESC
    """, (note_id,))
    return [{"revision": revision, "title": title_for(text)} for revision, text in rows]


def get_version(database, note_id, revision):
    if revision <= MAX_SQLITE_INTEGER:
        row = database.execute("""
            SELECT text FROM library_note_versions WHERE note_id = ? AND revision = ?
        """, (note_id, revision)).fetchone()
        if row is not None:
            return note_result(note_id, row[0], revision)
    raise RequestError("NOT_FOUND", "메모 버전을 찾을 수 없습니다.")


def preview(database, note_id, revision):
    note = get_note(database, note_id)
    if note["revision"] != revision:
        raise RequestError("CONFLICT", "메모의 저장 버전이 바뀌었습니다.")
    if not note["text"].strip():
        raise RequestError("EMPTY_NOTE", "미리볼 메모 내용을 입력하세요.")
    return {"markdown": f"# 메모 미리보기\n\n{note['text']}", "provider": "mock", "revision": revision}


def invoke(database, method, params, init_request, snapshot_current_request=None):
    if method not in PARAMETER_KEYS:
        raise RequestError("METHOD_NOT_FOUND", "등록된 요청 메서드를 사용하세요.")
    invalid_params = RequestError("INVALID_PARAMS", "요청 매개변수를 확인하세요.")
    if params.keys() != PARAMETER_KEYS[method]:
        raise invalid_params
    if method == "library.list":
        return list_notes(database)
    if method == "library.create":
        return create_note(database, init_request)

    note_id = params["noteId"]
    if not is_utf8_string(note_id) or not 1 <= len(note_id) <= 64:
        raise invalid_params
    if method == "library.get":
        return get_note(database, note_id)
    if method == "library.versions":
        return list_versions(database, note_id)
    if method == "library.save":
        text = params["text"]
        expected_revision = params["expectedRevision"]
        if not is_utf8_string(text) or len(text) > MAX_NOTE_LENGTH or not is_revision(expected_revision):
            raise invalid_params
        return save_note(database, note_id, text, expected_revision)

    revision = params["revision"]
    if not is_revision(revision):
        raise invalid_params
    if method == "library.version":
        return get_version(database, note_id, revision)
    if snapshot_current_request is None:
        return preview(database, note_id, revision)
    with database:
        database.execute("BEGIN IMMEDIATE")
        result = preview(database, note_id, revision)
        snapshot_current_request(database, note_id, revision)
        return result
