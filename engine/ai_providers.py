import json
import re
from contextlib import closing
from http.client import HTTPException, HTTPSConnection
from time import monotonic
from typing import Protocol
from urllib.parse import urlencode

from article_schema import ARTICLE_SCHEMA
from errors import RequestError


OPENAI_HOST = "api.openai.com"
GEMINI_HOST = "generativelanguage.googleapis.com"
MODEL_REQUEST_TIMEOUT = 15
MODEL_LIST_TIMEOUT = 30
GENERATION_TIMEOUT = 90
MAX_RESPONSE_BYTES = 8 * 1024 * 1024
MAX_ERROR_BYTES = 16 * 1024
MAX_MODEL_PAGES = 20
MAX_SAFE_INTEGER = (1 << 53) - 1

ERROR_MESSAGES = {
    "AI_SCHEMA_UNSUPPORTED": "선택한 모델이 지정한 구조화 응답 형식을 지원하지 않습니다.",
    "AI_AUTH": "AI 제공자의 API 키와 접근 권한을 확인하세요.",
    "AI_RATE_LIMIT": "AI 제공자의 요청 한도 또는 할당량에 도달했습니다.",
    "AI_TIMEOUT": "AI 제공자가 제한 시간 안에 응답하지 않았습니다.",
    "AI_NETWORK": "AI 제공자에 안전하게 연결할 수 없습니다.",
    "AI_PROVIDER_ERROR": "AI 제공자가 요청을 처리하지 못했습니다. 키, 모델 또는 제공자 상태를 확인하세요.",
    "AI_INVALID_RESPONSE": "AI 제공자 응답을 확인할 수 없습니다.",
    "AI_BLOCKED": "AI 제공자가 생성 요청 또는 응답을 차단했습니다.",
    "AI_INCOMPLETE": "AI 제공자가 초안 생성을 완료하지 못했습니다.",
}


class ProviderAdapter(Protocol):
    label: str

    def list_models(self, key: str) -> list[str]: ...

    def generate(self, key: str, model: str, instructions: str, text: str) -> dict: ...


def failure(code):
    return RequestError(code, ERROR_MESSAGES[code])


def invalid_constant(_value):
    raise ValueError("invalid JSON constant")


def load_object(raw):
    data = json.loads(raw.decode("utf-8"), parse_constant=invalid_constant)
    if not isinstance(data, dict):
        raise ValueError("expected JSON object")
    return data


def provider_error_details(response):
    try:
        error = load_object(response.read(MAX_ERROR_BYTES)).get("error")
    except (ValueError, RecursionError, OSError, HTTPException):
        return {}
    return error if isinstance(error, dict) else {}


def gemini_key_error(error):
    details = error.get("details")
    return isinstance(details, list) and any(
        isinstance(detail, dict)
        and detail.get("@type") == "type.googleapis.com/google.rpc.ErrorInfo"
        and detail.get("reason") in ("API_KEY_INVALID", "API_KEY_EXPIRED")
        for detail in details
    )


def status_error(host, response):
    status = response.status
    if status == 400:
        error = provider_error_details(response)
        if host == GEMINI_HOST and gemini_key_error(error):
            return failure("AI_AUTH")
        message = str(error.get("message", "")).lower()
        parameter = str(error.get("param", "")).lower()
        mentions_format = any(field in message + " " + parameter for field in (
            "text.format", "json_schema", "response_format", "responsejsonschema",
            "responsemimetype", "response schema", "application/json", "json mode",
        ))
        unsupported = (error.get("code") in ("unsupported_parameter", "unsupported_value")
                       or "not supported" in message or "does not support" in message or "unsupported" in message)
        if mentions_format and unsupported:
            return failure("AI_SCHEMA_UNSUPPORTED")
    if status in (401, 403):
        return failure("AI_AUTH")
    if status == 429:
        return failure("AI_RATE_LIMIT")
    if status in (408, 504):
        return failure("AI_TIMEOUT")
    return failure("AI_PROVIDER_ERROR")


def request_json(host, path, headers, *, timeout, payload=None):
    method = "POST" if payload is not None else "GET"
    headers = {"Accept": "application/json", **headers}
    try:
        body = None
        if payload is not None:
            body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            headers["Content-Type"] = "application/json"
        # HTTPSConnection 요청은 응답의 Location이나 환경 변수 프록시를 따라가지 않는다.
        with closing(HTTPSConnection(host, timeout=timeout)) as connection:
            connection.request(method, path, body=body, headers=headers)
            with closing(connection.getresponse()) as response:
                if response.status != 200:
                    raise status_error(host, response)
                data = response.read(MAX_RESPONSE_BYTES + 1)
                if response.length not in (None, 0):
                    raise failure("AI_INVALID_RESPONSE")
    except TimeoutError:
        raise failure("AI_TIMEOUT") from None
    except (OSError, HTTPException):
        raise failure("AI_NETWORK") from None
    except (UnicodeError, ValueError):
        raise RequestError("INVALID_PARAMS", "AI 요청 입력을 확인하세요.") from None

    if len(data) > MAX_RESPONSE_BYTES:
        raise failure("AI_INVALID_RESPONSE")
    try:
        return load_object(data)
    except (ValueError, RecursionError):
        raise failure("AI_INVALID_RESPONSE") from None


def api_key_header(key):
    if not isinstance(key, str) or not key or not all("!" <= char <= "~" for char in key):
        raise failure("AI_AUTH")
    return key


def contains_text(value):
    return is_utf8_string(value) and bool(value.strip())


def is_utf8_string(value):
    if not isinstance(value, str):
        return False
    try:
        value.encode("utf-8")
    except UnicodeEncodeError:
        return False
    return True


def check_object(value):
    if not isinstance(value, dict):
        raise failure("AI_INVALID_RESPONSE")
    return value


def check_array(value):
    if not isinstance(value, list):
        raise failure("AI_INVALID_RESPONSE")
    return value


def text_part(value):
    if is_utf8_string(value):
        return value
    raise failure("AI_INVALID_RESPONSE")


def generate_result(model, markdown, usage, fields):
    if not markdown.strip():
        raise failure("AI_INVALID_RESPONSE")
    usage = {} if usage is None else check_object(usage)
    tokens = [usage.get(field) for field in fields]
    if any(value is not None and (type(value) is not int or not 0 <= value <= MAX_SAFE_INTEGER) for value in tokens):
        raise failure("AI_INVALID_RESPONSE")
    input_tokens, output_tokens, total_tokens = tokens
    return {
        "markdown": markdown, "model": model,
        "inputTokens": input_tokens, "outputTokens": output_tokens, "totalTokens": total_tokens,
    }


def openai_markdown(data):
    status = data.get("status")
    incomplete = data.get("incomplete_details")
    if incomplete is not None:
        if check_object(incomplete).get("reason") == "content_filter":
            raise failure("AI_BLOCKED")
        raise failure("AI_INCOMPLETE")
    if status == "failed" or data.get("error") is not None:
        raise failure("AI_PROVIDER_ERROR")
    if status not in (None, "completed"):
        raise failure("AI_INCOMPLETE")

    messages = []
    for item in check_array(data.get("output")):
        item = check_object(item)
        if item.get("type") != "message":
            continue
        if item.get("status", status) != "completed":
            raise failure("AI_INCOMPLETE")
        parts = []
        for part in check_array(item.get("content")):
            part = check_object(part)
            if part.get("type") == "refusal":
                raise failure("AI_BLOCKED")
            if part.get("type") == "output_text":
                parts.append(text_part(part.get("text")))
        if item.get("phase") != "commentary" and parts:
            messages.append("".join(parts))
    return "\n\n".join(messages)


class OpenAIAdapter:
    label = "OpenAI"

    def list_models(self, key):
        headers = {"Authorization": f"Bearer {api_key_header(key)}"}
        data = request_json(OPENAI_HOST, "/v1/models", headers, timeout=MODEL_REQUEST_TIMEOUT)
        if data.get("error") is not None:
            raise failure("AI_PROVIDER_ERROR")
        models = set()
        for model in check_array(data.get("data")):
            model_id = check_object(model).get("id")
            if not contains_text(model_id):
                raise failure("AI_INVALID_RESPONSE")
            models.add(model_id)
        return sorted(models)

    def generate_article(self, key, model, instructions, text):
        return self.generate(key, model, instructions, text, schema=ARTICLE_SCHEMA)

    def generate(self, key, model, instructions, text, *, schema=None):
        if not contains_text(model):
            raise RequestError("INVALID_PARAMS", "OpenAI 모델 이름을 확인하세요.")
        headers = {"Authorization": f"Bearer {api_key_header(key)}"}
        payload = {"model": model, "instructions": instructions, "input": text, "store": False}
        if schema is not None:
            payload["text"] = {"format": {"type": "json_schema", "name": "article", "strict": True, "schema": schema}}
        data = request_json(OPENAI_HOST, "/v1/responses", headers, timeout=GENERATION_TIMEOUT, payload=payload)
        return generate_result(model, openai_markdown(data), data.get("usage"), (
            "input_tokens", "output_tokens", "total_tokens",
        ))


def gemini_model_name(model):
    if isinstance(model, str):
        model = model.removeprefix("models/")
        if re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]*", model):
            return model
    return None


def gemini_safety_blocked(data):
    return any(
        check_object(rating).get("blocked") is True
        for rating in check_array(data.get("safetyRatings", []))
    )


def gemini_markdown(data):
    if data.get("error") is not None:
        raise failure("AI_PROVIDER_ERROR")
    feedback = data.get("promptFeedback")
    if feedback is not None:
        block_reason = check_object(feedback).get("blockReason")
        if block_reason not in (None, "", "BLOCK_REASON_UNSPECIFIED") or gemini_safety_blocked(feedback):
            raise failure("AI_BLOCKED")

    candidates = check_array(data.get("candidates"))
    if not candidates:
        raise failure("AI_INVALID_RESPONSE")
    candidate = check_object(candidates[0])
    finish_reason = candidate.get("finishReason")
    if finish_reason in (
        "SAFETY", "BLOCKLIST", "PROHIBITED_CONTENT", "RECITATION", "SPII",
        "IMAGE_SAFETY", "IMAGE_PROHIBITED_CONTENT", "IMAGE_RECITATION",
        "ESCALATION", "PUP_LIMITED_DISABLED",
    ) or gemini_safety_blocked(candidate):
        raise failure("AI_BLOCKED")
    if finish_reason != "STOP":
        raise failure("AI_INCOMPLETE")

    parts = check_array(check_object(candidate.get("content")).get("parts"))
    text = []
    for part in parts:
        part = check_object(part)
        thought = part.get("thought", False)
        if type(thought) is not bool:
            raise failure("AI_INVALID_RESPONSE")
        if thought or "text" not in part:
            continue
        text.append(text_part(part["text"]))
    return "".join(text)


class GeminiAdapter:
    label = "Gemini"

    def list_models(self, key):
        headers = {"x-goog-api-key": api_key_header(key)}
        models = set()
        tokens = set()
        query = {"pageSize": 100}
        deadline = monotonic() + MODEL_LIST_TIMEOUT
        for _ in range(MAX_MODEL_PAGES):
            remaining = deadline - monotonic()
            if remaining <= 0:
                raise failure("AI_TIMEOUT")
            data = request_json(GEMINI_HOST, f"/v1beta/models?{urlencode(query)}", headers,
                                timeout=min(remaining, MODEL_REQUEST_TIMEOUT))
            if data.get("error") is not None:
                raise failure("AI_PROVIDER_ERROR")
            if "models" not in data and "nextPageToken" not in data:
                raise failure("AI_INVALID_RESPONSE")
            for item in check_array(data.get("models", [])):
                item = check_object(item)
                if "generateContent" in check_array(item.get("supportedGenerationMethods", [])):
                    model_id = gemini_model_name(item.get("name"))
                    if model_id is None:
                        raise failure("AI_INVALID_RESPONSE")
                    models.add(model_id)
            token = data.get("nextPageToken")
            if token in (None, ""):
                return sorted(models)
            if not contains_text(token) or token in tokens:
                raise failure("AI_INVALID_RESPONSE")
            tokens.add(token)
            query["pageToken"] = token
        raise failure("AI_INVALID_RESPONSE")

    def generate_article(self, key, model, instructions, text):
        return self.generate(key, model, instructions, text, schema=ARTICLE_SCHEMA)

    def generate(self, key, model, instructions, text, *, schema=None):
        name = gemini_model_name(model)
        if name is None:
            raise RequestError("INVALID_PARAMS", "Gemini 모델 이름을 확인하세요.")
        headers = {"x-goog-api-key": api_key_header(key)}
        payload = {"contents": [{"role": "user", "parts": [{"text": text}]}]}
        if schema is not None:
            payload["generationConfig"] = {"responseMimeType": "application/json", "responseJsonSchema": schema}
        if instructions:
            payload["systemInstruction"] = {"parts": [{"text": instructions}]}
        data = request_json(GEMINI_HOST, f"/v1beta/models/{name}:generateContent", headers,
                            timeout=GENERATION_TIMEOUT, payload=payload)
        # 전체 토큰에는 후보 토큰 외에 생각 토큰과 도구 프롬프트 토큰이 포함될 수 있다.
        return generate_result(model, gemini_markdown(data), data.get("usageMetadata"), (
            "promptTokenCount", "candidatesTokenCount", "totalTokenCount",
        ))


PROVIDERS: dict[str, ProviderAdapter] = {"openai": OpenAIAdapter(), "gemini": GeminiAdapter()}
