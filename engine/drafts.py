import json
from time import time
from uuid import uuid4

import ai_constraint_inputs
import constraints
import draft_autosave
import draft_history
import draft_preset_changes
import draft_review
import library
import markdown_blocks
import writing
from errors import RequestError


INITIAL_REVISION = 1
MAX_MARKDOWN_LENGTH = 200_000
METADATA_COLUMNS = "id, note_id, provider, model, revision, created_at, updated_at"
METADATA_KEYS = ("id", "noteId", "provider", "model", "revision", "createdAt", "updatedAt")
PROPOSAL_FIELDS = ("id", "blockId", "baseRevision", "before", "after", "provider", "model", "instruction")
PROPOSAL_COLUMNS = "id, block_id, base_revision, before_text, after_text, provider, model, instruction"
PARAMETER_KEYS = {
    "drafts.list": {"noteId"},
    "drafts.get": {"id"},
    "drafts.getAutosave": {"id"},
    "drafts.autosave": {"id", "expectedRevision", "expectedAutosaveVersion", "markdown", "blockId"},
    "drafts.clearAutosave": {"id", "expectedAutosaveVersion"},
    "drafts.save": {"id", "expectedRevision", "markdown"},
    "drafts.saveBlock": {"id", "blockId", "expectedRevision", "text"},
    "drafts.lock": {"id", "blockId", "expectedRevision", "locked"},
    "drafts.accept": {"id", "proposalId", "expectedRevision"},
    "drafts.reject": {"id", "proposalId"},
    "drafts.previewPreset": {"id", "expectedRevision", "presetId", "presetVersion"},
    "drafts.acceptPreset": {"id", "proposalId", "expectedRevision"},
    "drafts.rejectPreset": {"id", "proposalId"},
    "drafts.versions": {"id"},
    "drafts.version": {"id", "revision"},
    "drafts.restore": {"id", "revision", "expectedRevision"},
    "drafts.reviewConstraint": {"id", "expectedRevision", "constraintId", "expectedReviewRevision", "action", "blockId"},
    "drafts.review": {"id", "expectedRevision"},
    "drafts.confirmExperience": {"id", "expectedRevision", "claimId", "confirmed"},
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


def initialize_blocks(database):
    database.execute("""
        CREATE TABLE draft_blocks (
            id TEXT PRIMARY KEY NOT NULL,
            draft_id TEXT NOT NULL REFERENCES drafts(id),
            position INTEGER NOT NULL,
            type TEXT NOT NULL CHECK (type IN ('heading', 'paragraph', 'code', 'image', 'raw')),
            text TEXT NOT NULL,
            locked INTEGER NOT NULL CHECK (locked IN (0, 1)),
            UNIQUE (draft_id, position)
        )
    """)
    database.execute("""
        CREATE TABLE draft_proposals (
            id TEXT PRIMARY KEY NOT NULL,
            draft_id TEXT NOT NULL REFERENCES drafts(id),
            block_id TEXT NOT NULL,
            base_revision INTEGER NOT NULL,
            before_text TEXT NOT NULL,
            after_text TEXT NOT NULL,
            provider TEXT NOT NULL,
            model TEXT NOT NULL,
            instruction TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'rejected'))
        )
    """)
    database.execute("CREATE INDEX draft_pending_proposals ON draft_proposals(draft_id) WHERE status = 'pending'")
    for draft_id, markdown in database.execute("SELECT id, markdown FROM drafts"):
        write_blocks(database, draft_id, markdown_blocks.reconcile([], markdown))


def initialize_generation(database):
    database.execute("""
        CREATE TABLE draft_generation (
            draft_id TEXT PRIMARY KEY NOT NULL REFERENCES drafts(id),
            metadata_json TEXT NOT NULL
        )
    """)


def now_seconds():
    return int(time())


def valid_markdown(markdown):
    return library.is_utf8_string(markdown) and len(markdown) <= MAX_MARKDOWN_LENGTH


def valid_id(identifier):
    return library.is_utf8_string(identifier) and 1 <= len(identifier) <= 64


def valid_revision(revision):
    return library.is_revision(revision) and revision > 0


def write_blocks(database, draft_id, blocks):
    database.execute("DELETE FROM draft_blocks WHERE draft_id = ?", (draft_id,))
    database.executemany("""
        INSERT INTO draft_blocks (id, draft_id, position, type, text, locked) VALUES (?, ?, ?, ?, ?, ?)
    """, (
        (block["id"], draft_id, position, block["type"], block["text"], block["locked"])
        for position, block in enumerate(blocks)
    ))


def create(database, note_id, snapshot_id, provider, model, markdown, *, generation=None):
    if not valid_markdown(markdown) or not markdown.strip():
        raise RequestError("AI_INVALID_RESPONSE", "AI 제공자의 초안 길이 또는 형식을 확인할 수 없습니다.")
    draft_id = str(uuid4())
    timestamp = now_seconds()
    database.execute("""
        INSERT INTO drafts (id, note_id, snapshot_id, provider, model, markdown, revision, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    """, (draft_id, note_id, snapshot_id, provider, model, markdown, INITIAL_REVISION, timestamp, timestamp))
    if generation is not None:
        database.execute("INSERT INTO draft_generation (draft_id, metadata_json) VALUES (?, ?)",
                         (draft_id, json.dumps(generation, ensure_ascii=False)))
    write_blocks(database, draft_id, markdown_blocks.reconcile([], markdown))
    draft_history.record(database, draft_id, "generate")
    return draft_id


def list_drafts(database, note_id):
    library.get_note(database, note_id)
    rows = database.execute(f"""
        SELECT {METADATA_COLUMNS}, EXISTS (
            SELECT 1 FROM draft_autosaves AS a WHERE a.draft_id = drafts.id AND a.markdown IS NOT NULL
        ) FROM drafts WHERE note_id = ? ORDER BY updated_at DESC, rowid DESC
    """, (note_id,))
    return [
        {**dict(zip(METADATA_KEYS, fields)), **({"hasAutosave": True} if has_autosave else {})}
        for *fields, has_autosave in rows
    ]


def get_draft(database, draft_id):
    row = database.execute(f"""
        SELECT {METADATA_COLUMNS}, markdown, snapshot_id, metadata_json, review_basis_revision
        FROM drafts LEFT JOIN draft_generation ON draft_generation.draft_id = drafts.id
        WHERE id = ?
    """, (draft_id,)).fetchone()
    if row is None:
        raise RequestError("NOT_FOUND", "초안을 찾을 수 없습니다.")
    *fields, generation, review_basis_revision = row
    draft = dict(zip((*METADATA_KEYS, "markdown", "snapshotId"), fields))
    draft["generation"] = json.loads(generation) if generation is not None else None
    request = writing.get_snapshot_request(database, draft["snapshotId"])
    draft["writingContext"] = {
        key: request[key] for key in ("articleType", "presetArticleType", "presetName", "presetVersion",
                                      "presetRules", "styleVersion")
    }
    draft["blocks"] = draft_history.block_results(database.execute("""
        SELECT id, type, text, locked FROM draft_blocks WHERE draft_id = ? ORDER BY position
    """, (draft_id,)))
    draft["proposals"] = [dict(zip(PROPOSAL_FIELDS, proposal)) for proposal in database.execute(f"""
        SELECT {PROPOSAL_COLUMNS} FROM draft_proposals WHERE draft_id = ? AND status = 'pending' ORDER BY rowid DESC
    """, (draft_id,))]
    draft["constraintResults"] = constraints.results(database, draft, request, review_basis_revision)
    draft["presetProposals"] = draft_preset_changes.list_pending(database, draft_id)
    draft["presetChange"] = draft_preset_changes.accepted_change(database, draft_id, draft["revision"])
    return draft


def check_revision(draft, expected_revision):
    if draft["revision"] != expected_revision:
        raise RequestError("CONFLICT", "초안의 저장 버전이 바뀌었습니다.")


def update_draft(database, draft, markdown, reason, source_revision=None):
    timestamp = max(draft["updatedAt"], now_seconds())
    database.execute("""
        UPDATE drafts
        SET review_basis_revision = CASE WHEN markdown <> ? THEN revision + 1 ELSE review_basis_revision END,
            markdown = ?, revision = revision + 1, updated_at = ? WHERE id = ?
    """, (markdown, markdown, timestamp, draft["id"]))
    draft_history.record(database, draft["id"], reason, source_revision)


def save_draft(database, draft_id, expected_revision, markdown, *, expected_autosave_version=None):
    with database:
        database.execute("BEGIN IMMEDIATE")
        current = get_draft(database, draft_id)
        check_revision(current, expected_revision)
        if expected_autosave_version is not None:
            draft_autosave.check_version(database, draft_id, expected_autosave_version)
        write_blocks(database, draft_id, markdown_blocks.reconcile(current["blocks"], markdown))
        update_draft(database, current, markdown, "edit")
        if expected_autosave_version is not None:
            draft_autosave.advance(database, draft_id, expected_autosave_version)
        return get_draft(database, draft_id)


def find_block(draft, block_id):
    for block in draft["blocks"]:
        if block["id"] == block_id:
            return block
    raise RequestError("NOT_FOUND", "초안 블록을 찾을 수 없습니다.")


def save_block(database, draft_id, block_id, expected_revision, text, *, expected_autosave_version=None):
    with database:
        database.execute("BEGIN IMMEDIATE")
        current = get_draft(database, draft_id)
        check_revision(current, expected_revision)
        if expected_autosave_version is not None:
            draft_autosave.check_version(database, draft_id, expected_autosave_version)
        target = find_block(current, block_id)
        if target["text"] != text:
            blocks = markdown_blocks.replace_block(current["blocks"], block_id, text)
            markdown = "".join(block["text"] for block in blocks)
            if not valid_markdown(markdown):
                raise RequestError("INVALID_PARAMS", "초안은 최대 200000자까지 저장할 수 있습니다.")
            write_blocks(database, draft_id, blocks)
            update_draft(database, current, markdown, "edit")
        if expected_autosave_version is not None:
            draft_autosave.advance(database, draft_id, expected_autosave_version)
        return get_draft(database, draft_id)


def lock_block(database, draft_id, block_id, expected_revision, locked):
    with database:
        database.execute("BEGIN IMMEDIATE")
        current = get_draft(database, draft_id)
        check_revision(current, expected_revision)
        block = find_block(current, block_id)
        if block["locked"] != locked:
            database.execute("UPDATE draft_blocks SET locked = ? WHERE id = ?", (locked, block_id))
            update_draft(database, current, current["markdown"], "lock")
        return get_draft(database, draft_id)


def rewrite_target(database, draft_id, block_id, expected_revision):
    draft = get_draft(database, draft_id)
    check_revision(draft, expected_revision)
    block = find_block(draft, block_id)
    if block["locked"]:
        raise RequestError("BLOCK_LOCKED", "고정된 블록에는 AI 수정을 요청할 수 없습니다.")
    if block["type"] not in markdown_blocks.REWRITEABLE or not block["text"].strip():
        raise RequestError("BLOCK_UNSUPPORTED", "제목이나 내용이 있는 문단을 선택하세요.")
    return draft, block


def record_proposal(database, draft, block, after, provider, model, instruction):
    proposal_id = str(uuid4())
    values = proposal_id, block["id"], draft["revision"], block["text"], after, provider, model, instruction
    database.execute(f"""
        INSERT INTO draft_proposals (draft_id, {PROPOSAL_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    """, (draft["id"], *values))
    return dict(zip(PROPOSAL_FIELDS, values))


def get_pending_proposal(database, draft_id, proposal_id):
    row = database.execute(f"""
        SELECT {PROPOSAL_COLUMNS} FROM draft_proposals WHERE draft_id = ? AND id = ? AND status = 'pending'
    """, (draft_id, proposal_id)).fetchone()
    if row is None:
        raise RequestError("NOT_FOUND", "대기 중인 수정 제안을 찾을 수 없습니다.")
    return dict(zip(PROPOSAL_FIELDS, row))


def accept_proposal(database, draft_id, proposal_id, expected_revision):
    with database:
        database.execute("BEGIN IMMEDIATE")
        current = get_draft(database, draft_id)
        check_revision(current, expected_revision)
        proposal = get_pending_proposal(database, draft_id, proposal_id)
        block = next((part for part in current["blocks"] if part["id"] == proposal["blockId"]), None)
        if block is None:
            raise RequestError("CONFLICT", "선택한 블록이 바뀌었습니다.")
        if block["locked"]:
            raise RequestError("BLOCK_LOCKED", "고정된 블록에는 수정 제안을 적용할 수 없습니다.")
        check_revision(current, proposal["baseRevision"])
        if block["text"] != proposal["before"]:
            raise RequestError("CONFLICT", "선택한 블록의 내용이 바뀌었습니다.")
        markdown = "".join(proposal["after"] if part["id"] == block["id"] else part["text"]
                           for part in current["blocks"])
        if not valid_markdown(markdown):
            raise RequestError("INVALID_PARAMS", "초안은 최대 200000자까지 저장할 수 있습니다.")
        ai_constraint_inputs.check_replacement(current, markdown)
        database.execute("UPDATE draft_blocks SET text = ? WHERE id = ?", (proposal["after"], block["id"]))
        database.execute("UPDATE draft_proposals SET status = 'accepted' WHERE id = ?", (proposal_id,))
        update_draft(database, current, markdown, "accept")
        return get_draft(database, draft_id)


def reject_proposal(database, draft_id, proposal_id):
    with database:
        database.execute("BEGIN IMMEDIATE")
        get_pending_proposal(database, draft_id, proposal_id)
        database.execute("UPDATE draft_proposals SET status = 'rejected' WHERE id = ?", (proposal_id,))
        return get_draft(database, draft_id)


def preview_preset(database, draft_id, expected_revision, preset_id, preset_version):
    with database:
        database.execute("BEGIN")
        draft = get_draft(database, draft_id)
        check_revision(draft, expected_revision)
        preset = draft_preset_changes.active_preset(database, preset_id, preset_version)
        preview, _, _ = draft_preset_changes.writing_settings(database, draft, preset)
        return preview


def accept_preset(database, draft_id, proposal_id, expected_revision):
    with database:
        database.execute("BEGIN IMMEDIATE")
        draft = get_draft(database, draft_id)
        check_revision(draft, expected_revision)
        base_revision, changes, saved_reviews = draft_preset_changes.get_pending(database, draft_id, proposal_id)
        check_revision(draft, base_revision)
        if draft_preset_changes.reviews(draft) != saved_reviews:
            raise RequestError("CONFLICT", "작성 조건의 확인 상태가 바뀌었습니다.")

        frozen = writing.get_snapshot_request(database, draft["snapshotId"])
        latest = writing.get_request(database, draft["noteId"])
        exclusions = ai_constraint_inputs.Exclusions(frozen, latest)
        markdown = draft_preset_changes.replacement(draft, changes, exclusions)
        if not valid_markdown(markdown):
            raise RequestError("INVALID_PARAMS", "초안은 최대 200000자까지 저장할 수 있습니다.")

        database.executemany("UPDATE draft_blocks SET text = ? WHERE draft_id = ? AND id = ?", (
            (change["after"], draft_id, change["blockId"]) for change in changes
        ))
        update_draft(database, draft, markdown, "accept")
        database.execute("""
            UPDATE draft_preset_proposals SET status = 'accepted', accepted_revision = ? WHERE id = ?
        """, (base_revision + 1, proposal_id))
        return get_draft(database, draft_id)


def reject_preset(database, draft_id, proposal_id):
    with database:
        database.execute("BEGIN IMMEDIATE")
        draft_preset_changes.get_pending(database, draft_id, proposal_id)
        database.execute("UPDATE draft_preset_proposals SET status = 'rejected' WHERE id = ?", (proposal_id,))
        return get_draft(database, draft_id)


def restore_draft(database, draft_id, revision, expected_revision):
    with database:
        database.execute("BEGIN IMMEDIATE")
        current = get_draft(database, draft_id)
        check_revision(current, expected_revision)
        if current["revision"] == revision:
            return current
        version = draft_history.get_version(database, draft_id, revision)
        write_blocks(database, draft_id, version["blocks"])
        update_draft(database, current, version["markdown"], "restore", revision)
        return get_draft(database, draft_id)


def review_constraint(database, draft_id, expected_revision, constraint_id, expected_review_revision, action, block_id):
    with database:
        database.execute("BEGIN IMMEDIATE")
        draft = get_draft(database, draft_id)
        check_revision(draft, expected_revision)
        constraints.record_review(database, draft, constraint_id, expected_review_revision, action, block_id)
        return get_draft(database, draft_id)


def review_draft(database, draft_id, expected_revision):
    draft = get_draft(database, draft_id)
    check_revision(draft, expected_revision)
    return draft_review.outcomes(database, draft)


def require_review_ready(database, draft_id, expected_revision):
    """호출자의 트랜잭션에서 현재 저장 버전과 남은 검수 항목을 대조한다."""
    review = review_draft(database, draft_id, expected_revision)
    if review["blocked"]:
        raise RequestError("REVIEW_BLOCKED", "근거 검수에서 확인이 필요한 항목이 남아 있습니다.")
    return review


def confirm_experience(database, draft_id, expected_revision, claim_id, confirmed):
    with database:
        database.execute("BEGIN IMMEDIATE")
        draft = get_draft(database, draft_id)
        check_revision(draft, expected_revision)
        return draft_review.record_confirmation(database, draft, claim_id, confirmed)


def invoke(database, method, params):
    if method not in PARAMETER_KEYS:
        raise RequestError("METHOD_NOT_FOUND", "지원하지 않는 초안 기능입니다.")
    invalid_params = RequestError("INVALID_PARAMS", "초안 요청 입력을 확인하세요.")
    required = PARAMETER_KEYS[method]
    optional = {"expectedAutosaveVersion"} if method in ("drafts.save", "drafts.saveBlock") else set()
    if not required <= params.keys() <= required | optional:
        raise invalid_params
    autosave_version = params.get("expectedAutosaveVersion")
    if "expectedAutosaveVersion" in params and not draft_autosave.valid_version(autosave_version):
        raise invalid_params
    identifier = params["noteId"] if method == "drafts.list" else params["id"]
    if not valid_id(identifier):
        raise invalid_params
    if method == "drafts.list":
        return list_drafts(database, identifier)
    if method == "drafts.versions":
        return draft_history.list_versions(database, identifier)
    if "revision" in params and not valid_revision(params["revision"]):
        raise invalid_params
    if method == "drafts.version":
        return draft_history.get_version(database, identifier, params["revision"])
    if method == "drafts.get":
        with database:
            database.execute("BEGIN")
            return get_draft(database, identifier)
    if method == "drafts.getAutosave":
        return draft_autosave.get(database, identifier)
    if method == "drafts.clearAutosave":
        return draft_autosave.clear(database, identifier, autosave_version)

    for key in ("blockId", "proposalId", "constraintId", "claimId"):
        if key == "blockId" and method in ("drafts.reviewConstraint", "drafts.autosave") and params["blockId"] is None:
            continue
        if key in params and not valid_id(params[key]):
            raise invalid_params
    if method == "drafts.reject":
        return reject_proposal(database, identifier, params["proposalId"])
    if method == "drafts.rejectPreset":
        return reject_preset(database, identifier, params["proposalId"])

    expected_revision = params["expectedRevision"]
    if not valid_revision(expected_revision):
        raise invalid_params
    if method == "drafts.review":
        with database:
            database.execute("BEGIN")
            return review_draft(database, identifier, expected_revision)
    if method == "drafts.confirmExperience":
        if type(params["confirmed"]) is not bool:
            raise invalid_params
        return confirm_experience(database, identifier, expected_revision, params["claimId"], params["confirmed"])
    if method == "drafts.autosave":
        if not valid_markdown(params["markdown"]):
            raise invalid_params
        return draft_autosave.store(database, identifier, expected_revision, autosave_version,
                                    params["markdown"], params["blockId"])
    if method == "drafts.previewPreset":
        preset_id, preset_version = params["presetId"], params["presetVersion"]
        if not valid_id(preset_id) or not valid_revision(preset_version):
            raise invalid_params
        return preview_preset(database, identifier, expected_revision, preset_id, preset_version)
    if method == "drafts.reviewConstraint":
        action, review_revision = params["action"], params["expectedReviewRevision"]
        if action not in ("confirm", "waive", "reset") or not library.is_revision(review_revision):
            raise invalid_params
        return review_constraint(
            database, identifier, expected_revision, params["constraintId"], review_revision, action, params["blockId"]
        )
    if method == "drafts.restore":
        return restore_draft(database, identifier, params["revision"], expected_revision)
    if method == "drafts.lock":
        if type(params["locked"]) is not bool:
            raise invalid_params
        return lock_block(database, identifier, params["blockId"], expected_revision, params["locked"])
    if method == "drafts.accept":
        return accept_proposal(database, identifier, params["proposalId"], expected_revision)
    if method == "drafts.acceptPreset":
        return accept_preset(database, identifier, params["proposalId"], expected_revision)
    if method == "drafts.saveBlock":
        if not valid_markdown(params["text"]):
            raise invalid_params
        return save_block(database, identifier, params["blockId"], expected_revision, params["text"],
                          expected_autosave_version=autosave_version)
    markdown = params["markdown"]
    if not valid_markdown(markdown):
        raise invalid_params
    return save_draft(database, identifier, expected_revision, markdown, expected_autosave_version=autosave_version)
