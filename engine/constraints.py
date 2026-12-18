"""작성 조건을 고정하고 저장한 초안에서 확인할 위치를 찾는다."""
import sqlite3
from hashlib import sha256

import library
from errors import RequestError


MEANING = "must_include_meaning"
VERBATIM = "preserve_verbatim"
EXCLUDE = "exclude"
LEGACY_INCLUDE = "legacy-include"
LEGACY_EXCLUDE = "legacy-exclude"
KINDS = (MEANING, VERBATIM, EXCLUDE)
RESERVED_IDS = (LEGACY_INCLUDE, LEGACY_EXCLUDE)
MAX_CONSTRAINTS = 32
MAX_TEXT_LENGTH = 8_000


def initialize(database):
    database.execute("""
        CREATE TABLE writing_constraints (
            note_id TEXT NOT NULL,
            request_revision INTEGER NOT NULL,
            position INTEGER NOT NULL,
            id TEXT NOT NULL,
            kind TEXT NOT NULL CHECK (kind IN ('must_include_meaning', 'preserve_verbatim', 'exclude')),
            text TEXT NOT NULL,
            source_start INTEGER,
            source_end INTEGER,
            source_hash TEXT,
            PRIMARY KEY (note_id, request_revision, position),
            UNIQUE (note_id, request_revision, id),
            FOREIGN KEY (note_id, request_revision) REFERENCES writing_requests (note_id, revision),
            CHECK ((source_start IS NULL) = (source_end IS NULL)),
            CHECK ((source_start IS NULL) = (source_hash IS NULL)),
            CHECK (source_start >= 0 AND source_end > source_start)
        )
    """)
    database.execute("ALTER TABLE drafts ADD COLUMN review_basis_revision INTEGER NOT NULL DEFAULT 1")
    database.execute("""
        CREATE TABLE draft_constraint_reviews (
            draft_id TEXT NOT NULL,
            constraint_id TEXT NOT NULL,
            review_revision INTEGER NOT NULL CHECK (review_revision >= 1),
            draft_revision INTEGER NOT NULL,
            basis_revision INTEGER NOT NULL,
            action TEXT NOT NULL CHECK (action IN ('confirm', 'waive', 'reset')),
            block_id TEXT,
            PRIMARY KEY (draft_id, constraint_id, review_revision),
            FOREIGN KEY (draft_id, draft_revision) REFERENCES draft_versions (draft_id, revision)
        )
    """)


def normalize_newlines(text):
    return text.replace("\r\n", "\n").replace("\r", "\n")


def content_hash(text):
    return sha256(text.encode("utf-8")).hexdigest()


def valid_id(value):
    return library.is_utf8_string(value) and 1 <= len(value) <= 64


def valid_range(value):
    if value is None:
        return True
    return (
        isinstance(value, dict) and value.keys() == {"start", "end"}
        and all(library.is_revision(value[key]) for key in ("start", "end"))
        and value["start"] < value["end"] <= library.MAX_NOTE_LENGTH
    )


def valid_item(item):
    return (
        isinstance(item, dict) and item.keys() == {"id", "kind", "text", "range"}
        and valid_id(item["id"]) and item["id"] not in RESERVED_IDS
        and item["kind"] in KINDS
        and library.is_utf8_string(item["text"]) and len(item["text"]) <= MAX_TEXT_LENGTH
        and bool(item["text"].strip())
        and valid_range(item["range"])
    )


def valid_items(items):
    return (
        isinstance(items, list) and len(items) <= MAX_CONSTRAINTS
        and all(valid_item(item) for item in items)
        and len({item["id"] for item in items}) == len(items)
    )


def get_items(database, note_id, revision):
    rows = database.execute("""
        SELECT id, kind, text, source_start, source_end, source_hash
        FROM writing_constraints WHERE note_id = ? AND request_revision = ? ORDER BY position
    """, (note_id, revision))
    items = []
    for identifier, kind, text, start, end, digest in rows:
        if digest is not None and digest != content_hash(text):
            raise sqlite3.IntegrityError("invalid writing constraint hash")
        source_range = None if start is None else {"start": start, "end": end}
        items.append({"id": identifier, "kind": kind, "text": text, "range": source_range})
    return items


def save_items(database, note_id, revision, items):
    for position, item in enumerate(items):
        start = end = digest = None
        if source_range := item["range"]:
            start, end = source_range["start"], source_range["end"]
            digest = content_hash(item["text"])
        database.execute("""
            INSERT INTO writing_constraints
                (note_id, request_revision, position, id, kind, text, source_start, source_end, source_hash)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        """, (note_id, revision, position, item["id"], item["kind"], item["text"], start, end, digest))


def effective_items(request):
    items = list(request["constraints"])
    for identifier, key, kind in ((LEGACY_INCLUDE, "mustInclude", MEANING), (LEGACY_EXCLUDE, "exclude", EXCLUDE)):
        if request[key].strip():
            items.append({"id": identifier, "kind": kind, "text": request[key], "range": None})
    return items


def validate_request(request, note_text):
    """선택한 범위가 그대로 남아 있고 필수 요청과 제외 조건이 충돌하지 않는지 확인한다."""
    items = effective_items(request)
    if not items:
        return
    source = normalize_newlines(note_text)
    for item in items:
        if selected := item["range"]:
            if selected["end"] > len(source) or source[selected["start"]:selected["end"]] != item["text"]:
                raise RequestError("CONSTRAINT_STALE", "메모에서 바뀐 범위를 다시 선택하세요.")

    excluded = [item for item in items if item["kind"] == EXCLUDE]
    for item in items:
        if item["kind"] == EXCLUDE:
            continue
        required = normalize_newlines(item["text"])
        for exclusion in excluded:
            phrase = normalize_newlines(exclusion["text"])
            overlaps = required in phrase or phrase in required
            if not overlaps and (selected := item["range"]):
                # 같은 제외 문구가 여러 위치에 나올 때 선택 범위 밖에서 시작하는 일치도 검사한다.
                start, end = selected["start"], selected["end"]
                overlaps = source.find(phrase, max(0, start - len(phrase) + 1), end + len(phrase) - 1) >= 0
            if overlaps:
                raise RequestError("CONSTRAINT_CONFLICT", "꼭 담을 내용과 제외할 내용이 겹칩니다.")


def matching_blocks(blocks, phrase, *, normalized=False):
    """일치 구간과 겹치는 블록을 문서 순서로 반환한다."""
    texts = []
    previous_ends_with_cr = False
    for block in blocks:
        original = block["text"]
        if not normalized:
            texts.append(original)
            continue
        text = original[1:] if previous_ends_with_cr and original.startswith("\n") else original
        texts.append(normalize_newlines(text))
        if original:
            previous_ends_with_cr = original.endswith("\r")

    markdown = "".join(texts)
    match = markdown.find(phrase)
    block_ids = []
    start = 0
    for block, text in zip(blocks, texts):
        if match < 0:
            break
        end = start + len(text)
        if match + len(phrase) <= start:
            # 앞 블록에서 시작해 현재 블록까지 이어지는 새 일치도 포함한다.
            match = markdown.find(phrase, start - len(phrase) + 1)
        if text and 0 <= match < end:
            block_ids.append(block["id"])
        start = end
    return block_ids


def generation_strings(generation):
    if generation is None:
        return []
    return [
        generation["title"], *generation["tags"],
        *(value for claim in generation["claims"] for value in (claim["text"], claim["quote"]) if value is not None),
    ]


def base_result(draft, item, metadata):
    kind = item["kind"]
    phrase = item["text"]
    if kind == EXCLUDE:
        phrase = normalize_newlines(phrase)
        block_ids = matching_blocks(draft["blocks"], phrase, normalized=True)
        if block_ids or any(phrase in text for text in metadata):
            return "conflict", block_ids
        return ("needs_confirmation" if item["id"] == LEGACY_EXCLUDE else "fulfilled"), []

    block_ids = matching_blocks(draft["blocks"], phrase)
    if kind == VERBATIM:
        return ("fulfilled" if block_ids else "missing"), block_ids
    return "needs_confirmation", block_ids


def results(database, draft, request, basis_revision):
    items = effective_items(request)
    if not items:
        return []
    metadata = [normalize_newlines(text) for text in generation_strings(draft["generation"])]
    block_ids_available = {block["id"] for block in draft["blocks"] if block["text"].strip()}
    checked = []
    for item in items:
        state, block_ids = base_result(draft, item, metadata)
        previous = database.execute("""
            SELECT review_revision, basis_revision, action, block_id
            FROM draft_constraint_reviews WHERE draft_id = ? AND constraint_id = ?
            ORDER BY review_revision DESC LIMIT 1
        """, (draft["id"], item["id"])).fetchone()
        revision = 0
        if previous is not None:
            revision, previous_basis, action, block_id = previous
            if basis_revision == previous_basis:
                if action == "waive":
                    state = "waived_by_user"
                elif action == "confirm" and state == "needs_confirmation":
                    if block_id is None or block_id in block_ids_available:
                        state = "fulfilled"
                        block_ids = [] if block_id is None else [block_id]
        checked.append({**item, "state": state, "blockIds": block_ids, "reviewRevision": revision})
    return checked


def record_review(database, draft, constraint_id, expected_review_revision, action, block_id):
    item = next((row for row in draft["constraintResults"] if row["id"] == constraint_id), None)
    if item is None:
        raise RequestError("NOT_FOUND", "확인할 작성 조건을 찾을 수 없습니다.")
    if item["reviewRevision"] != expected_review_revision or expected_review_revision == library.MAX_SQLITE_INTEGER:
        raise RequestError("CONFLICT", "작성 조건의 확인 상태가 바뀌었습니다.")

    allow_confirm = item["state"] == "needs_confirmation" and (
        (item["kind"] == MEANING and any(block["id"] == block_id and block["text"].strip() for block in draft["blocks"]))
        or (constraint_id == LEGACY_EXCLUDE and block_id is None)
    )
    allow_waive = item["kind"] != EXCLUDE and block_id is None
    allow_reset = block_id is None
    if not {"confirm": allow_confirm, "waive": allow_waive, "reset": allow_reset}[action]:
        raise RequestError("INVALID_PARAMS", "작성 조건의 확인 방법과 반영 위치를 확인하세요.")

    database.execute("""
        INSERT INTO draft_constraint_reviews
            (draft_id, constraint_id, review_revision, draft_revision, basis_revision, action, block_id)
        SELECT id, ?, ?, revision, review_basis_revision, ?, ? FROM drafts WHERE id = ?
    """, (constraint_id, expected_review_revision + 1, action, block_id, draft["id"]))
