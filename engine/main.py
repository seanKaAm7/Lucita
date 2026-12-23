import argparse
import json
import sqlite3
import sys
from contextlib import closing
from pathlib import Path

import ai_service
import attachments
import constraints
import draft_autosave
import draft_history
import draft_preset_changes
import draft_review
import drafts
import library
import style_profiles
import writing
from errors import RequestError


SCHEMA_VERSION = 14
LEGACY_METHODS = {
    "notes.get": "library.get",
    "notes.save": "library.save",
    "drafts.preview": "library.preview",
}


def initialize_database(database):
    # 초안과 사용량의 참조를 유지하면서 스냅샷 테이블을 재구성한다.
    database.execute("PRAGMA foreign_keys = OFF")
    try:
        with database:
            database.execute("BEGIN IMMEDIATE")
            version, = database.execute("PRAGMA user_version").fetchone()
            if not 0 <= version <= SCHEMA_VERSION:
                raise sqlite3.DatabaseError("unsupported schema version")
            if version == 0:
                library.initialize(database)
                writing.initialize(database)
                writing.init_request(database, library.LEGACY_ID)
            if version < 2:
                ai_service.initialize(database)
            if version < 3:
                drafts.initialize(database)
            if version < 4:
                attachments.initialize(database)
            if version < 5:
                drafts.initialize_blocks(database)
            if version < 6:
                draft_history.initialize(database)
            if version < 7:
                style_profiles.initialize(database)
                writing.initialize_style_snapshots(database)
                if database.execute("PRAGMA foreign_key_check").fetchone() is not None:
                    raise sqlite3.IntegrityError("invalid foreign key after migration")
            if version < 8:
                drafts.initialize_generation(database)
            if version < 9:
                writing.initialize_article_types(database)
            if version < 10:
                constraints.initialize(database)
            if version < 11:
                writing.initialize_preset_metadata(database)
            if version < 12:
                draft_preset_changes.initialize(database)
            if version < 13:
                draft_autosave.initialize(database)
            if version < 14:
                draft_review.initialize(database)
                database.execute(f"PRAGMA user_version = {SCHEMA_VERSION}")
            try:
                attachments.recover_files(database)
            except OSError:
                # 첨부 저장소 장애 중에도 메모를 열고 다음 시작 시 정리를 재시도한다.
                pass
    finally:
        database.execute("PRAGMA foreign_keys = ON")


def invoke(database, method, params):
    if method.startswith("ai."):
        return ai_service.invoke(database, method, params)
    if method == "system.health":
        if params:
            raise RequestError("INVALID_PARAMS", "요청 매개변수를 확인하세요.")
        return {"version": 1, "provider": "mock"}
    if method in LEGACY_METHODS:
        if "noteId" in params:
            raise RequestError("INVALID_PARAMS", "요청 매개변수를 확인하세요.")
        result = library.invoke(
            database, LEGACY_METHODS[method], {**params, "noteId": library.LEGACY_ID}, writing.init_request,
        )
        result.pop("id", None)
        return result
    if method.startswith("drafts."):
        return drafts.invoke(database, method, params)
    if method.startswith("attachments."):
        return attachments.invoke(database, method, params)
    if method.startswith("style."):
        return style_profiles.invoke(database, method, params)
    if method.startswith("library."):
        return library.invoke(database, method, params, writing.init_request, writing.snapshot_current_request)
    if method.startswith(("presets.", "requests.")):
        return writing.invoke(database, method, params)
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
            if library.is_utf8_string(candidate_id) and 1 <= len(candidate_id) <= 64:
                request_id = candidate_id

        if request_id is None or request.keys() != {"id", "method", "params"}:
            raise RequestError("INVALID_REQUEST", "요청 형식을 확인하세요.")
        if not library.is_utf8_string(request["method"]) or not isinstance(request["params"], dict):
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
