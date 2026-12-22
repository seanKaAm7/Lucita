"""초안 프리셋 제안의 저장과 전송 범위 및 원문 보존 검사."""
import json
from uuid import uuid4

import ai_constraint_inputs
import constraints
import library
import markdown_blocks
import writing
from errors import RequestError


CHANGE_KEYS = ("presetId", "presetVersion", "presetName", "presetRules", "articleType", "blockId", "provider", "model")
CHANGE_COLUMNS = "p.preset_id, p.preset_version, v.name, p.preset_rules, p.article_type, p.block_id, p.provider, p.model"
PRESET_JOIN = """
    FROM draft_preset_proposals AS p
    JOIN writing_preset_versions AS v ON v.preset_id = p.preset_id AND v.version = p.preset_version
"""


def initialize(database):
    database.execute("""
        CREATE TABLE draft_preset_proposals (
            id TEXT PRIMARY KEY NOT NULL,
            draft_id TEXT NOT NULL REFERENCES drafts(id),
            base_revision INTEGER NOT NULL,
            preset_id TEXT NOT NULL,
            preset_version INTEGER NOT NULL,
            preset_rules TEXT NOT NULL,
            article_type TEXT,
            block_id TEXT,
            provider TEXT NOT NULL,
            model TEXT NOT NULL,
            changes_json TEXT NOT NULL,
            reviews_json TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'rejected')),
            accepted_revision INTEGER,
            FOREIGN KEY (draft_id, base_revision) REFERENCES draft_versions(draft_id, revision),
            FOREIGN KEY (draft_id, accepted_revision) REFERENCES draft_versions(draft_id, revision),
            FOREIGN KEY (preset_id, preset_version) REFERENCES writing_preset_versions(preset_id, version),
            CHECK ((status = 'accepted') = (accepted_revision IS NOT NULL)),
            CHECK (accepted_revision IS NULL OR accepted_revision = base_revision + 1),
            UNIQUE (draft_id, accepted_revision)
        )
    """)
    database.execute("""
        CREATE INDEX draft_pending_preset_proposals ON draft_preset_proposals(draft_id) WHERE status = 'pending'
    """)


def reviews(draft):
    # 조건의 내용은 생성 당시 고정되므로 검수 이력 번호만 비교하면 된다.
    return {item["id"]: item["reviewRevision"] for item in draft["constraintResults"]}


def active_preset(database, preset_id, version):
    preset = writing.check_preset_version(database, preset_id, version)
    if preset["archived"]:
        raise RequestError("CONFLICT", "보관된 프리셋은 초안에 새로 적용할 수 없습니다.")
    return preset


def writing_settings(database, draft, preset, *, expected_request_revision=None):
    frozen = writing.get_snapshot_request(database, draft["snapshotId"])
    latest = writing.get_request(database, draft["noteId"])
    revision = latest["revision"]
    if expected_request_revision is not None and revision != expected_request_revision:
        raise RequestError("CONFLICT", "미리 본 작성 요청의 저장 버전이 바뀌었습니다.")
    exclusions = ai_constraint_inputs.Exclusions(frozen, latest)
    article_type = writing.effective_article_type({**frozen, "presetArticleType": preset["articleType"]})
    if article_type is None and draft["generation"] is not None:
        article_type = draft["generation"]["articleType"]
    preview = {"presetRules": exclusions.mask(preset["rules"]), "articleType": article_type, "requestRevision": revision}
    return preview, frozen, exclusions


def record(database, draft, change, changes):
    proposal_id = uuid4().hex
    database.execute("""
        INSERT INTO draft_preset_proposals (
            id, draft_id, base_revision, preset_id, preset_version, preset_rules, article_type,
            block_id, provider, model, changes_json, reviews_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    """, (
        proposal_id, draft["id"], draft["revision"], change["presetId"], change["presetVersion"],
        change["presetRules"], change["articleType"], change["blockId"], change["provider"], change["model"],
        json.dumps(changes, ensure_ascii=False), json.dumps(reviews(draft), ensure_ascii=False),
    ))
    return {**change, "id": proposal_id, "baseRevision": draft["revision"], "changes": changes}


def proposal_result(row):
    proposal_id, base_revision, changes, *values = row
    return {
        **dict(zip(CHANGE_KEYS, values)), "id": proposal_id, "baseRevision": base_revision,
        "changes": json.loads(changes),
    }


def list_pending(database, draft_id):
    rows = database.execute(f"""
        SELECT p.id, p.base_revision, p.changes_json, {CHANGE_COLUMNS} {PRESET_JOIN}
        WHERE p.draft_id = ? AND p.status = 'pending' ORDER BY p.rowid DESC
    """, (draft_id,))
    return [proposal_result(row) for row in rows]


def get_pending(database, draft_id, proposal_id):
    row = database.execute("""
        SELECT base_revision, changes_json, reviews_json FROM draft_preset_proposals
        WHERE draft_id = ? AND id = ? AND status = 'pending'
    """, (draft_id, proposal_id)).fetchone()
    if row is None:
        raise RequestError("NOT_FOUND", "대기 중인 프리셋 변경 제안을 찾을 수 없습니다.")
    revision, changes, saved_reviews = row
    return revision, json.loads(changes), json.loads(saved_reviews)


def accepted_change(database, draft_id, revision):
    row = database.execute(f"""
        SELECT {CHANGE_COLUMNS} {PRESET_JOIN}
        WHERE p.draft_id = ? AND p.accepted_revision = ?
    """, (draft_id, revision)).fetchone()
    return dict(zip(CHANGE_KEYS, row)) if row is not None else None


def editable(block):
    return not block["locked"] and block["type"] in markdown_blocks.REWRITEABLE and bool(block["text"].strip())


def invalid_response():
    return RequestError("AI_INVALID_RESPONSE", "프리셋 변경 응답의 블록과 형식을 확인할 수 없습니다.")


def unique_object(pairs):
    value = dict(pairs)
    if len(value) != len(pairs):
        raise ValueError("duplicate JSON key")
    return value


def parse_changes(response, targets):
    try:
        decoded = json.loads(response, object_pairs_hook=unique_object)
    except (TypeError, ValueError, RecursionError):
        raise invalid_response() from None
    if not isinstance(decoded, dict) or decoded.keys() != {"blocks"}:
        raise invalid_response()
    rows = decoded["blocks"]
    if not isinstance(rows, list) or len(rows) != len(targets):
        raise invalid_response()
    changes = []
    for index, (row, block) in enumerate(zip(rows, targets)):
        if (
            not isinstance(row, dict) or row.keys() != {"index", "text"} or type(row["index"]) is not int
            or row["index"] != index or not library.is_utf8_string(row["text"]) or "\0" in row["text"]
        ):
            raise invalid_response()
        after = markdown_blocks.propose_replacement(block, row["text"])
        if after != block["text"]:
            changes.append({"blockId": block["id"], "before": block["text"], "after": after})
    if not changes:
        raise RequestError("NO_CHANGES", "프리셋을 적용해도 바뀌는 내용이 없습니다.")
    return changes


def check_exclusions(blocks, selected_ids, exclusions):
    for phrase in exclusions.literals:
        if selected_ids.intersection(constraints.matching_blocks(blocks, phrase, normalized=True)):
            raise ai_constraint_inputs.conflict()


def replacement(draft, changes, exclusions):
    by_id = {change["blockId"]: change for change in changes}
    blocks = []
    for block in draft["blocks"]:
        change = by_id.get(block["id"])
        if change is None:
            blocks.append(block)
            continue
        if not editable(block) or block["text"] != change["before"]:
            raise RequestError("CONFLICT", "프리셋을 적용할 블록이 바뀌었습니다.")
        blocks.append({**block, "text": change["after"]})
    if not by_id.keys() <= {block["id"] for block in blocks}:
        raise RequestError("CONFLICT", "프리셋을 적용할 블록을 찾을 수 없습니다.")
    markdown = "".join(block["text"] for block in blocks)
    if markdown_blocks.split(markdown) != [{"type": block["type"], "text": block["text"]} for block in blocks]:
        raise invalid_response()

    check_exclusions(blocks, set(by_id), exclusions)
    ai_constraint_inputs.check_replacement(draft, markdown)
    for item in draft["constraintResults"]:
        if item["kind"] != constraints.VERBATIM or item["state"] == "waived_by_user":
            continue
        phrase = item["text"]
        for change in changes:
            if change["after"].count(phrase) < change["before"].count(phrase):
                raise ai_constraint_inputs.conflict()
        if not set(item["blockIds"]) <= set(constraints.matching_blocks(blocks, phrase)):
            raise ai_constraint_inputs.conflict()
    return markdown
