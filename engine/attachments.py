import base64
import binascii
import hashlib
import os
import re
import stat
from pathlib import Path
from uuid import uuid4

import attachment_formats
import library
from errors import RequestError


MAX_FILE_BYTES = 4 * 1024 * 1024
MAX_GENERATION_BYTES = 8 * 1024 * 1024
MAX_BASE64_CHARS = 4 * ((MAX_FILE_BYTES + 2) // 3)
MAX_PLACEMENT_LENGTH = 500
TEXT_SUFFIXES = {".txt", ".md", ".markdown", ".rst", ".log", ".csv", ".tsv"}
CODE_SUFFIXES = {
    ".py", ".js", ".mjs", ".cjs", ".ts", ".jsx", ".tsx", ".css", ".json", ".yml", ".yaml", ".toml",
    ".sh", ".bash", ".zsh", ".sql", ".c", ".h", ".cpp", ".hpp", ".cs", ".java", ".kt", ".swift",
    ".rs", ".go", ".rb", ".php", ".lua", ".r", ".dart", ".xml", ".diff", ".patch",
}
PURPOSES = ("body", "reference", "excluded")
ASSET_ID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
FILENAMES_CONTROL = re.compile(r"[\x00-\x1f\x7f-\x9f]")
FIELDS = (
    "id", "noteId", "revision", "kind", "originalName", "contentHash", "byteSize", "mediaType",
    "purpose", "placementHint", "rightsStatus",
)
COLUMNS = "id, note_id, revision, kind, original_name, content_hash, byte_size, media_type, purpose, placement_hint, rights_status"
PARAMETER_KEYS = {
    "attachments.import": {"noteId", "originalName", "dataBase64"},
    "attachments.list": {"noteId"},
    "attachments.preview": {"id"},
    "attachments.update": {"id", "expectedRevision", "purpose", "placementHint"},
    "attachments.remove": {"id", "expectedRevision"},
}


def initialize(database):
    database.execute("""
        CREATE TABLE attachments (
            id TEXT PRIMARY KEY NOT NULL,
            note_id TEXT NOT NULL REFERENCES library_notes(id),
            revision INTEGER NOT NULL DEFAULT 1 CHECK (typeof(revision) = 'integer' AND revision > 0),
            kind TEXT NOT NULL CHECK (kind IN ('image', 'text', 'code')),
            original_name TEXT NOT NULL,
            content_hash TEXT NOT NULL,
            byte_size INTEGER NOT NULL,
            media_type TEXT NOT NULL,
            purpose TEXT NOT NULL DEFAULT 'reference' CHECK (purpose IN ('body', 'reference', 'excluded')),
            placement_hint TEXT NOT NULL DEFAULT '',
            rights_status TEXT NOT NULL DEFAULT 'unconfirmed'
                CHECK (rights_status IN ('unconfirmed', 'userConfirmed', 'verified', 'restricted'))
        )
    """)
    database.execute("CREATE INDEX attachments_by_note ON attachments(note_id)")
    database.execute("""
        CREATE TABLE draft_attachment_inputs (
            draft_id TEXT NOT NULL REFERENCES drafts(id),
            attachment_id TEXT NOT NULL,
            revision INTEGER NOT NULL,
            kind TEXT NOT NULL,
            content_hash TEXT NOT NULL,
            purpose TEXT NOT NULL,
            placement_hint TEXT NOT NULL,
            PRIMARY KEY (draft_id, attachment_id)
        )
    """)


def storage_error():
    return RequestError("ATTACHMENT_STORAGE_ERROR", "비공개 첨부 저장소를 사용할 수 없습니다.")


def attachment_directory(database, *, create=False):
    location = next(row[2] for row in database.execute("PRAGMA database_list") if row[1] == "main")
    if not location:
        return None
    path = Path(location)
    directory = path.with_name(path.name + ".attachments")
    if create:
        directory.mkdir(mode=0o700, exist_ok=True)
    try:
        mode = directory.lstat().st_mode
    except FileNotFoundError:
        return None
    if not stat.S_ISDIR(mode) or mode & 0o077:
        raise OSError("attachment store is not a private directory")
    return directory


def require_directory(database, *, create=False):
    directory = attachment_directory(database, create=create)
    if directory is None:
        raise OSError("attachment store is missing")
    return directory


def sync_directory(directory):
    descriptor = os.open(directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(descriptor)
    finally:
        os.close(descriptor)


def recover_files(database):
    # 초기화는 DB 쓰기 잠금 아래에서 실행된다. 활성 가져오기·삭제와 경합하지 않는다.
    directory = attachment_directory(database)
    if directory is None:
        return
    known = {row[0] for row in database.execute("SELECT id FROM attachments")}
    for entry in directory.iterdir():
        name = entry.name
        if not (entry.is_file() or entry.is_symlink()):
            continue
        if name.startswith(".pending-") and ASSET_ID.fullmatch(name.removeprefix(".pending-")):
            entry.unlink(missing_ok=True)
        elif name.startswith(".removed-") and ASSET_ID.fullmatch(name.removeprefix(".removed-")):
            attachment_id = name.removeprefix(".removed-")
            destination = directory / attachment_id
            if attachment_id in known and not destination.exists():
                entry.replace(destination)
            else:
                entry.unlink(missing_ok=True)
        elif ASSET_ID.fullmatch(name) and name not in known:
            entry.unlink(missing_ok=True)


def get_attachment(database, attachment_id):
    row = database.execute(f"SELECT {COLUMNS} FROM attachments WHERE id = ?", (attachment_id,)).fetchone()
    if row is None:
        raise RequestError("NOT_FOUND", "첨부 자료를 찾을 수 없습니다.")
    return dict(zip(FIELDS, row))


def list_attachments(database, note_id):
    library.get_note(database, note_id)
    rows = database.execute(f"SELECT {COLUMNS} FROM attachments WHERE note_id = ? ORDER BY rowid", (note_id,))
    return [dict(zip(FIELDS, row)) for row in rows]


def decode_upload(encoded):
    if not isinstance(encoded, str):
        raise RequestError("INVALID_PARAMS", "첨부 자료 내용을 확인하세요.")
    if len(encoded) > MAX_BASE64_CHARS:
        raise RequestError("ATTACHMENT_TOO_LARGE", "첨부할 파일은 4 MiB 이하여야 합니다.")
    try:
        data = base64.b64decode(encoded, validate=True)
    except (binascii.Error, ValueError):
        raise RequestError("INVALID_PARAMS", "첨부 자료 내용을 확인하세요.") from None
    if len(data) > MAX_FILE_BYTES:
        raise RequestError("ATTACHMENT_TOO_LARGE", "첨부할 파일은 4 MiB 이하여야 합니다.")
    return data


def detect_format(name, data):
    suffix = Path(name).suffix.lower()
    if suffix == ".png" and attachment_formats.valid_png(data):
        return "image", "image/png"
    if suffix in (".jpg", ".jpeg") and attachment_formats.valid_jpeg(data):
        return "image", "image/jpeg"
    if suffix in TEXT_SUFFIXES or suffix in CODE_SUFFIXES:
        try:
            attachment_formats.decode_text(data)
        except ValueError:
            pass
        else:
            return ("code" if suffix in CODE_SUFFIXES else "text"), "text/plain"
    raise RequestError("ATTACHMENT_UNSUPPORTED", "지원하는 PNG, JPEG 또는 UTF-8 텍스트·코드 파일을 선택하세요.")


def discard_file(path):
    if path is not None:
        try:
            path.unlink(missing_ok=True)
        except OSError:
            # 다음 시작 시 비공개 디렉터리에서 다시 정리한다.
            pass


def import_attachment(database, note_id, original_name, data):
    kind, media_type = detect_format(original_name, data)
    content_hash = hashlib.sha256(data).hexdigest()
    attachment_id = str(uuid4())
    temporary = None
    destination = None
    moved = False
    try:
        with database:
            database.execute("BEGIN IMMEDIATE")
            library.get_note(database, note_id)
            directory = require_directory(database, create=True)
            temporary = directory / f".pending-{attachment_id}"
            destination = directory / attachment_id
            descriptor = os.open(temporary, os.O_RDWR | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
            with os.fdopen(descriptor, "w+b") as stream:
                stream.write(data)
                stream.flush()
                os.fsync(stream.fileno())
                stream.seek(0)
                if hashlib.sha256(stream.read(MAX_FILE_BYTES + 1)).hexdigest() != content_hash:
                    raise OSError("attachment copy failed checksum")
            temporary.replace(destination)
            moved = True
            sync_directory(directory)
            database.execute("""
                INSERT INTO attachments (id, note_id, kind, original_name, content_hash, byte_size, media_type)
                VALUES (?, ?, ?, ?, ?, ?, ?)
            """, (attachment_id, note_id, kind, original_name, content_hash, len(data), media_type))
            result = get_attachment(database, attachment_id)
    except OSError:
        if moved:
            discard_file(destination)
        raise storage_error() from None
    except BaseException:
        if moved:
            discard_file(destination)
        raise
    finally:
        discard_file(temporary)
    return result


def check_expected(attachment, expected_revision):
    if attachment["revision"] != expected_revision:
        raise RequestError("CONFLICT", "첨부 자료의 저장 버전이 바뀌었습니다.")


def update_attachment(database, attachment_id, expected_revision, purpose, placement_hint):
    with database:
        database.execute("BEGIN IMMEDIATE")
        check_expected(get_attachment(database, attachment_id), expected_revision)
        database.execute("""
            UPDATE attachments SET revision = revision + 1, purpose = ?, placement_hint = ? WHERE id = ?
        """, (purpose, placement_hint, attachment_id))
        return get_attachment(database, attachment_id)


def remove_attachment(database, attachment_id, expected_revision):
    original = None
    removed = None
    moved = False
    try:
        with database:
            database.execute("BEGIN IMMEDIATE")
            attachment = get_attachment(database, attachment_id)
            check_expected(attachment, expected_revision)
            directory = require_directory(database)
            if not ASSET_ID.fullmatch(attachment["id"]):
                raise OSError("invalid managed attachment identifier")
            original = directory / attachment["id"]
            removed = directory / f".removed-{attachment['id']}"
            try:
                original.replace(removed)
            except FileNotFoundError:
                pass
            else:
                moved = True
                sync_directory(directory)
            database.execute("DELETE FROM attachments WHERE id = ?", (attachment_id,))
    except BaseException as error:
        if moved:
            try:
                removed.replace(original)
            except OSError:
                pass
        if isinstance(error, OSError):
            raise storage_error() from None
        raise
    discard_file(removed)
    return {"ok": True}


def read_content(database, attachment):
    attachment_id = attachment["id"]
    try:
        if not ASSET_ID.fullmatch(attachment_id):
            raise OSError("invalid managed attachment identifier")
        path = require_directory(database) / attachment_id
        descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(descriptor, "rb") as stream:
            if not stat.S_ISREG(os.fstat(stream.fileno()).st_mode):
                raise OSError("attachment is not a regular file")
            data = stream.read(MAX_FILE_BYTES + 1)
        if len(data) != attachment["byteSize"] or len(data) > MAX_FILE_BYTES:
            raise OSError("attachment size mismatch")
        if hashlib.sha256(data).hexdigest() != attachment["contentHash"]:
            raise OSError("attachment checksum mismatch")
        return data
    except OSError:
        raise RequestError("ATTACHMENT_READ_FAILED", "저장된 첨부 파일을 확인할 수 없습니다.") from None


def preview_attachment(database, attachment_id):
    with database:
        database.execute("BEGIN IMMEDIATE")
        attachment = get_attachment(database, attachment_id)
        content = read_content(database, attachment)
    return {"mediaType": attachment["mediaType"], "dataBase64": base64.b64encode(content).decode("ascii")}


def capture_generation_inputs(database, note_id):
    records = list_attachments(database, note_id)
    selected = [item for item in records if item["kind"] != "image" and item["purpose"] != "excluded"]
    if sum(item["byteSize"] for item in selected) > MAX_GENERATION_BYTES:
        raise RequestError("ATTACHMENT_CONTEXT_TOO_LARGE", "생성에 사용할 텍스트와 코드 첨부는 합계 8 MiB 이하여야 합니다.")
    sources = [
        {"kind": item["kind"], "purpose": item["purpose"], "placementHint": item["placementHint"],
         "content": attachment_formats.decode_text(read_content(database, item))}
        for item in selected
    ]
    return records, sources


def record_generation_inputs(database, draft_id, records):
    database.executemany("""
        INSERT INTO draft_attachment_inputs (draft_id, attachment_id, revision, kind, content_hash, purpose, placement_hint)
        VALUES (?, ?, ?, ?, ?, ?, ?)
    """, (
        (draft_id, item["id"], item["revision"], item["kind"], item["contentHash"], item["purpose"], item["placementHint"])
        for item in records
    ))


def invoke(database, method, params):
    if method not in PARAMETER_KEYS:
        raise RequestError("METHOD_NOT_FOUND", "지원하지 않는 첨부 기능입니다.")
    invalid_params = RequestError("INVALID_PARAMS", "첨부 요청 입력을 확인하세요.")
    if params.keys() != PARAMETER_KEYS[method]:
        raise invalid_params
    identifier = params["noteId"] if method in ("attachments.list", "attachments.import") else params["id"]
    if not library.is_utf8_string(identifier) or not 1 <= len(identifier) <= 64:
        raise invalid_params
    if method == "attachments.list":
        return list_attachments(database, identifier)
    if method == "attachments.import":
        name = params["originalName"]
        if (not library.is_utf8_string(name) or not 1 <= len(name) <= 255 or not name.strip()
                or name in (".", "..") or "/" in name or "\\" in name or FILENAMES_CONTROL.search(name)):
            raise invalid_params
        return import_attachment(database, identifier, name, decode_upload(params["dataBase64"]))
    if method == "attachments.preview":
        return preview_attachment(database, identifier)

    expected_revision = params["expectedRevision"]
    if not library.is_revision(expected_revision) or expected_revision == 0:
        raise invalid_params
    if method == "attachments.remove":
        return remove_attachment(database, identifier, expected_revision)
    purpose, placement_hint = params["purpose"], params["placementHint"]
    if (purpose not in PURPOSES or not library.is_utf8_string(placement_hint)
            or len(placement_hint) > MAX_PLACEMENT_LENGTH):
        raise invalid_params
    return update_attachment(database, identifier, expected_revision, purpose, placement_hint)
