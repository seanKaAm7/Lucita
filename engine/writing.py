from time import time
from uuid import uuid4

import constraints
from ai_constraint_inputs import Exclusions
from article_schema import ARTICLE_TYPES
from errors import RequestError
from library import MAX_SQLITE_INTEGER, get_note, is_revision, is_utf8_string


MAX_TEXT_LENGTH = 8_000
MAX_DESCRIPTION_LENGTH = 500
MAX_SAFE_INTEGER = (1 << 53) - 1
PRESERVE_ARTICLE_TYPE = object()
PRESERVE_CONSTRAINTS = object()
PRESERVE_DESCRIPTION = object()

PRESET_VERSION_FIELDS = ("version", "name", "articleType", "createdAt", "restoredFrom")

CURRENT_PRESETS = """
    SELECT p.id, v.name, v.rules, v.version, p.archived, p.is_default, v.article_type,
           v.description, v.created_at, v.restored_from
    FROM writing_presets AS p
    JOIN writing_preset_versions AS v ON v.preset_id = p.id AND v.version = (
        SELECT MAX(version) FROM writing_preset_versions WHERE preset_id = p.id
    )
"""

REQUEST_VERSIONS = """
    SELECT r.revision, r.must_include, r.exclude, r.instructions,
           r.preset_id, r.preset_version, v.name, v.rules, r.article_type, v.article_type
    FROM writing_requests AS r
    LEFT JOIN writing_preset_versions AS v
        ON v.preset_id = r.preset_id AND v.version = r.preset_version
    WHERE r.note_id = ?
"""


def initialize(database):
    database.execute("""
        CREATE TABLE IF NOT EXISTS writing_presets (
            id TEXT PRIMARY KEY NOT NULL,
            archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
            is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)),
            CHECK (archived = 0 OR is_default = 0)
        )
    """)
    database.execute("""
        CREATE UNIQUE INDEX IF NOT EXISTS writing_presets_one_default
        ON writing_presets (is_default) WHERE is_default = 1
    """)
    database.execute("""
        CREATE TABLE IF NOT EXISTS writing_preset_versions (
            preset_id TEXT NOT NULL REFERENCES writing_presets (id),
            version INTEGER NOT NULL CHECK (typeof(version) = 'integer' AND version >= 1),
            name TEXT NOT NULL,
            rules TEXT NOT NULL,
            PRIMARY KEY (preset_id, version)
        )
    """)
    database.execute("""
        CREATE TABLE IF NOT EXISTS writing_requests (
            note_id TEXT NOT NULL REFERENCES library_notes (id),
            revision INTEGER NOT NULL CHECK (typeof(revision) = 'integer' AND revision >= 0),
            must_include TEXT NOT NULL,
            exclude TEXT NOT NULL,
            instructions TEXT NOT NULL,
            preset_id TEXT,
            preset_version INTEGER,
            PRIMARY KEY (note_id, revision),
            FOREIGN KEY (preset_id, preset_version) REFERENCES writing_preset_versions (preset_id, version),
            CHECK ((preset_id IS NULL) = (preset_version IS NULL))
        )
    """)
    database.execute("""
        CREATE TABLE IF NOT EXISTS writing_request_snapshots (
            snapshot_id TEXT PRIMARY KEY NOT NULL,
            note_id TEXT NOT NULL,
            note_revision INTEGER NOT NULL,
            request_revision INTEGER NOT NULL,
            UNIQUE (note_id, note_revision, request_revision),
            FOREIGN KEY (note_id, note_revision) REFERENCES library_note_versions (note_id, revision),
            FOREIGN KEY (note_id, request_revision) REFERENCES writing_requests (note_id, revision)
        )
    """)


def initialize_style_snapshots(database):
    database.execute("""
        CREATE TABLE writing_request_snapshots_v7 (
            snapshot_id TEXT PRIMARY KEY NOT NULL,
            note_id TEXT NOT NULL,
            note_revision INTEGER NOT NULL,
            request_revision INTEGER NOT NULL,
            style_version INTEGER NOT NULL REFERENCES writing_style_versions (version),
            UNIQUE (note_id, note_revision, request_revision, style_version),
            FOREIGN KEY (note_id, note_revision) REFERENCES library_note_versions (note_id, revision),
            FOREIGN KEY (note_id, request_revision) REFERENCES writing_requests (note_id, revision)
        )
    """)
    database.execute("""
        INSERT INTO writing_request_snapshots_v7 (snapshot_id, note_id, note_revision, request_revision, style_version)
        SELECT snapshot_id, note_id, note_revision, request_revision, 0 FROM writing_request_snapshots
    """)
    database.execute("DROP TABLE writing_request_snapshots")
    database.execute("ALTER TABLE writing_request_snapshots_v7 RENAME TO writing_request_snapshots")


def initialize_article_types(database):
    preset_types = ", ".join("'" + name.replace("'", "''") + "'" for name in ARTICLE_TYPES)
    database.execute(f"""
        ALTER TABLE writing_preset_versions ADD COLUMN article_type TEXT
        CHECK (article_type IN ({preset_types}))
    """)
    database.execute(f"""
        ALTER TABLE writing_requests ADD COLUMN article_type TEXT
        CHECK (article_type IN ({preset_types}, 'auto'))
    """)


def initialize_preset_metadata(database):
    database.execute(f"""
        ALTER TABLE writing_preset_versions ADD COLUMN description TEXT NOT NULL DEFAULT ''
        CHECK (length(description) <= {MAX_DESCRIPTION_LENGTH})
    """)
    database.execute("""
        ALTER TABLE writing_preset_versions ADD COLUMN created_at INTEGER
        CHECK (created_at >= 0)
    """)
    database.execute("""
        ALTER TABLE writing_preset_versions ADD COLUMN restored_from INTEGER
        CHECK (restored_from >= 1 AND restored_from < version)
    """)


def init_request(database, note_id):
    default = database.execute("""
        SELECT p.id, MAX(v.version)
        FROM writing_presets AS p
        JOIN writing_preset_versions AS v ON v.preset_id = p.id
        WHERE p.is_default = 1
        GROUP BY p.id
    """).fetchone()
    preset_id, preset_version = default or (None, None)
    database.execute("""
        INSERT INTO writing_requests
            (note_id, revision, must_include, exclude, instructions, preset_id, preset_version)
        VALUES (?, 0, '', '', '', ?, ?)
        ON CONFLICT (note_id, revision) DO NOTHING
    """, (note_id, preset_id, preset_version))


def preset_result(row):
    preset_id, name, rules, version, archived, is_default, article_type, description, created_at, restored_from = row
    return {
        "id": preset_id, "name": name, "rules": rules, "version": version,
        "archived": bool(archived), "isDefault": bool(is_default), "articleType": article_type,
        "description": description, "createdAt": created_at, "restoredFrom": restored_from,
    }


def get_preset(database, preset_id):
    row = database.execute(CURRENT_PRESETS + " WHERE p.id = ?", (preset_id,)).fetchone()
    if row is None:
        raise RequestError("NOT_FOUND", "작성 프리셋을 찾을 수 없습니다.")
    return preset_result(row)


def create_preset(database, name, rules, article_type=None, *, description=""):
    preset_id = uuid4().hex
    database.execute("INSERT INTO writing_presets (id) VALUES (?)", (preset_id,))
    insert_preset_version(database, preset_id, 1, name, rules, article_type, description)
    return get_preset(database, preset_id)


def insert_preset_version(database, preset_id, version, name, rules, article_type, description, *, restored_from=None):
    database.execute("""
        INSERT INTO writing_preset_versions
            (preset_id, version, name, rules, article_type, description, created_at, restored_from)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    """, (preset_id, version, name, rules, article_type, description, int(time()), restored_from))


def check_preset_version(database, preset_id, expected_version):
    current = get_preset(database, preset_id)
    if current["version"] != expected_version or expected_version >= MAX_SAFE_INTEGER:
        raise RequestError("CONFLICT", "작성 프리셋의 저장 버전이 바뀌었습니다.")
    return current


def edit_preset(database, preset_id, name, rules, expected_version,
                article_type=PRESERVE_ARTICLE_TYPE, *, description=PRESERVE_DESCRIPTION):
    current = check_preset_version(database, preset_id, expected_version)
    if article_type is PRESERVE_ARTICLE_TYPE:
        article_type = current["articleType"]
    if description is PRESERVE_DESCRIPTION:
        description = current["description"]
    insert_preset_version(database, preset_id, expected_version + 1, name, rules, article_type, description)
    return get_preset(database, preset_id)


def list_preset_versions(database, preset_id):
    rows = database.execute("""
        SELECT version, name, article_type, created_at, restored_from
        FROM writing_preset_versions WHERE preset_id = ? ORDER BY version DESC
    """, (preset_id,)).fetchall()
    if not rows:
        raise RequestError("NOT_FOUND", "작성 프리셋을 찾을 수 없습니다.")
    return [dict(zip(PRESET_VERSION_FIELDS, row)) for row in rows]


def read_preset_version(database, preset_id, version):
    row = database.execute("""
        SELECT version, name, article_type, created_at, restored_from, preset_id, description, rules
        FROM writing_preset_versions WHERE preset_id = ? AND version = ?
    """, (preset_id, version)).fetchone()
    if row is None:
        raise RequestError("NOT_FOUND", "작성 프리셋 버전을 찾을 수 없습니다.")
    return dict(zip((*PRESET_VERSION_FIELDS, "id", "description", "rules"), row))


def restore_preset(database, preset_id, version, expected_version):
    check_preset_version(database, preset_id, expected_version)
    if version == expected_version:
        raise RequestError("INVALID_PARAMS", "이전 프리셋 버전을 선택하세요.")
    previous = read_preset_version(database, preset_id, version)
    insert_preset_version(
        database, preset_id, expected_version + 1,
        previous["name"], previous["rules"], previous["articleType"], previous["description"], restored_from=version,
    )
    return get_preset(database, preset_id)


def archive_preset(database, preset_id, archived):
    updated = database.execute("""
        UPDATE writing_presets SET archived = ?, is_default = CASE WHEN ? THEN 0 ELSE is_default END
        WHERE id = ?
    """, (archived, archived, preset_id))
    if updated.rowcount == 0:
        raise RequestError("NOT_FOUND", "작성 프리셋을 찾을 수 없습니다.")
    return get_preset(database, preset_id)


def default_preset(database, preset_id):
    if preset_id is not None and get_preset(database, preset_id)["archived"]:
        raise RequestError("INVALID_PARAMS", "보관된 프리셋을 기본값으로 지정할 수 없습니다.")
    database.execute("UPDATE writing_presets SET is_default = 0 WHERE is_default = 1")
    if preset_id is not None:
        database.execute("UPDATE writing_presets SET is_default = 1 WHERE id = ?", (preset_id,))
    return {"id": preset_id}


def get_request(database, note_id, revision=None):
    if revision is None:
        row = database.execute(REQUEST_VERSIONS + " ORDER BY r.revision DESC LIMIT 1", (note_id,)).fetchone()
    else:
        row = database.execute(REQUEST_VERSIONS + " AND r.revision = ?", (note_id, revision)).fetchone()
    if row is None:
        raise RequestError("NOT_FOUND", "메모의 작성 요청을 찾을 수 없습니다.")

    (revision, must_include, exclude, instructions, preset_id, preset_version,
     preset_name, preset_rules, article_type, preset_article_type) = row
    return {
        "noteId": note_id, "revision": revision, "mustInclude": must_include, "exclude": exclude,
        "instructions": instructions, "presetId": preset_id, "presetVersion": preset_version,
        "presetName": preset_name, "presetRules": preset_rules,
        "articleType": article_type, "presetArticleType": preset_article_type,
        "constraints": constraints.get_items(database, note_id, revision),
    }


def save_request(database, note_id, expected_revision, must_include, exclude, instructions, preset_id, preset_version,
                 article_type=PRESERVE_ARTICLE_TYPE, *, constraint_items=PRESERVE_CONSTRAINTS):
    current = get_request(database, note_id)
    if current["revision"] != expected_revision or expected_revision == MAX_SQLITE_INTEGER:
        raise RequestError("CONFLICT", "작성 요청의 저장 버전이 바뀌었습니다.")
    if preset_id is not None:
        version = None if preset_version > MAX_SQLITE_INTEGER else database.execute("""
            SELECT 1 FROM writing_preset_versions WHERE preset_id = ? AND version = ?
        """, (preset_id, preset_version)).fetchone()
        if version is None:
            raise RequestError("NOT_FOUND", "작성 프리셋 버전을 찾을 수 없습니다.")

    if article_type is PRESERVE_ARTICLE_TYPE:
        article_type = current["articleType"]
    if constraint_items is PRESERVE_CONSTRAINTS:
        constraint_items = current["constraints"]
    constraints.validate_request(
        {"constraints": constraint_items, "mustInclude": must_include, "exclude": exclude},
        get_note(database, note_id)["text"],
    )
    revision = expected_revision + 1
    database.execute("""
        INSERT INTO writing_requests
            (note_id, revision, must_include, exclude, instructions, preset_id, preset_version, article_type)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    """, (note_id, revision, must_include, exclude, instructions, preset_id, preset_version, article_type))
    constraints.save_items(database, note_id, revision, constraint_items)
    return get_request(database, note_id, revision)


def snapshot_request(database, note_id, note_revision, request_revision, *, style_version=0):
    identity = (note_id, note_revision, request_revision, style_version)
    previous = None
    if max(note_revision, request_revision) <= MAX_SQLITE_INTEGER:
        previous = database.execute("""
            SELECT snapshot_id FROM writing_request_snapshots
            WHERE note_id = ? AND note_revision = ? AND request_revision = ? AND style_version = ?
        """, identity).fetchone()
    if previous:
        snapshot_id, = previous
        request = get_request(database, note_id, request_revision)
    else:
        note = get_note(database, note_id)
        request = get_request(database, note_id)
        if note["revision"] != note_revision or request["revision"] != request_revision:
            raise RequestError("CONFLICT", "메모 또는 작성 요청의 저장 버전이 바뀌었습니다.")
        snapshot_id = uuid4().hex
        database.execute("""
            INSERT INTO writing_request_snapshots (snapshot_id, note_id, note_revision, request_revision, style_version)
            VALUES (?, ?, ?, ?, ?)
        """, (snapshot_id, *identity))

    request.pop("revision")
    return {"snapshotId": snapshot_id, "noteRevision": note_revision, "requestRevision": request_revision, **request}


def snapshot_current_request(database, note_id, note_revision):
    request = get_request(database, note_id)
    return snapshot_request(database, note_id, note_revision, request["revision"])


def get_snapshot_request(database, snapshot_id):
    note_id, request_revision, style_version = database.execute("""
        SELECT note_id, request_revision, style_version FROM writing_request_snapshots WHERE snapshot_id = ?
    """, (snapshot_id,)).fetchone()
    return {**get_request(database, note_id, request_revision), "styleVersion": style_version}


def effective_article_type(request):
    article_type = request["articleType"]
    if article_type == "auto":
        return None
    return request["presetArticleType"] if article_type is None else article_type


def preview_from_writing_settings(database, note_id, expected_revision):
    request = get_request(database, note_id)
    if request["revision"] != expected_revision:
        raise RequestError("CONFLICT", "작성 요청의 저장 버전이 바뀌었습니다.")
    try:
        rules = Exclusions(request).mask(request["presetRules"] or "")
    except RequestError as error:
        if error.code != "CONSTRAINT_CONFLICT":
            raise
        rules = ""
    if len(rules) > MAX_TEXT_LENGTH:
        rules = ""
    return {"rules": rules, "articleType": effective_article_type(request)}


def save_from_writing_settings(database, note_id, expected_revision, name, include_rules, include_article_type):
    if not (include_rules or include_article_type):
        raise RequestError("INVALID_PARAMS", "새 프리셋으로 복사할 설정을 선택하세요.")
    settings = preview_from_writing_settings(database, note_id, expected_revision)
    rules = settings["rules"] if include_rules else ""
    article_type = settings["articleType"] if include_article_type else None
    return create_preset(database, name, rules, article_type)


def valid_id(value):
    return is_utf8_string(value) and 1 <= len(value) <= 64


def valid_name(value):
    return is_utf8_string(value) and len(value) <= 80 and bool(value.strip())


def valid_settings_text(value):
    return is_utf8_string(value) and len(value) <= MAX_TEXT_LENGTH


def valid_description(value):
    return is_utf8_string(value) and len(value) <= MAX_DESCRIPTION_LENGTH


def valid_flag(value):
    return type(value) is bool


def valid_safe_revision(value):
    return is_revision(value) and value <= MAX_SAFE_INTEGER


def valid_version(value):
    return is_revision(value) and value >= 1


def valid_safe_version(value):
    return valid_safe_revision(value) and value >= 1


def list_presets(database):
    return [preset_result(row) for row in database.execute(CURRENT_PRESETS + " ORDER BY p.rowid")]


# 매개변수 순서는 아래 핸들러의 인수 순서와 같다.
OPERATIONS = {
    "presets.list": (list_presets, {}),
    "presets.create": (create_preset, {"name": valid_name, "rules": valid_settings_text}),
    "presets.edit": (edit_preset, {
        "id": valid_id, "name": valid_name, "rules": valid_settings_text, "expectedVersion": valid_version,
    }),
    "presets.versions": (list_preset_versions, {"id": valid_id}),
    "presets.version": (read_preset_version, {"id": valid_id, "version": valid_safe_version}),
    "presets.restore": (restore_preset, {"id": valid_id, "version": valid_safe_version, "expectedVersion": valid_safe_version}),
    "presets.previewFromWritingSettings": (preview_from_writing_settings, {
        "noteId": valid_id, "expectedRevision": valid_safe_revision,
    }),
    "presets.saveFromWritingSettings": (save_from_writing_settings, {
        "noteId": valid_id, "expectedRevision": valid_safe_revision, "name": valid_name,
        "includeRules": valid_flag, "includeArticleType": valid_flag,
    }),
    "presets.archive": (archive_preset, {"id": valid_id, "archived": valid_flag}),
    "presets.default": (default_preset, {"id": lambda value: value is None or valid_id(value)}),
    "requests.get": (get_request, {"noteId": valid_id}),
    "requests.save": (save_request, {
        "noteId": valid_id, "expectedRevision": is_revision, "mustInclude": valid_settings_text,
        "exclude": valid_settings_text, "instructions": valid_settings_text,
        "presetId": lambda value: value is None or valid_id(value),
        "presetVersion": lambda value: value is None or valid_version(value),
    }),
    "requests.snapshot": (snapshot_request, {
        "noteId": valid_id, "noteRevision": is_revision, "requestRevision": is_revision,
    }),
}

READ_OPERATIONS = {"presets.list", "presets.versions", "presets.version", "presets.previewFromWritingSettings", "requests.get"}


ARTICLE_TYPE_FIELDS = {
    "presets.create": ARTICLE_TYPES,
    "presets.edit": ARTICLE_TYPES,
    "requests.save": (*ARTICLE_TYPES, "auto"),
}


def invoke(database, method, params):
    if method not in OPERATIONS:
        raise RequestError("METHOD_NOT_FOUND", "등록된 요청 메서드를 사용하세요.")
    handler, fields = OPERATIONS[method]
    optional_fields = {}
    if method in ARTICLE_TYPE_FIELDS:
        optional_fields["articleType"] = "article_type", lambda value: value is None or value in ARTICLE_TYPE_FIELDS[method]
    if method in {"presets.create", "presets.edit"}:
        optional_fields["description"] = "description", valid_description
    if method == "requests.save":
        optional_fields["constraints"] = "constraint_items", constraints.valid_items
    if not fields.keys() <= params.keys() <= fields.keys() | optional_fields.keys():
        raise RequestError("INVALID_PARAMS", "요청 매개변수를 확인하세요.")
    options = {}
    for key, (argument, validate) in optional_fields.items():
        if key in params:
            if not validate(params[key]):
                raise RequestError("INVALID_PARAMS", "요청 매개변수를 확인하세요.")
            options[argument] = params[key]
    if not all(validate(params[field]) for field, validate in fields.items()):
        raise RequestError("INVALID_PARAMS", "요청 매개변수를 확인하세요.")
    if method == "requests.save" and (params["presetId"] is None) != (params["presetVersion"] is None):
        raise RequestError("INVALID_PARAMS", "프리셋 ID와 버전을 함께 지정하세요.")

    arguments = [params[field] for field in fields]
    # 다른 연결의 저장이 검증과 변경 사이에 끼어들지 않게 한다.
    database.execute("BEGIN" if method in READ_OPERATIONS else "BEGIN IMMEDIATE")
    with database:
        return handler(database, *arguments, **options)
