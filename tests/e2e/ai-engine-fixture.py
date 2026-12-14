#!/usr/bin/env python3
"""패키지 복제본에서 공급자와 키체인만 교체하는 오프라인 테스트 엔진."""

import hashlib
import json
import os
import sqlite3
import sys
from contextlib import closing
from pathlib import Path


REWRITE_SOURCE = "블록 편집에서 중첩 리스트의 비교 결과를 명확히 적었다."
REWRITE_RESPONSES = {
    "비교 결과를 짧게 줄여 주세요.": "비교 결과를 짧게 기록했다.",
    "두 리스트가 무엇을 공유하는지 명확히 써 주세요.": "얕게 복사한 두 리스트는 요소로 들어 있는 리스트를 공유한다.",
}


def fingerprint(key):
    return hashlib.sha256(key.encode("ascii")).hexdigest()


class FixtureKeychain:
    def __init__(self, path):
        self.path = path
        with closing(sqlite3.connect(path)) as database, database:
            database.execute("CREATE TABLE IF NOT EXISTS e2e_credentials (provider TEXT PRIMARY KEY, fingerprint TEXT)")

    def _lookup(self, provider):
        with closing(sqlite3.connect(self.path)) as database:
            return database.execute("SELECT fingerprint FROM e2e_credentials WHERE provider = ?", (provider,)).fetchone()

    def has_key(self, provider):
        return self._lookup(provider) is not None

    def get_key(self, provider):
        row = self._lookup(provider)
        if row is None:
            raise RequestError("KEY_NOT_FOUND", "합성 키가 등록되어 있지 않습니다.")
        return row[0]

    def set_key(self, provider, key):
        if not key.startswith("devlog-e2e-"):
            raise RequestError("INVALID_PARAMS", "검수에는 합성 키가 필요합니다.")
        with closing(sqlite3.connect(self.path)) as database, database:
            database.execute("INSERT OR REPLACE INTO e2e_credentials VALUES (?, ?)", (provider, fingerprint(key)))

    def delete_key(self, provider):
        with closing(sqlite3.connect(self.path)) as database, database:
            database.execute("DELETE FROM e2e_credentials WHERE provider = ?", (provider,))


class FixtureProvider:
    def __init__(self, label, models_by_key, tokens, style_rules, style_examples, *, expect_attachments=False):
        self.label = label
        self.models_by_fingerprint = {fingerprint(key): models for key, models in models_by_key.items()}
        self.tokens = tokens
        self.style_rules = style_rules
        self.style_examples = style_examples
        self.expect_attachments = expect_attachments

    def list_models(self, key):
        try:
            return self.models_by_fingerprint[key]
        except KeyError:
            raise RequestError("AI_AUTH", "합성 키 인증에 실패했습니다.") from None

    def generate(self, key, model, instructions, text):
        settings = json.loads(next((line for line in instructions.splitlines() if line.startswith("{")), "{}"))
        conditions = settings.get("request", settings)
        if (model not in self.list_models(key) or conditions.get("mustInclude") != "얕은 복사"
                or conditions.get("exclude") != "측정하지 않은 시간"):
            raise RequestError("INVALID_PARAMS", "합성 모델과 작성 조건을 확인하세요.")

        if "blockType" in settings:
            response = REWRITE_RESPONSES.get(settings.get("instruction"))
            if (response is None or settings["blockType"] != "paragraph" or text != REWRITE_SOURCE
                    or conditions.get("styleRules") != self.style_rules or "styleExamples" in conditions
                    or any(source in instructions for source in (
                        "바깥 리스트를 복사한 뒤", "# 얕은 복사 기록", "outer = [[1]]", "본문에 사용할 합성 자료",
                    ))):
                raise RequestError("INVALID_PARAMS", "선택 블록과 수정안 요청의 합성 입력을 확인하세요.")
            return self.result(model, response)

        if conditions.get("styleRules") != self.style_rules or conditions.get("styleExamples") != self.style_examples:
            raise RequestError("INVALID_PARAMS", "합성 문체의 저장 규칙과 예시가 전달되는지 확인하세요.")

        if self.expect_attachments:
            try:
                payload = json.loads(text)
            except ValueError:
                raise RequestError("INVALID_PARAMS", "합성 첨부 입력을 확인하세요.") from None
            expected = [
                {"kind": "text", "purpose": "body", "placementHint": "첫 번째 예제 아래",
                 "content": "본문에 사용할 합성 자료\n"},
                {"kind": "code", "purpose": "reference", "placementHint": "",
                 "content": "sample = [1, 2]\n"},
            ]
            if not isinstance(payload, dict) or set(payload) != {"note", "attachments"} or payload["attachments"] != expected:
                raise RequestError("INVALID_PARAMS", "합성 본문·참고 첨부의 전달 범위를 확인하세요.")
            text = payload["note"]
        if "중첩 리스트" not in text:
            raise RequestError("INVALID_PARAMS", "합성 메모를 확인하세요.")
        return self.result(model, "# 리스트 복사 실험\n\n합성 초안입니다. 얕은 복사에서는 중첩 리스트를 공유합니다.")

    def result(self, model, markdown):
        return {
            "markdown": markdown,
            "model": model, **dict(zip(("inputTokens", "outputTokens", "totalTokens"), self.tokens)),
        }


if __name__ == "__main__":
    source = os.getenv("DEVLOG_AI_E2E_ENGINE_SOURCE")
    if not source or len(sys.argv) != 3 or sys.argv[1] != "--db":
        sys.exit("AI 검수 엔진 실행 형식을 확인하세요.")
    db_path = Path(sys.argv[2]).resolve()
    if (db_path.name != "devlog.sqlite3" or db_path.parent.name != "fixture-profile"
            or not db_path.parent.parent.name.startswith("devlog-ai-e2e-")):
        sys.exit("AI 검수 엔진은 전용 프로필에서만 실행합니다.")

    sys.path.insert(0, source)
    import ai_service
    import main
    from errors import RequestError

    style = json.loads((Path(source).parent / "tests/e2e/style-fixture.json").read_text(encoding="utf-8"))
    ai_service.keychain = FixtureKeychain(db_path)
    ai_service.ai_providers.PROVIDERS = {
        "openai": FixtureProvider("OpenAI", {
            "devlog-e2e-openai-first": ["fixture-first"],
            "devlog-e2e-openai-replacement": ["fixture-text", "fixture-text-small"],
        }, (17, 9, 26), style["rules"], style["examples"]),
        "gemini": FixtureProvider("Gemini", {
            "devlog-e2e-gemini": ["fixture-gemini"],
        }, (None, 6, None), style["revisedRules"], style["examples"][:1], expect_attachments=True),
    }
    sys.exit(main.main())
