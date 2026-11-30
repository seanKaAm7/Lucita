import argparse
import json
import sqlite3
import sys
from contextlib import closing
from pathlib import Path


MAX_NOTE_LENGTH = 100_000
MAX_SQLITE_INTEGER = (1 << 63) - 1


class RequestError(Exception):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


def initialize_database(database):
    with database:
        database.execute("""
            CREATE TABLE IF NOT EXISTS working_note (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                text TEXT NOT NULL,
                revision INTEGER NOT NULL CHECK (typeof(revision) = 'integer' AND revision >= 0)
            )
        """)
        database.execute("""
            INSERT OR IGNORE INTO working_note (id, text, revision) VALUES (1, '', 0)
        """)


def get_note(database):
    row = database.execute(
        "SELECT text, revision FROM working_note WHERE id = 1"
    ).fetchone()
    if row is None:
        raise sqlite3.DatabaseError("working_note row is missing")
    text, revision = row
    return {"text": text, "revision": revision}


def save_note(database, text, expected_revision):
    if expected_revision > MAX_SQLITE_INTEGER:
        raise RequestError("CONFLICT", "메모의 저장 버전이 바뀌었습니다.")

    with database:
        updated = database.execute(
            "UPDATE working_note SET text = ?, revision = revision + 1 WHERE id = 1 AND revision = ?",
            (text, expected_revision),
        )
        if updated.rowcount != 1:
            raise RequestError("CONFLICT", "메모의 저장 버전이 바뀌었습니다.")

    return {"text": text, "revision": expected_revision + 1}


def preview_draft(database, revision):
    note = get_note(database)
    if note["revision"] != revision:
        raise RequestError("CONFLICT", "메모의 저장 버전이 바뀌었습니다.")
    if not note["text"].strip():
        raise RequestError("EMPTY_NOTE", "미리볼 메모 내용을 입력하세요.")

    return {"markdown": f"# 메모 미리보기\n\n{note['text']}", "provider": "mock", "revision": revision}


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


def invoke(database, method, params):
    invalid_params = RequestError("INVALID_PARAMS", "요청 매개변수를 확인하세요.")

    if method in ("system.health", "notes.get"):
        if params:
            raise invalid_params
        if method == "system.health":
            return {"version": 1, "provider": "mock"}
        return get_note(database)

    if method == "notes.save":
        if params.keys() != {"text", "expectedRevision"}:
            raise invalid_params
        text = params["text"]
        expected_revision = params["expectedRevision"]
        if not is_utf8_string(text) or len(text) > MAX_NOTE_LENGTH or not is_revision(expected_revision):
            raise invalid_params
        return save_note(database, text, expected_revision)

    if method == "drafts.preview":
        if params.keys() != {"revision"} or not is_revision(params["revision"]):
            raise invalid_params
        return preview_draft(database, params["revision"])

    raise RequestError("METHOD_NOT_FOUND", "등록된 요청 메서드를 사용하세요.")


def reject_constant(value):
    raise ValueError(f"Invalid JSON constant: {value}")


def handle_line(database, line):
    request_id = None
    try:
        try:
            request = json.loads(line.decode("utf-8"), parse_constant=reject_constant)
        except (ValueError, RecursionError):
            raise RequestError("INVALID_REQUEST", "UTF-8 JSON 요청을 보내세요.") from None

        if isinstance(request, dict):
            candidate_id = request.get("id")
            if is_utf8_string(candidate_id) and 1 <= len(candidate_id) <= 64:
                request_id = candidate_id

        if request_id is None or request.keys() != {"id", "method", "params"}:
            raise RequestError("INVALID_REQUEST", "요청 형식을 확인하세요.")
        if not is_utf8_string(request["method"]) or not isinstance(request["params"], dict):
            raise RequestError("INVALID_REQUEST", "요청 메서드와 매개변수 형식을 확인하세요.")

        return {"id": request_id, "result": invoke(database, request["method"], request["params"])}
    except RequestError as error:
        return {"id": request_id, "error": {"code": error.code, "message": str(error)}}
    except sqlite3.Error:
        return {
            "id": request_id,
            "error": {"code": "INTERNAL_ERROR", "message": "메모 저장소를 사용할 수 없습니다."},
        }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--db", type=Path, required=True, help="SQLite 데이터베이스 경로")
    args = parser.parse_args()

    try:
        args.db.parent.mkdir(parents=True, exist_ok=True)
        with closing(sqlite3.connect(args.db)) as database:
            initialize_database(database)
            for line in sys.stdin.buffer:
                response = handle_line(database, line)
                payload = json.dumps(response, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
                sys.stdout.buffer.write(payload + b"\n")
                sys.stdout.buffer.flush()
    except (OSError, sqlite3.Error):
        print("엔진을 실행할 수 없습니다.", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
