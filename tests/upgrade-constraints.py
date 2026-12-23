"""v9~v13의 데이터, 자동 저장본과 검수 이력을 v14 패키지에서 열어 보존 여부를 확인한다."""
import argparse
import json
import sqlite3
import subprocess
from contextlib import closing, contextmanager
from pathlib import Path
from tempfile import TemporaryDirectory


ROOT = Path(__file__).resolve().parents[1]
PACKAGE = ROOT / "release/mac-arm64/DevLog Agent.app/Contents/Resources/engine/devlog-engine"


@contextmanager
def engine(executable, db):
    with subprocess.Popen([executable, "--db", db], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          text=True, encoding="utf-8") as child:
        def invoke(method, *, expected_error=None, **params):
            child.stdin.write(json.dumps({"id": "upgrade", "method": method, "params": params}) + "\n")
            child.stdin.flush()
            reply = json.loads(child.stdout.readline())
            if expected_error is not None:
                assert reply.get("error", {}).get("code") == expected_error, reply
                return
            assert "error" not in reply, reply.get("error")
            return reply["result"]
        try:
            yield invoke
        finally:
            child.stdin.close()
            assert child.wait(timeout=10) == 0


def check(previous_engine, db, candidate):
    fixture = json.loads((ROOT / "contracts/fixtures/writing-constraints.json").read_text(encoding="utf-8"))
    with engine(previous_engine, db) as call:
        original = call("notes.save", expectedRevision=0, text=fixture["text"].replace("\n", "\r\n"))
        with closing(sqlite3.connect(db)) as conn:
            previous_version, = conn.execute("PRAGMA user_version").fetchone()
            assert previous_version in (9, 10, 11, 12, 13)
        style = call("style.save", expectedVersion=0, rules="짧은 예시로 시작한다.", examples=["복사하면 어떻게 될까?"])
        description = {"description": "배열 실습 정리용"} if previous_version >= 11 else {}
        preset = call("presets.create", name="합성 메모", rules="비교부터 적는다. 비공개 문구",
                      articleType="기술 비교", **description)
        call("presets.default", id=preset["id"])
        request = dict(noteId="legacy", mustInclude="복사", exclude="비공개 문구", instructions="짧게",
                       presetId=preset["id"], presetVersion=1, articleType="코드 분석")
        extra = {"constraints": fixture["constraints"]} if previous_version >= 10 else {}
        old = call("requests.save", expectedRevision=0, **request, **extra)
        snapshot = call("requests.snapshot", noteId="legacy", noteRevision=1, requestRevision=1)
        call("presets.edit", id=preset["id"], name="새 설정", rules="예시", expectedVersion=1, articleType="TIL")
        if previous_version >= 11:
            call("presets.restore", id=preset["id"], expectedVersion=2, version=1)
            previous_presets = call("presets.versions", id=preset["id"])
        presets = call("presets.list")
        generation = {"articleType": "코드 분석", "title": "이전 제목", "tags": ["합성"], "claims": []}
        # 이전 앱의 생성 결과를 재현한다. 공급자나 실제 Keychain에 연결하지 않는다.
        with closing(sqlite3.connect(db)) as conn, conn:
            conn.execute("PRAGMA foreign_keys = ON")
            conn.execute("INSERT INTO drafts (id,note_id,snapshot_id,provider,model,markdown,revision,created_at,updated_at) "
                         "VALUES ('d','legacy',?,'gemini','fixture','기존 초안',1,1,1)",
                         (snapshot["snapshotId"],))
            conn.execute("INSERT INTO draft_blocks VALUES ('block','d',0,'paragraph','기존 초안',0)")
            conn.execute("INSERT INTO draft_versions VALUES ('d',1,1,'generate',NULL,'기존 초안')")
            conn.execute("INSERT INTO draft_version_blocks VALUES ('d',1,0,'block','paragraph','기존 초안',0)")
            conn.execute("INSERT INTO draft_generation VALUES ('d',?)", (json.dumps(generation),))
            conn.execute("INSERT INTO ai_usage VALUES (1,'gemini','fixture',5,3,8,?,1)", (snapshot["snapshotId"],))
        draft = call("drafts.save", id="d", expectedRevision=1, markdown="값을 복사했다.")
        if previous_version >= 10:
            draft = call("drafts.reviewConstraint", id="d", expectedRevision=2, constraintId="meaning",
                         expectedReviewRevision=0, action="confirm", blockId=draft["blocks"][0]["id"])
        # 기존 단일 문단 제안이 새 프리셋 제안으로 잘못 연결되지 않아야 한다.
        with closing(sqlite3.connect(db)) as conn, conn:
            conn.execute("PRAGMA foreign_keys = ON")
            for proposal_id, after in [("old-proposal", "먼저 값을 복사했다."), ("old-conflict", "값을 복사해 보았다.")]:
                conn.execute("INSERT INTO draft_proposals (id, draft_id, block_id, base_revision, before_text, "
                             "after_text, provider, model, instruction) "
                             "VALUES (?, 'd', ?, 2, ?, ?, 'gemini', 'fixture', '문장 정리')",
                             (proposal_id, draft["blocks"][0]["id"], draft["markdown"], after))
        draft = call("drafts.get", id="d")
        old_version = call("drafts.version", id="d", revision=2)
        history = call("drafts.versions", id="d")
        usage = call("ai.usage")
        pending = {"version": 0, "copy": None}
        if previous_version >= 13:
            pending = call("drafts.autosave", id="d", expectedRevision=2, expectedAutosaveVersion=0,
                           markdown="저장하기 전의 한국어 문단 𐐀", blockId=draft["blocks"][0]["id"])

    with engine(candidate, db) as call:
        assert call("requests.get", noteId="legacy") == {"constraints": [], **old}
        assert call("drafts.getAutosave", id="d") == pending
        assert bool(call("drafts.list", noteId="legacy")[0].get("hasAutosave")) == bool(pending["copy"])
        report = call("drafts.review", id="d", expectedRevision=2)
        assert report["blocked"] and not report["claims"] and "missing_claims" in report["issues"]
        assert call("drafts.getAutosave", id="d") == pending
        assert call("drafts.versions", id="d") == history
        migrated = call("drafts.get", id="d")
        assert call("drafts.version", id="d", revision=2) == {**old_version, "presetChange": None}
        expected = {**draft, "presetChange": None, "presetProposals": []}
        if previous_version >= 10:
            assert migrated == expected
            assert migrated["constraintResults"][0]["state"] == "fulfilled"
        else:
            assert {key: value for key, value in migrated.items() if key != "constraintResults"} == expected
            assert [item["state"] for item in migrated["constraintResults"]] == ["needs_confirmation"] * 2
        confirmed = call("drafts.reviewConstraint", id="d", expectedRevision=2, constraintId="legacy-include",
                         expectedReviewRevision=0, action="confirm", blockId=draft["blocks"][0]["id"])
        assert confirmed["constraintResults"][0]["state"] == "fulfilled"
        updated = call("requests.save", expectedRevision=1, constraints=fixture["constraints"], **request)
        assert updated["constraints"] == fixture["constraints"]
        assert call("requests.snapshot", noteId="legacy", noteRevision=1, requestRevision=1) == {
            "constraints": [], **snapshot}
        assert call("presets.list") == [{"description": "", "createdAt": None, "restoredFrom": None, **row}
                                         for row in presets]
        saved = call("presets.saveFromWritingSettings", noteId="legacy", expectedRevision=2, name="새 기록",
                     includeRules=True, includeArticleType=True)
        assert saved["rules"] == "비교부터 적는다. [비공개]"
        assert saved["articleType"] == "코드 분석"
        latest = presets[0]["version"]
        restored = call("presets.restore", id=preset["id"], expectedVersion=latest, version=1)
        assert (restored["version"], restored["restoredFrom"], restored["isDefault"]) == (latest + 1, 1, True)
        assert restored["rules"] == preset["rules"]
        assert restored["createdAt"] is not None
        preset_versions = call("presets.versions", id=preset["id"])
        assert [row["version"] for row in preset_versions] == list(range(latest + 1, 0, -1))
        if previous_version >= 11:
            assert preset_versions[1:] == previous_presets
            assert restored["description"] == description["description"]
        else:
            assert [row["createdAt"] for row in preset_versions[1:]] == [None, None]
    with engine(candidate, db) as call:
        assert call("drafts.get", id="d") == confirmed
        assert call("drafts.review", id="d", expectedRevision=2) == report
        assert call("drafts.getAutosave", id="d") == pending
        if pending["copy"]:
            call("drafts.clearAutosave", id="d", expectedAutosaveVersion=pending["version"])
        base = call("drafts.getAutosave", id="d")["version"]
        assert call("requests.get", noteId="legacy") == updated
        assert call("drafts.versions", id="d") == history
        assert call("notes.get") == original
        assert call("style.get") == style
        assert call("presets.list") == [restored, saved]
        assert call("presets.versions", id=preset["id"]) == preset_versions
        assert call("requests.get", noteId=call("library.create")["id"])["presetVersion"] == latest + 1
        if previous_version >= 10:
            call("drafts.accept", id="d", proposalId="old-conflict", expectedRevision=2,
                 expected_error="CONSTRAINT_CONFLICT")
            assert call("drafts.get", id="d") == confirmed
        call("drafts.reject", id="d", proposalId="old-conflict")
        accepted = call("drafts.accept", id="d", proposalId="old-proposal", expectedRevision=2)
        assert accepted["revision"] == 3 and accepted["markdown"] == "먼저 값을 복사했다."
        assert accepted["presetChange"] is None and not accepted["presetProposals"]
        assert call("drafts.version", id="d", revision=2) == {**old_version, "presetChange": None}
        assert call("ai.usage") == usage
        block_id = accepted["blocks"][0]["id"]
        text = "먼저 값을 복사했다.\r\n관찰 결과를 적는 중 𐐀"
        call("drafts.review", id="d", expectedRevision=2, expected_error="CONFLICT")
        recovery = call("drafts.autosave", id="d", expectedRevision=3, expectedAutosaveVersion=base,
                        markdown=text, blockId=block_id)
        assert recovery["version"] == base + 1 and recovery["copy"]["markdown"] == text
        assert call("drafts.list", noteId="legacy")[0]["hasAutosave"] is True
        assert call("drafts.get", id="d") == accepted
        prior_versions = call("drafts.versions", id="d")
    with engine(candidate, db) as call:
        assert call("drafts.getAutosave", id="d") == recovery
        assert call("drafts.get", id="d") == accepted
        assert call("drafts.versions", id="d") == prior_versions
        call("drafts.clearAutosave", id="d", expectedAutosaveVersion=base, expected_error="CONFLICT")
        call("drafts.save", id="d", expectedRevision=3, expectedAutosaveVersion=base, markdown="이전 화면의 편집",
             expected_error="CONFLICT")
        assert call("drafts.getAutosave", id="d") == recovery
        assert call("drafts.versions", id="d") == prior_versions
        saved = call("drafts.saveBlock", id="d", blockId=block_id, text=text,
                     expectedRevision=3, expectedAutosaveVersion=base + 1)
        assert saved["revision"] == 4 and saved["markdown"] == text
        assert saved["blocks"][0]["id"] == block_id
        call("drafts.autosave", id="d", expectedRevision=3, expectedAutosaveVersion=base + 1, blockId=None,
             markdown="늦게 끝난 편집", expected_error="CONFLICT")
    with engine(candidate, db) as call:
        assert call("drafts.getAutosave", id="d") == {"version": base + 2, "copy": None}
        assert "hasAutosave" not in call("drafts.list", noteId="legacy")[0]
        assert call("drafts.get", id="d") == saved
        assert call("drafts.versions", id="d")[1:] == prior_versions
        assert call("ai.usage") == usage
        assert call("notes.get") == original
    with closing(sqlite3.connect(db)) as conn:
        assert conn.execute("PRAGMA user_version").fetchone() == (14,)
        assert not conn.execute("PRAGMA foreign_key_check").fetchall()
        assert conn.execute("PRAGMA integrity_check").fetchone() == ("ok",)
    return previous_version


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("previous_engine", type=Path, help="보존한 v9~v13 엔진")
    parser.add_argument("--candidate", type=Path, default=PACKAGE, help="검증할 엔진 경로. 기본값은 macOS 패키지 엔진")
    args = parser.parse_args()
    with TemporaryDirectory() as folder:
        version = check(args.previous_engine.resolve(), Path(folder) / "fixture.sqlite3", args.candidate.resolve())
    print(f"v{version}→v14 패키지 이전 통과. 근거 검수·자동 저장·재실행·복구·이력·충돌·무결성 검증.")
