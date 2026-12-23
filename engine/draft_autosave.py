"""명시적으로 저장한 초안과 별도로 자동 저장본을 보관한다."""
from time import time

import library
from errors import RequestError


MAX_SAFE_INTEGER = (1 << 53) - 1
STATE_JOIN = "FROM drafts LEFT JOIN draft_autosaves AS a ON a.draft_id = drafts.id WHERE drafts.id = ?"


def initialize(database):
    database.execute(f"""
        CREATE TABLE draft_autosaves (
            draft_id TEXT PRIMARY KEY NOT NULL REFERENCES drafts(id),
            version INTEGER NOT NULL CHECK (typeof(version) = 'integer' AND version BETWEEN 1 AND {MAX_SAFE_INTEGER}),
            base_revision INTEGER,
            markdown TEXT,
            block_id TEXT,
            saved_at INTEGER,
            FOREIGN KEY (draft_id, base_revision) REFERENCES draft_versions(draft_id, revision),
            CHECK (
                (base_revision IS NULL AND markdown IS NULL AND block_id IS NULL AND saved_at IS NULL)
                OR (base_revision IS NOT NULL AND markdown IS NOT NULL AND saved_at IS NOT NULL)
            )
        )
    """)


def valid_version(version):
    return library.is_revision(version) and version <= MAX_SAFE_INTEGER


def get(database, draft_id):
    row = database.execute(f"""
        SELECT COALESCE(a.version, 0), a.base_revision, a.markdown, a.block_id, a.saved_at {STATE_JOIN}
    """, (draft_id,)).fetchone()
    if row is None:
        raise RequestError("NOT_FOUND", "초안을 찾을 수 없습니다.")
    version, revision, markdown, block_id, saved_at = row
    copy = None if markdown is None else {
        "baseRevision": revision, "markdown": markdown, "blockId": block_id, "savedAt": saved_at,
    }
    return {"version": version, "copy": copy}


def check_version(database, draft_id, expected_version):
    row = database.execute(f"SELECT COALESCE(a.version, 0) {STATE_JOIN}", (draft_id,)).fetchone()
    if row is None:
        raise RequestError("NOT_FOUND", "초안을 찾을 수 없습니다.")
    version, = row
    if version != expected_version or version == MAX_SAFE_INTEGER:
        raise RequestError("CONFLICT", "자동 저장본의 버전이 바뀌었습니다.")


def advance(database, draft_id, version, *, base_revision=None, markdown=None, block_id=None):
    # 호출자가 같은 쓰기 트랜잭션에서 기대 버전을 확인한 후에만 갱신한다.
    saved_at = None if markdown is None else int(time())
    database.execute("""
        INSERT INTO draft_autosaves (draft_id, version, base_revision, markdown, block_id, saved_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(draft_id) DO UPDATE SET
            version = excluded.version, base_revision = excluded.base_revision, markdown = excluded.markdown,
            block_id = excluded.block_id, saved_at = excluded.saved_at
    """, (draft_id, version + 1, base_revision, markdown, block_id, saved_at))


def check_block_scope(database, draft_id, block_id, markdown):
    blocks = database.execute("""
        SELECT id, text FROM draft_blocks WHERE draft_id = ? ORDER BY position
    """, (draft_id,)).fetchall()
    index = next((index for index, (identifier, _) in enumerate(blocks) if identifier == block_id), None)
    if index is None:
        raise RequestError("NOT_FOUND", "초안 블록을 찾을 수 없습니다.")
    before = "".join(text for _, text in blocks[:index])
    after = "".join(text for _, text in blocks[index + 1:])
    if len(markdown) < len(before) + len(after) or not (markdown.startswith(before) and markdown.endswith(after)):
        raise RequestError("INVALID_PARAMS", "선택한 블록 앞뒤의 내용이 바뀌었습니다.")


def store(database, draft_id, expected_revision, expected_version, markdown, block_id):
    with database:
        database.execute("BEGIN IMMEDIATE")
        row = database.execute("SELECT revision, markdown FROM drafts WHERE id = ?", (draft_id,)).fetchone()
        if row is None:
            raise RequestError("NOT_FOUND", "초안을 찾을 수 없습니다.")
        revision, stored_markdown = row
        if revision != expected_revision:
            raise RequestError("CONFLICT", "초안의 저장 버전이 바뀌었습니다.")
        check_version(database, draft_id, expected_version)
        if block_id is not None:
            check_block_scope(database, draft_id, block_id, markdown)
        if stored_markdown == markdown:
            advance(database, draft_id, expected_version)
        else:
            advance(database, draft_id, expected_version, base_revision=revision, markdown=markdown, block_id=block_id)
        return get(database, draft_id)


def clear(database, draft_id, expected_version):
    with database:
        database.execute("BEGIN IMMEDIATE")
        check_version(database, draft_id, expected_version)
        advance(database, draft_id, expected_version)
        return get(database, draft_id)
