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
    def __init__(self, label, models_by_key, tokens, style_rules, style_examples, generation, markdown, writing,
                 *, expect_attachments=False):
        self.label = label
        self.models_by_fingerprint = {fingerprint(key): models for key, models in models_by_key.items()}
        self.tokens = tokens
        self.style_rules = style_rules
        self.style_examples = style_examples
        self.generation = {**generation, "markdown": markdown}
        self.expected_type = generation["articleType"]
        self.preset_rules = writing["presetRules"]
        self.expect_attachments = expect_attachments

    def list_models(self, key):
        try:
            return self.models_by_fingerprint[key]
        except KeyError:
            raise RequestError("AI_AUTH", "합성 키 인증에 실패했습니다.") from None

    def check_conditions(self, key, model, conditions):
        if (model not in self.list_models(key) or conditions.get("mustInclude") != "얕은 복사"
                or conditions.get("exclude") != "측정하지 않은 시간"):
            raise RequestError("INVALID_PARAMS", "합성 모델과 작성 조건을 확인하세요.")
        if conditions.get("articleType") != self.expected_type or conditions.get("presetRules") != self.preset_rules:
            raise RequestError("INVALID_PARAMS", "고정한 프리셋 규칙과 선택한 글 유형으로 요청했는지 확인하세요.")

    def generate(self, key, model, instructions, text):
        settings = request_settings(instructions)
        conditions = settings.get("request", {})
        self.check_conditions(key, model, conditions)
        response = REWRITE_RESPONSES.get(settings.get("instruction"))
        if (response is None or settings.get("blockType") != "paragraph" or text != REWRITE_SOURCE
                or conditions.get("styleRules") != self.style_rules or "styleExamples" in conditions
                or any(source in instructions for source in (
                    "바깥 리스트를 복사한 뒤", "# 얕은 복사 기록", "outer = [[1]]", "본문에 사용할 합성 자료",
                ))):
            raise RequestError("INVALID_PARAMS", "선택 블록과 수정안 요청의 합성 입력을 확인하세요.")
        return self.result(model, response)

    def generate_article(self, key, model, instructions, text):
        conditions = request_settings(instructions)
        self.check_conditions(key, model, conditions)
        if conditions.get("styleRules") != self.style_rules or conditions.get("styleExamples") != self.style_examples:
            raise RequestError("INVALID_PARAMS", "합성 문체의 저장 규칙과 예시가 전달되는지 확인하세요.")
        if not all(field in instructions for field in ("articleType", "title", "tags", "markdown", "claims")):
            raise RequestError("INVALID_PARAMS", "구조화된 글 응답 조건을 확인하세요.")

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
        return self.result(model, json.dumps(self.generation, ensure_ascii=False))

    def result(self, model, markdown):
        return {
            "markdown": markdown,
            "model": model, **dict(zip(("inputTokens", "outputTokens", "totalTokens"), self.tokens)),
        }


def request_settings(instructions):
    return json.loads(next((line for line in instructions.splitlines() if line.startswith("{")), "{}"))


class ConstraintProvider:
    label = "OpenAI"
    model = "fixture-constraints"

    def __init__(self, fixture):
        self.fixture = fixture

    def list_models(self, key):
        if key != fingerprint("devlog-e2e-constraints"):
            raise RequestError("AI_AUTH", "합성 키 인증에 실패했습니다.")
        return [self.model]

    def generate_article(self, key, model, instructions, text):
        fixture = self.fixture
        excluded = fixture["excluded"]

        def masked(value):
            return value.replace(excluded, "[비공개]")

        conditions = request_settings(instructions)
        if (model not in self.list_models(key) or excluded in instructions or excluded in text
                or conditions.get("constraints") != [
                    {"kind": "must_include_meaning", "text": fixture["meaning"]},
                    {"kind": "preserve_verbatim", "text": fixture["verbatim"]},
                ]
                or conditions.get("instructions") != masked(fixture["instructions"])
                or conditions.get("styleRules") != masked(fixture["styleRules"])
                or conditions.get("styleExamples") != [masked(fixture["styleExample"])]
                or conditions.get("presetRules") != masked(fixture["presetRules"])):
            raise RequestError("AI_INVALID_RESPONSE", "합성 작성 조건의 범위와 전송 전 가리기를 확인하세요.")

        document = json.loads(text)
        attachment = fixture["attachment"]
        if (document.get("note") != masked(fixture["note"]) or document.get("attachments") != [{
            "kind": "text", "purpose": "body",
            "content": masked(attachment["content"]), "placementHint": masked(attachment["placementHint"]),
        }]):
            raise RequestError("AI_INVALID_RESPONSE", "합성 메모와 첨부에서 제외 문구를 가렸는지 확인하세요.")

        result = {
            "articleType": fixture["articleType"], "title": fixture["title"], "tags": ["복사"],
            "markdown": "\n\n".join((f'# {fixture["title"]}', fixture["verbatim"], fixture["explanation"])),
            "claims": [{
                "text": fixture["verbatim"], "kind": "user_fact",
                "source": "note", "quote": fixture["verbatim"],
            }],
        }
        return {
            "model": model, "markdown": json.dumps(result, ensure_ascii=False),
            "inputTokens": 35, "outputTokens": 10, "totalTokens": 45,
        }


class PresetApplicationProvider:
    def __init__(self, provider, fixture):
        self.provider = provider
        self.fixture = fixture
        self.label = {"openai": "OpenAI", "gemini": "Gemini"}[provider]
        self.model = f"fixture-{provider}-preset"

    def list_models(self, key):
        if key != fingerprint(f"devlog-e2e-{self.provider}-preset"):
            raise RequestError("AI_AUTH", "합성 키 인증에 실패했습니다.")
        return [self.model]

    def masked(self, value):
        return value.replace(self.fixture["excluded"], "[비공개]")

    def assert_request(self, key, model, instructions, text, conditions):
        fixture = self.fixture
        required = [{"kind": "must_include_meaning", "text": fixture["meaning"]},
                    {"kind": "preserve_verbatim", "text": fixture["verbatim"]}]
        if (model not in self.list_models(key) or fixture["excluded"] in instructions or fixture["excluded"] in text
                or conditions.get("instructions") != self.masked(fixture["instructions"])
                or conditions.get("styleRules") != self.masked(fixture["styleRules"])
                or conditions.get("articleType") != fixture["articleType"]
                or conditions.get("constraints") != required):
            raise RequestError("AI_INVALID_RESPONSE", "합성 모델과 고정된 글별 작성 조건을 확인하세요.")

    def generate_article(self, key, model, instructions, text):
        fixture = self.fixture
        conditions = request_settings(instructions)
        self.assert_request(key, model, instructions, text, conditions)
        if (self.provider != "openai" or text != self.masked(fixture["note"])
                or conditions.get("presetRules") != fixture["original"]["rules"]
                or conditions.get("styleExamples") != [fixture["styleExample"]]):
            raise RequestError("AI_INVALID_RESPONSE", "최초 생성용 합성 입력을 확인하세요.")
        markdown = "\n\n".join((f'# {fixture["title"]}', fixture["verbatim"], fixture["explanation"],
                                fixture["locked"], fixture["code"], fixture["image"]))
        return self.result({
            "articleType": fixture["articleType"], "title": fixture["title"], "tags": ["참조"],
            "markdown": markdown, "claims": [{
                "text": fixture["verbatim"], "kind": "user_fact", "source": "note", "quote": fixture["verbatim"],
            }],
        })

    def generate(self, key, model, instructions, text):
        fixture = self.fixture
        conditions = request_settings(instructions).get("request", {})
        self.assert_request(key, model, instructions, text, conditions)
        active = next((kind for kind in ("target", "invalid", "removeVerbatim", "noChanges")
                       if self.masked(fixture[kind]["rules"]) == conditions.get("presetRules")), None)
        if active is None or "styleExamples" in conditions or any(value in instructions or value in text for value in (
            fixture["note"].splitlines()[0], fixture["styleExample"], fixture["original"]["rules"],
            fixture["target"]["name"], fixture["target"]["description"], fixture["locked"],
            fixture["code"], fixture["image"],
        )):
            raise RequestError("AI_INVALID_RESPONSE", "선택한 합성 프리셋과 전송 범위를 확인하세요.")
        canonical = (("heading", f'# {fixture["title"]}'), ("paragraph", fixture["verbatim"]),
                     ("paragraph", fixture["explanation"]))
        if self.provider == "openai":
            canonical = (canonical[2],)
            updated = (fixture["single"],)
        else:
            whole = fixture["whole"]
            updated = (f'# {whole["title"]}', whole["verbatimParagraph"], whole["explanation"])
        expected = [{"index": index, "type": kind, "text": source}
                    for index, (kind, source) in enumerate(canonical)]
        if json.loads(text) != {"blocks": expected}:
            raise RequestError("AI_INVALID_RESPONSE", "합성 블록의 순서, 형식과 전송 범위를 확인하세요.")
        if active == "removeVerbatim":
            updated = (updated[0], "원문을 생략한 합성 문장이다.", updated[2])
        elif active == "noChanges":
            updated = tuple(source for _, source in canonical)
        response = [{"index": index, "text": source} for index, source in enumerate(updated)]
        if active == "invalid":
            response[1]["index"] = 0
        return self.result({"blocks": response})

    def result(self, payload):
        return {
            "model": self.model, "markdown": json.dumps(payload, ensure_ascii=False),
            "inputTokens": 18, "outputTokens": 7, "totalTokens": 25,
        }


if __name__ == "__main__":
    source = os.getenv("DEVLOG_AI_E2E_ENGINE_SOURCE")
    if not source or len(sys.argv) != 3 or sys.argv[1] != "--db":
        sys.exit("AI 검수 엔진 실행 형식을 확인하세요.")
    db_path = Path(sys.argv[2]).resolve()
    suite = db_path.parent.parent.name
    constraints_suite = suite.startswith("devlog-constraints-e2e-")
    preset_application_suite = suite.startswith("devlog-preset-application-e2e-")
    if (db_path.name != "devlog.sqlite3" or db_path.parent.name != "fixture-profile"
            or not (constraints_suite or preset_application_suite or suite.startswith("devlog-ai-e2e-"))):
        sys.exit("AI 검수 엔진은 전용 프로필에서만 실행합니다.")

    sys.path.insert(0, source)
    import ai_service
    import main
    from errors import RequestError

    fixture_dir = Path(source).parent / "tests/e2e"
    ai_service.keychain = FixtureKeychain(db_path)
    if constraints_suite:
        fixture = json.loads((fixture_dir / "constraints-fixture.json").read_text(encoding="utf-8"))
        ai_service.ai_providers.PROVIDERS = {"openai": ConstraintProvider(fixture)}
        sys.exit(main.main())
    if preset_application_suite:
        fixture = json.loads((fixture_dir / "preset-application-fixture.json").read_text(encoding="utf-8"))
        ai_service.ai_providers.PROVIDERS = {
            provider: PresetApplicationProvider(provider, fixture) for provider in ("openai", "gemini")
        }
        sys.exit(main.main())

    style = json.loads((fixture_dir / "style-fixture.json").read_text(encoding="utf-8"))
    generation = json.loads((fixture_dir / "generation-fixture.json").read_text(encoding="utf-8"))
    ai_service.ai_providers.PROVIDERS = {
        "openai": FixtureProvider("OpenAI", {
            "devlog-e2e-openai-first": ["fixture-first"],
            "devlog-e2e-openai-replacement": ["fixture-text", "fixture-text-small"],
        }, (17, 9, 26), style["rules"], style["examples"], generation["openai"], generation["markdown"],
            generation["writing"]),
        "gemini": FixtureProvider("Gemini", {
            "devlog-e2e-gemini": ["fixture-gemini"],
        }, (None, 6, None), style["revisedRules"], style["examples"][:1],
            generation["gemini"], generation["markdown"], generation["writing"], expect_attachments=True),
    }
    sys.exit(main.main())
