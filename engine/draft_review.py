"""저장된 초안의 주장, 원본 인용 및 작성자의 확인을 대조한다."""
import re
from collections import defaultdict
from time import time

import attachments
import library
import markdown_blocks
from attachment_formats import decode_text
from errors import RequestError


SENTENCE_END = re.compile(r"(?<=[.!?。！？])\s+")
QUOTE_OR_CODE = re.compile(r"""["'`“”‘’«»「」『』]""")
ATTACHMENT_REFERENCE = re.compile(r"attachment:([1-9][0-9]{0,3})\Z")
BLOCKING = {"unlinked", "needs_confirmation", "needs_source"}


def initialize(database):
    database.execute("""
        CREATE TABLE draft_experience_reviews (
            id INTEGER PRIMARY KEY,
            draft_id TEXT NOT NULL,
            draft_revision INTEGER NOT NULL,
            claim_id TEXT NOT NULL,
            confirmed INTEGER NOT NULL CHECK (confirmed IN (0, 1)),
            created_at INTEGER NOT NULL,
            FOREIGN KEY (draft_id, draft_revision) REFERENCES draft_versions (draft_id, revision)
        )
    """)
    database.execute("""
        CREATE INDEX experience_reviews_by_revision
        ON draft_experience_reviews (draft_id, draft_revision, claim_id, id DESC)
    """)


def sentences(block):
    if block["type"] != "paragraph":
        return ()
    paragraph = block["text"].strip()
    if not paragraph or paragraph.startswith(("(", "（", "\\", '"', "'", "“", "‘", "«", "「", "『", "`")):
        return ()
    if "<" in paragraph or ">" in paragraph:
        return ()
    # 인용과 인라인 코드 안의 문장만 떼어 주장으로 연결하지 않는다.
    if QUOTE_OR_CODE.search(paragraph):
        return (paragraph,)
    return (paragraph, *SENTENCE_END.split(paragraph))


def attachment_text(database, draft_id, source):
    match = ATTACHMENT_REFERENCE.fullmatch(source)
    if match is None:
        return ""
    row = database.execute("""
        SELECT attachment_id, content_hash, kind FROM draft_attachment_inputs
        WHERE draft_id = ? AND kind != 'image' AND purpose != 'excluded'
        ORDER BY rowid LIMIT 1 OFFSET ?
    """, (draft_id, int(match[1]) - 1)).fetchone()
    if row is None or row[2] != "text":
        return ""
    attachment_id, digest, _ = row
    try:
        attachment = attachments.get_attachment(database, attachment_id)
        if attachment["contentHash"] == digest:
            return decode_text(attachments.read_content(database, attachment))
    except (RequestError, ValueError):
        # 생성 시 사용한 파일이 삭제·손상됐다면 작성자 확인이 필요하다.
        pass
    return ""


def source_sentences(database, draft, source):
    if source == "note":
        note_revision, = database.execute("""
            SELECT note_revision FROM writing_request_snapshots WHERE snapshot_id = ?
        """, (draft["snapshotId"],)).fetchone()
        text = library.get_version(database, draft["noteId"], note_revision)["text"]
    else:
        text = attachment_text(database, draft["id"], source)
    return {line for block in markdown_blocks.split(text) for line in sentences(block)}


def current_confirmations(database, draft):
    rows = database.execute("""
        SELECT claim_id, confirmed FROM draft_experience_reviews
        WHERE draft_id = ? AND draft_revision = ?
        GROUP BY claim_id HAVING id = MAX(id)
    """, (draft["id"], draft["revision"]))
    return {claim_id for claim_id, confirmed in rows if confirmed}


def outcomes(database, draft):
    generation = draft["generation"]
    claims = generation["claims"] if generation is not None else []
    issues = []
    if not claims:
        issues.append("missing_claims")
    elif database.execute("""
        SELECT 1 FROM draft_versions WHERE draft_id = ? AND reason = 'generate' AND markdown = ?
    """, (draft["id"], draft["markdown"])).fetchone() is None:
        issues.append("body_changed")

    matches = defaultdict(list)
    claim_texts = {claim["text"].strip() for claim in claims}
    for block in draft["blocks"]:
        for text in set(sentences(block)) & claim_texts:
            matches[text].append(block["id"])

    confirmed = current_confirmations(database, draft)
    originals = {}
    reviewed = []
    for claim in claims:
        text = claim["text"].strip()
        block_ids = matches.get(text, [])
        kind = claim["kind"]
        if not block_ids:
            status = "unlinked"
        elif kind == "technical_fact":
            status = "needs_source"
        elif kind == "opinion":
            status = "opinion"
        elif kind == "illustrative_example":
            status = "example"
        elif claim["id"] in confirmed:
            status = "confirmed"
        else:
            status = "needs_confirmation"
            source, quote = claim["source"], claim["quote"]
            if source is not None and quote is not None and claim["status"] == "matched" and text == quote.strip():
                if source not in originals:
                    originals[source] = source_sentences(database, draft, source)
                if text in originals[source]:
                    status = "original"
        reviewed.append({**claim, "blockIds": block_ids, "status": status,
                         "severity": "BLOCKER" if status in BLOCKING else "INFO"})

    blocked = bool(issues) or any(item["severity"] == "BLOCKER" for item in reviewed)
    return {"revision": draft["revision"], "blocked": blocked, "issues": issues, "claims": reviewed}


def record_confirmation(database, draft, claim_id, confirmed):
    review = outcomes(database, draft)
    claim = next((item for item in review["claims"] if item["id"] == claim_id), None)
    if claim is None:
        raise RequestError("NOT_FOUND", "해당 주장을 찾을 수 없습니다.")
    if claim["status"] not in ("needs_confirmation", "confirmed"):
        raise RequestError("INVALID_PARAMS", "현재 본문에 연결된 확인 필요 경험만 확인할 수 있습니다.")
    if confirmed == (claim["status"] == "confirmed"):
        return review
    database.execute("""
        INSERT INTO draft_experience_reviews (draft_id, draft_revision, claim_id, confirmed, created_at)
        VALUES (?, ?, ?, ?, ?)
    """, (draft["id"], draft["revision"], claim_id, confirmed, int(time())))
    return outcomes(database, draft)
