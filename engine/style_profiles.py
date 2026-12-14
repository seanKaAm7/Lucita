"""개인 문체 프로필의 불변 저장 버전."""
import json

from errors import RequestError
from library import MAX_SQLITE_INTEGER, is_revision, is_utf8_string


MAX_RULES_LENGTH = 8_000
MAX_EXAMPLES = 5
MAX_EXAMPLE_LENGTH = 2_000


def initialize(database):
    database.execute("""
        CREATE TABLE writing_style_versions (
            version INTEGER PRIMARY KEY CHECK (version >= 0),
            rules TEXT NOT NULL,
            examples_json TEXT NOT NULL
        )
    """)
    database.execute("INSERT INTO writing_style_versions VALUES (0, '', '[]')")


def get_profile(database, version=None):
    if version is None:
        row = database.execute("""
            SELECT version, rules, examples_json FROM writing_style_versions ORDER BY version DESC LIMIT 1
        """).fetchone()
    else:
        row = database.execute("""
            SELECT version, rules, examples_json FROM writing_style_versions WHERE version = ?
        """, (version,)).fetchone()
    if row is None:
        raise RequestError("NOT_FOUND", "문체 프로필 버전을 찾을 수 없습니다.")
    version, rules, examples_json = row
    return {"version": version, "rules": rules, "examples": json.loads(examples_json)}


def valid_version(value):
    return is_revision(value) and value <= MAX_SQLITE_INTEGER


def valid_examples(value):
    return isinstance(value, list) and len(value) <= MAX_EXAMPLES and all(
        is_utf8_string(example) and len(example) <= MAX_EXAMPLE_LENGTH and example.strip()
        for example in value
    )


def save_profile(database, expected_version, rules, examples):
    with database:
        database.execute("BEGIN IMMEDIATE")
        current_version, = database.execute("SELECT MAX(version) FROM writing_style_versions").fetchone()
        if current_version != expected_version or current_version == MAX_SQLITE_INTEGER:
            raise RequestError("CONFLICT", "문체 프로필의 저장 버전이 바뀌었습니다.")
        version = current_version + 1
        database.execute("""
            INSERT INTO writing_style_versions (version, rules, examples_json) VALUES (?, ?, ?)
        """, (version, rules, json.dumps(examples, ensure_ascii=False)))
    return {"version": version, "rules": rules, "examples": examples}


def invoke(database, method, params):
    if method == "style.get":
        if not params:
            return get_profile(database)
        if params.keys() == {"version"} and valid_version(params["version"]):
            return get_profile(database, params["version"])
    elif method == "style.versions":
        if not params:
            return [version for version, in database.execute("SELECT version FROM writing_style_versions ORDER BY version DESC")]
    elif method == "style.save":
        if (params.keys() == {"expectedVersion", "rules", "examples"}
                and valid_version(params["expectedVersion"])
                and is_utf8_string(params["rules"]) and len(params["rules"]) <= MAX_RULES_LENGTH
                and valid_examples(params["examples"])):
            return save_profile(database, params["expectedVersion"], params["rules"], params["examples"])
    else:
        raise RequestError("METHOD_NOT_FOUND", "등록된 요청 메서드를 사용하세요.")
    raise RequestError("INVALID_PARAMS", "문체 규칙은 8000자, 예시는 최대 5개 각 2000자까지 입력하세요.")
