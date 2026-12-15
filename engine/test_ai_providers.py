import json
import unittest
from unittest.mock import Mock, call, patch
from urllib.parse import parse_qs, urlsplit

import ai_providers
from errors import RequestError


KEY = "synthetic-test-token"
NOTE = "학습 단계에서 합성 예제를 실행했다."
INSTRUCTIONS = "메모에 근거해 한국어로 초안을 작성하세요."


def response(data, status=200):
    http = Mock(status=status, length=0)
    http.read.return_value = data if isinstance(data, bytes) else json.dumps(data).encode()
    return http


def openai_data(*parts, **extra):
    return {"status": "completed", "output": [{"type": "message", "content": list(parts)}], **extra}


def gemini_data(*parts, reason="STOP", **extra):
    return {"candidates": [{"finishReason": reason, "content": {"parts": list(parts)}}], **extra}


class ProviderTests(unittest.TestCase):
    def setUp(self):
        self.connect = self.enterContext(patch.object(ai_providers, "HTTPSConnection"))
        self.connection = self.connect.return_value
        self.openai = ai_providers.PROVIDERS["openai"]
        self.gemini = ai_providers.PROVIDERS["gemini"]

    def assert_code(self, code, action, *arguments):
        with self.assertRaises(RequestError) as caught:
            action(*arguments)
        self.assertEqual(caught.exception.code, code)
        self.assertNotIn(KEY, str(caught.exception))
        self.assertNotIn("sensitive-server-detail", str(caught.exception))

    def test_openai_model_list_authenticates_against_fixed_endpoint(self):
        self.connection.getresponse.return_value = response({"data": [
            {"id": "z-model"}, {"id": "a-model"}, {"id": "a-model"}, {"id": "ft:compatible:org::text"},
        ]})
        self.assertEqual(self.openai.label, "OpenAI")
        self.assertEqual(self.openai.list_models(KEY), ["a-model", "ft:compatible:org::text", "z-model"])
        self.connect.assert_called_once_with("api.openai.com", timeout=ai_providers.MODEL_REQUEST_TIMEOUT)
        self.connection.request.assert_called_once_with(
            "GET", "/v1/models", body=None, headers={"Accept": "application/json", "Authorization": f"Bearer {KEY}"},
        )

    def test_openai_responses_extracts_final_text_and_tokens_without_storing(self):
        self.connection.getresponse.return_value = response({
            "status": "completed", "model": "resolved-model-version", "output": [
                {"type": "reasoning", "summary": [{"text": "표시하지 않을 요약"}]},
                {"type": "message", "phase": "commentary", "content": [{"type": "output_text", "text": "진행 메시지"}]},
                {"type": "message", "phase": "final_answer", "status": "completed", "content": [
                    {"type": "output_text", "text": "# 초안\n\n"},
                    {"type": "output_text", "text": "본문 \n"},
                ]},
            ],
            "usage": {"input_tokens": 13, "output_tokens": 7, "total_tokens": 20},
        })
        result = self.openai.generate(KEY, "selected-model", INSTRUCTIONS, NOTE)
        self.assertEqual(result, {
            "markdown": "# 초안\n\n본문 \n", "model": "selected-model", "inputTokens": 13, "outputTokens": 7, "totalTokens": 20,
        })
        self.connect.assert_called_once_with("api.openai.com", timeout=ai_providers.GENERATION_TIMEOUT)
        args, kwargs = self.connection.request.call_args
        self.assertEqual(args, ("POST", "/v1/responses"))
        self.assertEqual(kwargs["headers"], {
            "Accept": "application/json", "Authorization": f"Bearer {KEY}", "Content-Type": "application/json",
        })
        self.assertEqual(json.loads(kwargs["body"]), {
            "model": "selected-model", "input": NOTE, "instructions": INSTRUCTIONS, "store": False,
        })
        self.assertNotIn(KEY.encode(), kwargs["body"])

    def test_gemini_model_list_encodes_page_tokens_and_filters_generation_methods(self):
        token = "key=not-a-key&+?=/ 한"
        self.connection.getresponse.side_effect = [
            response({"models": [
                {"name": "models/gemini-z", "supportedGenerationMethods": ["generateContent"]},
                {"name": "models/embeddings", "supportedGenerationMethods": ["embedContent"]},
            ], "nextPageToken": token}),
            response({"models": [
                {"name": "models/gemini-a", "supportedGenerationMethods": ["generateContent", "countTokens"]},
                {"name": "models/gemini-z", "supportedGenerationMethods": ["generateContent"]},
            ]}),
        ]
        self.assertEqual(self.gemini.label, "Gemini")
        self.assertEqual(self.gemini.list_models(KEY), ["gemini-a", "gemini-z"])
        self.assertEqual(self.connect.call_args_list, [
            call("generativelanguage.googleapis.com", timeout=ai_providers.MODEL_REQUEST_TIMEOUT),
            call("generativelanguage.googleapis.com", timeout=ai_providers.MODEL_REQUEST_TIMEOUT),
        ])
        for index, (args, kwargs) in enumerate(self.connection.request.call_args_list):
            method, target = args
            self.assertEqual(method, "GET")
            self.assertEqual(urlsplit(target).path, "/v1beta/models")
            expected_query = {"pageSize": ["100"]}
            if index == 1:
                expected_query["pageToken"] = [token]
            self.assertEqual(parse_qs(urlsplit(target).query), expected_query)
            self.assertEqual(kwargs, {"body": None, "headers": {"Accept": "application/json", "x-goog-api-key": KEY}})
            self.assertNotIn(KEY, target)

    def test_gemini_generate_content_uses_text_parts_and_keeps_reported_total(self):
        self.connection.getresponse.return_value = response(gemini_data(
            {"thought": True, "text": "표시하지 않을 생각 요약"}, {"text": "# 합성 초안\n"}, {"text": "본문"},
            usageMetadata={"promptTokenCount": 6, "candidatesTokenCount": 3, "thoughtsTokenCount": 8, "totalTokenCount": 17},
        ))
        self.assertEqual(self.gemini.generate(KEY, "models/gemini-test", INSTRUCTIONS, NOTE), {
            "markdown": "# 합성 초안\n본문", "model": "models/gemini-test", "inputTokens": 6, "outputTokens": 3, "totalTokens": 17,
        })
        self.connect.assert_called_once_with("generativelanguage.googleapis.com", timeout=ai_providers.GENERATION_TIMEOUT)
        args, kwargs = self.connection.request.call_args
        self.assertEqual(args, ("POST", "/v1beta/models/gemini-test:generateContent"))
        self.assertEqual(kwargs["headers"], {
            "Accept": "application/json", "x-goog-api-key": KEY, "Content-Type": "application/json",
        })
        self.assertEqual(json.loads(kwargs["body"]), {
            "contents": [{"role": "user", "parts": [{"text": NOTE}]}],
            "systemInstruction": {"parts": [{"text": INSTRUCTIONS}]},
        })

    def test_article_requests_use_the_same_schema_for_both_providers(self):
        self.connection.getresponse.side_effect = [
            response(openai_data({"type": "output_text", "text": "{}"})),
            response(gemini_data({"text": "{}"})),
        ]
        self.openai.generate_article(KEY, "test", INSTRUCTIONS, NOTE)
        self.gemini.generate_article(KEY, "test", INSTRUCTIONS, NOTE)
        opened, gemini = [json.loads(c.kwargs["body"]) for c in self.connection.request.call_args_list]
        format_spec = opened["text"]["format"]
        self.assertTrue(format_spec["strict"])
        self.assertEqual(format_spec["type"], "json_schema")
        self.assertEqual(gemini["generationConfig"], {"responseMimeType": "application/json",
                                                      "responseJsonSchema": format_spec["schema"]})
        self.assertEqual(set(format_spec["schema"]["required"]), {"articleType", "title", "tags", "markdown", "claims"})

    def test_only_unsupported_schema_can_use_plain_generation(self):
        for message, expected in (
            ("JSON mode is not supported for this model", "AI_SCHEMA_UNSUPPORTED"),
            ("Invalid response schema", "AI_PROVIDER_ERROR"),
            ("Unsupported sampling parameter", "AI_PROVIDER_ERROR"),
        ):
            self.connection.getresponse.return_value = response({"error": {"message": message}}, status=400)
            self.assert_code(expected, self.gemini.generate_article, KEY, "test", INSTRUCTIONS, NOTE)

    def test_missing_usage_preserves_nulls_and_zero_observations(self):
        self.connection.getresponse.side_effect = [
            response(openai_data({"type": "output_text", "text": "본문"}, usage={"input_tokens": 0})),
            response(gemini_data({"text": "본문"}, usageMetadata={"thoughtsTokenCount": 8})),
        ]
        openai = self.openai.generate(KEY, "test-model", INSTRUCTIONS, NOTE)
        gemini = self.gemini.generate(KEY, "gemini-test", INSTRUCTIONS, NOTE)
        tokens = ("inputTokens", "outputTokens", "totalTokens")
        self.assertEqual([openai[key] for key in tokens], [0, None, None])
        self.assertEqual([gemini[key] for key in tokens], [None, None, None])

    def test_openai_rejects_partial_refused_and_failed_responses(self):
        part = {"type": "output_text", "text": "sensitive-server-detail"}
        examples = [
            ({**openai_data(part), "status": "incomplete", "incomplete_details": {"reason": "max_output_tokens"}}, "AI_INCOMPLETE"),
            ({**openai_data(part), "status": "incomplete", "incomplete_details": {"reason": "content_filter"}}, "AI_BLOCKED"),
            (openai_data(part, {"type": "refusal", "refusal": "sensitive-server-detail"}), "AI_BLOCKED"),
            ({**openai_data(part), "status": "failed", "error": {"message": "sensitive-server-detail"}}, "AI_PROVIDER_ERROR"),
            ({"status": "completed", "output": [{"type": "message", "status": "incomplete", "content": [part]}]}, "AI_INCOMPLETE"),
        ]
        for data, code in examples:
            with self.subTest(code=code, data=data):
                self.connection.getresponse.return_value = response(data)
                self.assert_code(code, self.openai.generate, KEY, "test-model", INSTRUCTIONS, NOTE)

    def test_gemini_rejects_prompt_block_candidate_block_and_token_limit(self):
        part = {"text": "sensitive-server-detail"}
        examples = [
            ({"promptFeedback": {"blockReason": "SAFETY"}}, "AI_BLOCKED"),
            (gemini_data(part, reason="SAFETY"), "AI_BLOCKED"),
            (gemini_data(part, reason="ESCALATION"), "AI_BLOCKED"),
            (gemini_data(part, reason="MAX_TOKENS"), "AI_INCOMPLETE"),
            (gemini_data(part, reason=""), "AI_INCOMPLETE"),
            (gemini_data({"thought": True, "text": "생각 요약"}), "AI_INVALID_RESPONSE"),
        ]
        for data, code in examples:
            with self.subTest(code=code, data=data):
                self.connection.getresponse.return_value = response(data)
                self.assert_code(code, self.gemini.generate, KEY, "gemini-test", INSTRUCTIONS, NOTE)

    def test_transport_maps_status_network_and_timeout_without_leaking_raw_errors(self):
        for status, code in [(401, "AI_AUTH"), (403, "AI_AUTH"), (429, "AI_RATE_LIMIT"), (504, "AI_TIMEOUT"),
                             (500, "AI_PROVIDER_ERROR"), (302, "AI_PROVIDER_ERROR")]:
            with self.subTest(status=status):
                self.connect.reset_mock()
                http = response({"message": f"sensitive-server-detail {KEY}"}, status=status)
                http.getheader.return_value = "https://example.invalid"
                self.connection.getresponse.return_value = http
                self.assert_code(code, self.openai.list_models, KEY)
                self.connect.assert_called_once()
                http.read.assert_not_called()
                http.close.assert_called_once()
                self.connection.close.assert_called_once()

        self.connection.getresponse.side_effect = TimeoutError(f"sensitive-server-detail {KEY}")
        self.assert_code("AI_TIMEOUT", self.gemini.list_models, KEY)
        self.connection.getresponse.side_effect = OSError(f"sensitive-server-detail {KEY}")
        self.assert_code("AI_NETWORK", self.openai.list_models, KEY)

    def test_gemini_maps_allowlisted_bad_request_reason_to_authentication_error(self):
        self.connection.getresponse.return_value = response({"error": {
            "message": "sensitive-server-detail",
            "details": [{"@type": "type.googleapis.com/google.rpc.ErrorInfo", "reason": "API_KEY_INVALID"}],
        }}, status=400)
        self.assert_code("AI_AUTH", self.gemini.list_models, KEY)

    def test_invalid_token_counts_text_and_json_do_not_pass_as_success(self):
        openai_cases = [
            b"{",
            b'{"usage":{"input_tokens":NaN}}',
            openai_data({"type": "output_text", "text": "\ud800"}),
            openai_data({"type": "output_text", "text": "본문"}, usage={"input_tokens": False}),
            openai_data({"type": "output_text", "text": "본문"}, usage={"total_tokens": 2**53}),
        ]
        for data in openai_cases:
            self.connection.getresponse.return_value = response(data)
            self.assert_code("AI_INVALID_RESPONSE", self.openai.generate, KEY, "test-model", INSTRUCTIONS, NOTE)
        self.connection.getresponse.return_value = response(gemini_data({"text": "본문"}, usageMetadata={"candidatesTokenCount": -1}))
        self.assert_code("AI_INVALID_RESPONSE", self.gemini.generate, KEY, "gemini-test", INSTRUCTIONS, NOTE)

    def test_content_length_mismatch_rejects_even_parseable_json(self):
        partial = response({"data": [{"id": "test-model"}]})
        partial.length = 3
        self.connection.getresponse.return_value = partial
        self.assert_code("AI_INVALID_RESPONSE", self.openai.list_models, KEY)

    def test_malformed_model_pages_and_redirect_like_manual_model_are_rejected(self):
        http = response({"models": [], "nextPageToken": "repeated"})
        self.connection.getresponse.return_value = http
        self.assert_code("AI_INVALID_RESPONSE", self.gemini.list_models, KEY)
        self.assertEqual(self.connect.call_count, 2)
        self.connect.reset_mock()
        self.assert_code("INVALID_PARAMS", self.gemini.generate, KEY, "//example.invalid/model", INSTRUCTIONS, NOTE)
        self.assert_code("AI_AUTH", self.openai.list_models, f"{KEY}\r\nX-Unsafe: payload")
        self.connect.assert_not_called()

        self.connection.getresponse.return_value = response({"invalid": "shape"})
        self.assert_code("AI_INVALID_RESPONSE", self.gemini.list_models, KEY)
        self.assert_code("AI_INVALID_RESPONSE", self.openai.list_models, KEY)


if __name__ == "__main__":
    unittest.main()
