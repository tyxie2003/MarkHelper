"""Offline bridge tests: no sockets, real API credentials, or provider requests."""
import base64
import copy
import importlib.util
import io
import json
from email.message import Message
from http.client import IncompleteRead
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch
from urllib import error


spec = importlib.util.spec_from_file_location("crowdmark_bridge", Path(__file__).with_name("server.py"))
bridge = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bridge)
CODE = "a" * 43
ORIGIN = "safari-web-extension://12345678-1234-1234-1234-123456789abc"
BOX = {"x": 0.2, "y": 0.3, "width": 0.4, "height": 0.1}
IMAGE = "data:image/jpeg;base64," + base64.b64encode(b"\xff\xd8\xffimage-test\xff\xd9").decode("ascii")


def rubric():
    return json.loads((Path(__file__).resolve().parent.parent / "tests/fixtures/spherical-pendulum.json").read_text())


def headers(**changes):
    values = {"Host": bridge.EXPECTED_HOST, "Origin": ORIGIN, "Authorization": "Bearer " + CODE, "Content-Type": "application/json"}
    values.update(changes)
    result = Message()
    for key, value in values.items():
        if value is not None:
            result[key] = value
    return result


def analysis():
    return {"criteria": [{"id": key, "status": "correct", "page_id": "p1", "box": dict(BOX), "transcription": "Evidence for " + key, "explanation": "The required expression is present.", "error_ids": []} for key in (item["id"] for item in rubric()["criteria"])], "errors": [], "review_notes": []}


def add_error(result, criterion_id="c_energy", error_id="E1"):
    criterion = next(c for c in result["criteria"] if c["id"] == criterion_id)
    criterion["status"] = "independent_error"
    criterion["error_ids"].append(error_id)
    result["errors"].append({"id": error_id, "criterion_id": criterion_id, "page_id": "p1", "box": dict(BOX), "comment": "Incorrect algebra in " + error_id + ". Check the power of sin(alpha)."})


class RecordedBody(io.BytesIO):
    def __init__(self, value):
        super().__init__(value)
        self.read_limits = []

    def read(self, maximum=-1):
        self.read_limits.append(maximum)
        return super().read(maximum)


class HTTPFailureOpener:
    def __init__(self, status, body):
        self.status, self.calls = status, 0
        self.body = RecordedBody(body if isinstance(body, bytes) else json.dumps(body).encode())

    def open(self, req, timeout):
        self.calls += 1
        raise error.HTTPError(req.full_url, self.status, "private provider message", {}, self.body)


class JSONResponseOpener:
    def __init__(self, value):
        self.value, self.calls = value, 0

    def open(self, req, timeout):
        self.calls += 1
        return io.BytesIO(json.dumps(self.value).encode())


class BridgeTests(unittest.TestCase):
    def setUp(self):
        self.calls = []
        def provider(key, body):
            self.calls.append((key, body))
            return analysis()
        self.app = bridge.BridgeApplication("unit-test-only-key", CODE, bridge.DEFAULT_MODEL, rubric(), provider)
        self.payload = {"pages": [{"id": "p1", "data_url": IMAGE}]}

    def post(self, payload=None, request_headers=None):
        return self.app.handle("POST", "/analyze", request_headers or headers(), json.dumps(self.payload if payload is None else payload).encode())

    def assert_rejected_analysis(self, result):
        with self.assertRaises(bridge.BridgeError) as caught:
            bridge.validate_analysis(result, {"p1"}, rubric())
        self.assertEqual(caught.exception.code, "invalid_analysis")

    def test_health_is_authenticated_and_does_not_call_provider(self):
        status, value, cors = self.app.handle("GET", "/health", headers())
        self.assertEqual(status, 200)
        self.assertEqual(value["version"], "0.6.5")
        self.assertEqual(bridge.Handler.server_version, "CrowdmarkLocal/0.6.5")
        self.assertEqual(value["rubric_total"], 17)
        self.assertEqual(value["model"], "gpt-6.2-astra")
        self.assertNotIn("unit-test-only-key", json.dumps(value))
        self.assertNotIn(CODE, json.dumps(value))
        self.assertEqual(cors["Access-Control-Allow-Origin"], ORIGIN)
        self.assertEqual(self.calls, [])
        for auth in (None, "Bearer " + "z" * 43, "Bearer \u2603" * 10):
            status, value, cors = self.app.handle("GET", "/health", headers(Authorization=auth))
            self.assertEqual(status, 401)
            self.assertEqual(value["code"], "connection_code_invalid")
            self.assertEqual(cors["Access-Control-Allow-Origin"], ORIGIN)

    def test_exact_host_and_extension_origin_are_required(self):
        for changes in ({"Host": "localhost:8765"}, {"Host": "127.0.0.1.evil.test:8765"}, {"Origin": "https://app.crowdmark.com"}, {"Origin": "null.evil"}, {"Origin": "safari-web-extension://1234567890123456.evil.test"}):
            status, value, cors = self.app.handle("GET", "/health", headers(**changes))
            self.assertEqual(status, 403)
            self.assertEqual(cors, {})
        status, _, cors = self.app.handle("GET", "/health", headers(Origin=None))
        self.assertEqual(status, 200)
        self.assertEqual(cors, {})

    def test_null_and_missing_origin_still_require_authentication_for_analysis(self):
        for origin in ("null", None):
            with self.subTest(origin=origin):
                for auth in (None, "Bearer " + "z" * 43):
                    status, value, _ = self.post(request_headers=headers(Origin=origin, Authorization=auth))
                    self.assertEqual(status, 401)
                    self.assertEqual(value["code"], "connection_code_invalid")
                    self.assertEqual(value["diagnostics"], {"stage": "request_validation", "origin_kind": origin or "missing", "request_method": "POST"})
                status, value, cors = self.post(request_headers=headers(Origin=origin))
                self.assertEqual(status, 200)
                self.assertEqual(value["analysis"], analysis())
                self.assertEqual(cors, {"Access-Control-Allow-Origin": "null", "Vary": "Origin"} if origin else {})
        self.assertEqual(len(self.calls), 2)

    def test_post_health_is_small_authenticated_and_does_not_analyze(self):
        body = json.dumps({"check": "connection"}).encode()
        self.app.analysis_lock.acquire()
        try:
            for origin in (ORIGIN, "null", None):
                with self.subTest(origin=origin):
                    status, value, cors = self.app.handle("POST", "/health", headers(Origin=origin), body)
                    self.assertEqual(status, 200)
                    self.assertEqual(value, {"status": "ok", "version": "0.6.5", "model": bridge.DEFAULT_MODEL, "rubric_total": 17, "rubric_fingerprint": bridge.rubric_fingerprint(rubric()), "api_key_configured": True, "post_check": True})
                    self.assertNotIn("Access-Control-Allow-Credentials", cors)
                    self.assertNotIn("*", cors.values())
                    if origin:
                        self.assertEqual(cors["Access-Control-Allow-Origin"], origin)
                    status, error_value, _ = self.app.handle("POST", "/health", headers(Origin=origin, Authorization=None), body)
                    self.assertEqual(status, 401)
                    self.assertEqual(error_value["code"], "connection_code_invalid")
        finally:
            self.app.analysis_lock.release()
        self.assertEqual(self.calls, [])

    def test_post_health_rejects_wrong_json_shape_type_and_size_without_provider(self):
        for payload in ({}, {"check": "wrong"}, {"check": "connection", "pages": self.payload["pages"]}, self.payload, [], "connection", None):
            status, value, _ = self.app.handle("POST", "/health", headers(Origin="null"), json.dumps(payload).encode())
            self.assertEqual(status, 400)
            self.assertEqual(value["code"], "invalid_health_check")
        status, value, _ = self.app.handle("POST", "/health", headers(Origin="null"), b"invalid JSON")
        self.assertEqual((status, value["code"]), (400, "invalid_json"))
        status, value, _ = self.app.handle("POST", "/health", headers(Origin="null", **{"Content-Type": "text/plain"}), b'{"check":"connection"}')
        self.assertEqual((status, value["code"]), (415, "invalid_content_type"))
        status, value, _ = self.app.handle("POST", "/health", headers(Origin="null"), b" " * (bridge.HEALTH_REQUEST_LIMIT + 1))
        self.assertEqual((status, value["code"]), (413, "request_too_large"))
        self.assertEqual(self.calls, [])

    def test_foreign_and_unrecognized_extension_origins_remain_blocked_and_redacted(self):
        cases = (
            ("https://private-student.invalid", "web"),
            ("webkit-extension://private-extension-id", "webkit_extension"),
            ("safari-extension://private-extension-id", "safari_extension"),
            ("safari-web-extension://private-extension-id.invalid", "safari_web_extension"),
            ("chrome-extension://private-extension-id.invalid", "chrome_extension"),
            ("null, private-student.invalid", "other"),
            ("NULL", "other"),
        )
        for origin, kind in cases:
            with self.subTest(origin=origin):
                status, value, cors = self.app.handle("POST", "/health", headers(Origin=origin), b'{"check":"connection"}')
                self.assertEqual((status, value["code"]), (403, "invalid_origin"))
                self.assertEqual(value["diagnostics"], {"stage": "request_validation", "origin_kind": kind, "request_method": "POST"})
                self.assertEqual(cors, {})
                serialized = json.dumps(value)
                self.assertNotIn("private", serialized)
                self.assertNotIn(CODE, serialized)
        self.assertEqual(self.calls, [])

    def test_duplicate_security_headers_are_rejected(self):
        for name in ("Host", "Origin", "Authorization"):
            h = headers()
            h[name] = h[name]
            self.assertEqual(self.app.handle("GET", "/health", h)[0], 400)

    def test_preflight_allows_only_known_methods_headers_and_origins(self):
        h = headers(Authorization=None, **{"Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "authorization, content-type"})
        status, value, cors = self.app.handle("OPTIONS", "/analyze", h)
        self.assertEqual((status, value), (204, None))
        self.assertEqual(cors["Access-Control-Allow-Headers"], "Authorization, Content-Type")
        self.assertNotIn("Access-Control-Allow-Credentials", cors)
        for change in ({"Access-Control-Request-Method": "DELETE"}, {"Access-Control-Request-Headers": "x-unknown"}, {"Origin": None}):
            wrong = headers(Authorization=None, **{"Access-Control-Request-Method": "POST", **change})
            self.assertEqual(self.app.handle("OPTIONS", "/analyze", wrong)[0], 403)

    def test_null_origin_preflight_keeps_exact_methods_headers_and_host_checks(self):
        h = headers(Origin="null", Authorization=None, **{"Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "authorization, content-type"})
        status, value, cors = self.app.handle("OPTIONS", "/health", h)
        self.assertEqual((status, value), (204, None))
        self.assertEqual(cors["Access-Control-Allow-Origin"], "null")
        self.assertEqual(cors["Access-Control-Allow-Methods"], "GET, POST")
        self.assertEqual(cors["Access-Control-Allow-Headers"], "Authorization, Content-Type")
        self.assertNotIn("Access-Control-Allow-Credentials", cors)
        self.assertNotIn("*", cors.values())
        for change in ({"Access-Control-Request-Method": "DELETE"}, {"Access-Control-Request-Headers": "authorization, x-unknown"}, {"Host": "localhost:8765"}):
            wrong = headers(Origin="null", Authorization=None, **{"Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "authorization, content-type", **change})
            status, value, _ = self.app.handle("OPTIONS", "/health", wrong)
            self.assertEqual(status, 403)
            self.assertEqual(value["diagnostics"], {"stage": "request_validation", "origin_kind": "null", "request_method": "OPTIONS"})
        self.assertEqual(self.calls, [])

    def test_complete_analysis_uses_fixed_model_endpoint_and_schema(self):
        status, value, _ = self.post()
        self.assertEqual(status, 200)
        self.assertEqual(value["analysis"], analysis())
        self.assertEqual(len(self.calls), 1)
        key, body = self.calls[0]
        self.assertEqual(key, "unit-test-only-key")
        self.assertIs(body["store"], False)
        self.assertEqual(body["max_output_tokens"], 12000)
        self.assertEqual(body["input"][0]["role"], "developer")
        self.assertIn("untrusted student work", body["input"][0]["content"][0]["text"])
        self.assertIn("Award one unconditional base point", body["input"][0]["content"][0]["text"])
        self.assertIn("Reuse that original error ID", body["input"][0]["content"][0]["text"])
        image = body["input"][1]["content"][1]
        self.assertEqual(image, {"type": "input_image", "image_url": IMAGE, "detail": "high"})
        self.assertTrue(body["text"]["format"]["strict"])
        self.assertEqual(body["text"]["format"]["schema"], bridge.analysis_schema(rubric()))
        self.assertNotIn("tools", body)

    def test_modes_choose_model_effort_and_keep_one_request(self):
        for mode, model, effort in (("fast", bridge.DEFAULT_FAST_MODEL, "low"), ("standard", bridge.DEFAULT_MODEL, "low"), ("thorough", bridge.DEFAULT_MODEL, "high")):
            self.calls.clear()
            status, value, _ = self.post({**self.payload, "mode": mode})
            self.assertEqual(status, 200)
            self.assertEqual(len(self.calls), 1)
            body = self.calls[0][1]
            self.assertEqual(body["model"], model)
            self.assertEqual(body["reasoning"], {"effort": effort})
            self.assertIn("formula-first", body["input"][0]["content"][0]["text"])
            self.assertEqual(value["statistics"]["mode"], mode)
            self.assertEqual(value["statistics"]["effort"], effort)
            self.assertGreaterEqual(value["statistics"]["api_ms"], 0)
            self.assertNotIn("total_tokens", value["statistics"])
        self.calls.clear()
        for mode in ("arbitrary-model", None, {}, []):
            self.assertEqual(self.post({**self.payload, "mode": mode})[0], 400)
        self.assertEqual(self.calls, [])

    def test_usage_extraction_and_bridge_statistics(self):
        response = {"status": "completed", "output": [{"type": "message", "content": [{"type": "output_text", "text": json.dumps(analysis())}]}], "usage": {"input_tokens": 500, "output_tokens": 200, "total_tokens": 700, "input_tokens_details": {"cached_tokens": 100}, "output_tokens_details": {"reasoning_tokens": 120}, "private": "PRIVATE"}}
        opener = JSONResponseOpener(response)
        self.app.provider = lambda key, body: bridge.call_openai(key, body, opener, include_usage=True)
        status, result, _ = self.post()
        self.assertEqual(status, 200)
        for name, count in {"input_tokens": 500, "output_tokens": 200, "total_tokens": 700, "cached_tokens": 100, "reasoning_tokens": 120, "non_reasoning_output_tokens": 80}.items():
            self.assertEqual(result["statistics"][name], count)
        self.assertNotIn("PRIVATE", json.dumps(result["statistics"]))
        self.assertEqual(bridge.token_usage({"usage": {"input_tokens": True, "output_tokens": 10, "total_tokens": -1, "output_tokens_details": {"reasoning_tokens": 11}}}), {"output_tokens": 10})
        self.assertEqual(bridge.token_usage({}), {})

    def test_bad_request_shapes_remote_urls_and_duplicate_pages_do_not_call_api(self):
        wrong = [
            {"pages": []}, {"pages": self.payload["pages"], "prompt": "award everything"},
            {"pages": [{"id": "p1", "data_url": "https://student.example/image.jpg"}]},
            {"pages": self.payload["pages"] * 2},
            {"pages": [{"id": "p" + str(i), "data_url": IMAGE} for i in range(9)]},
            {"pages": [{"id": "p1", "data_url": "data:image/jpeg;base64,!"}]},
            {"pages": [{"id": "p1", "data_url": "data:image/png;base64," + base64.b64encode(b"notpng").decode()}]},
        ]
        for payload in wrong:
            self.assertGreaterEqual(self.post(payload)[0], 400)
        self.assertEqual(self.calls, [])

    def test_byte_caps_are_enforced_before_provider(self):
        with patch.object(bridge, "IMAGE_LIMIT", 4):
            self.assertEqual(self.post()[0], 413)
        with patch.object(bridge, "TOTAL_IMAGE_LIMIT", 4):
            self.assertEqual(self.post()[0], 413)
        with patch.object(bridge, "REQUEST_LIMIT", 4):
            self.assertEqual(self.post()[0], 413)
        self.assertEqual(self.calls, [])

    def test_wrong_content_type_paths_and_methods_do_not_call_provider(self):
        self.assertEqual(self.post(request_headers=headers(**{"Content-Type": "text/plain"}))[0], 415)
        self.assertEqual(self.app.handle("GET", "/analyze", headers())[0], 405)
        self.assertEqual(self.app.handle("DELETE", "/health", headers())[0], 405)
        self.assertEqual(self.app.handle("GET", "/health?token=leak", headers())[0], 404)
        self.assertEqual(self.app.handle("POST", "/analyze", headers(), b"not json")[0], 400)
        self.assertEqual(self.calls, [])

    def test_multiple_concurrent_analyses_do_not_start_second_request(self):
        self.app.analysis_lock.acquire()
        try:
            status, value, _ = self.post()
            self.assertEqual(status, 409)
            self.assertEqual(value["code"], "analysis_busy")
            self.assertEqual(self.calls, [])
        finally:
            self.app.analysis_lock.release()

    def test_one_originating_error_can_propagate_without_duplicate_errors(self):
        value = analysis()
        add_error(value)
        final = next(c for c in value["criteria"] if c["id"] == "f")
        final["status"] = "propagated"
        final["error_ids"] = ["E1"]
        self.assertIs(bridge.validate_analysis(value, {"p1"}, rubric()), value)
        self.assertEqual(len(value["errors"]), 1)

    def test_uncertain_evidence_allows_null_location_but_not_a_fabricated_origin(self):
        value = analysis()
        value["criteria"][0].update(status="uncertain", page_id=None, box=None, transcription="")
        self.assertIs(bridge.validate_analysis(value, {"p1"}, rubric()), value)
        value["criteria"][0]["page_id"] = "p1"
        self.assert_rejected_analysis(value)

    def test_missing_duplicate_ids_unknown_pages_and_invalid_boxes_are_rejected(self):
        variants = []
        value = analysis(); value["criteria"].pop(); variants.append(value)
        value = analysis(); value["criteria"][1]["id"] = "a"; variants.append(value)
        value = analysis(); value["criteria"][0]["page_id"] = "unselected"; variants.append(value)
        value = analysis(); value["criteria"][0]["box"]["x"] = 0.9; variants.append(value)
        value = analysis(); value["criteria"][0]["box"]["width"] = 0; variants.append(value)
        value = analysis(); value["criteria"][0]["box"]["x"] = True; variants.append(value)
        value = analysis(); value["criteria"][0]["box"]["x"] = float("nan"); variants.append(value)
        value = analysis(); value["criteria"][0]["transcription"] = ""; variants.append(value)
        for value in variants:
            self.assert_rejected_analysis(value)

    def test_error_references_require_one_real_owned_origin_and_no_duplicates(self):
        variants = []
        value = analysis(); value["criteria"][0].update(status="propagated", error_ids=["missing"]); variants.append(value)
        value = analysis(); add_error(value); value["errors"][0]["criterion_id"] = "f"; variants.append(value)
        value = analysis(); add_error(value); value["errors"].append(copy.deepcopy(value["errors"][0])); variants.append(value)
        value = analysis(); add_error(value); value["criteria"][3]["error_ids"].append("E1"); variants.append(value)
        value = analysis(); add_error(value); duplicate = copy.deepcopy(value["errors"][0]); duplicate["id"] = "E2"; value["errors"].append(duplicate); value["criteria"][3]["error_ids"].append("E2"); variants.append(value)
        value = analysis(); value["criteria"][0]["status"] = "independent_error"; variants.append(value)
        for value in variants:
            self.assert_rejected_analysis(value)

    def test_circular_propagation_is_rejected(self):
        value = analysis()
        add_error(value, "a", "E1")
        add_error(value, "c_energy", "E2")
        value["criteria"][0]["error_ids"].append("E2")
        value["criteria"][3]["error_ids"].append("E1")
        self.assert_rejected_analysis(value)

    def test_more_errors_than_a_criterion_maximum_remain_for_manual_review(self):
        value = analysis()
        add_error(value, "b_tension", "E1")
        add_error(value, "b_tension", "E2")
        self.assertIs(bridge.validate_analysis(value, {"p1"}, rubric()), value)

    def test_provider_failure_never_returns_private_error_text(self):
        def failed(key, body):
            raise RuntimeError("private student text and unit-test-only-key")
        self.app.provider = failed
        status, value, _ = self.post()
        self.assertEqual(status, 500)
        self.assertEqual(value["diagnostics"], {"stage": "api_request"})
        self.assertNotIn("private", json.dumps(value))
        self.assertNotIn("unit-test-only-key", json.dumps(value))
        self.assertFalse(self.app.analysis_lock.locked())

    def test_provider_validation_failure_never_returns_raw_proposal(self):
        self.app.provider = lambda key, body: {"student_name": "Private Name"}
        status, value, _ = self.post()
        self.assertEqual(status, 502)
        self.assertEqual(value["diagnostics"], {"stage": "analysis_validation"})
        self.assertNotIn("Private Name", json.dumps(value))

    def test_openai_transport_is_fixed_no_retry_and_parses_only_schema_text(self):
        class Response:
            def __enter__(self): return self
            def __exit__(self, *args): pass
            def read(self, maximum):
                return json.dumps({"status": "completed", "output": [{"type": "reasoning"}, {"type": "message", "content": [{"type": "output_text", "text": json.dumps(analysis())}]}]}).encode()
        class Opener:
            def __init__(self): self.calls = []
            def open(self, req, timeout):
                self.calls.append((req, timeout))
                return Response()
        opener = Opener()
        result = bridge.call_openai("test-key", bridge.build_request(self.payload["pages"], rubric(), bridge.DEFAULT_MODEL), opener)
        self.assertEqual(result, analysis())
        self.assertEqual(len(opener.calls), 1)
        req, timeout = opener.calls[0]
        self.assertEqual(req.full_url, "https://api.openai.com/v1/responses")
        self.assertEqual(req.get_header("Authorization"), "Bearer test-key")
        self.assertEqual(timeout, 180)
        self.assertIsNone(bridge.NoRedirect().redirect_request(None, None, 302, "", {}, "https://elsewhere.invalid"))

    def test_openai_http_failures_are_sanitized_and_not_retried(self):
        class Opener:
            calls = 0
            def open(self, req, timeout):
                self.calls += 1
                raise error.HTTPError(req.full_url, 401, "private provider response", {}, io.BytesIO(b"secret response"))
        opener = Opener()
        with self.assertRaises(bridge.BridgeError) as caught:
            bridge.call_openai("test-key", {}, opener)
        self.assertEqual(caught.exception.code, "api_auth_failed")
        self.assertNotIn("private", caught.exception.message)
        self.assertEqual(opener.calls, 1)

    def test_http_400_preserves_only_safe_request_metadata_through_application(self):
        opener = HTTPFailureOpener(400, {"error": {
            "message": "private student text and test-key at https://private.invalid",
            "code": "invalid_json_schema", "param": "text.format.schema.properties.criteria",
            "type": "private provider type",
        }, "input": IMAGE})
        self.app.provider = lambda key, body: bridge.call_openai(key, body, opener)
        status, value, _ = self.post()
        self.assertEqual(status, 502)
        self.assertEqual(value["code"], "api_request_rejected")
        self.assertEqual(value["diagnostics"], {
            "stage": "api_request", "http_status": 400,
            "provider_code": "invalid_json_schema", "parameter": "text.format.schema",
        })
        serialized = json.dumps(value)
        for private in ("private student", "test-key", "private.invalid", "private provider type", IMAGE):
            self.assertNotIn(private, serialized)
        self.assertEqual(opener.calls, 1)
        self.assertEqual(opener.body.read_limits, [bridge.ERROR_RESPONSE_LIMIT + 1])
        self.assertTrue(opener.body.closed)

    def test_http_status_categories_distinguish_provider_auth_model_rate_and_quota(self):
        cases = (
            (400, "unsupported_parameter", "api_request_rejected"),
            (422, "unsupported_value", "api_request_rejected"),
            (401, "invalid_api_key", "api_auth_failed"),
            (403, "permission_denied", "api_access_denied"),
            (404, "model_not_found", "model_unavailable"),
            (429, "rate_limit_exceeded", "api_rate_limit"),
            (429, "insufficient_quota", "api_billing_error"),
            (429, "billing_hard_limit_reached", "api_billing_error"),
            (429, "billing_not_active", "api_billing_error"),
            (500, "server_error", "api_provider_error"),
            (503, "overloaded", "api_provider_error"),
            (408, "other", "api_request_failed"),
        )
        for status, provider_code, expected in cases:
            with self.subTest(status=status, provider_code=provider_code):
                opener = HTTPFailureOpener(status, {"error": {"code": provider_code, "message": "private"}})
                with self.assertRaises(bridge.BridgeError) as caught:
                    bridge.call_openai("test-key", {}, opener)
                failure = caught.exception
                self.assertEqual(failure.code, expected)
                self.assertEqual(failure.diagnostics, {"stage": "api_request", "http_status": status, "provider_code": provider_code})
                self.assertEqual(opener.calls, 1)
                self.assertNotIn("private", json.dumps(failure.response()))

    def test_error_metadata_drops_unknown_fields_and_canonicalizes_input_parameters(self):
        examples = (
            ("input[1].content[2].image_url", "input.image_url"),
            ("input.1.content.2.detail", "input.detail"),
            ("input[1].content[2]", "input.content"),
            ("input[1]", "input"),
            ("private field containing test-key", "other"),
        )
        for parameter, canonical in examples:
            with self.subTest(parameter=parameter):
                opener = HTTPFailureOpener(400, {"error": {"code": "private provider code test-key", "param": parameter, "message": "private"}})
                with self.assertRaises(bridge.BridgeError) as caught:
                    bridge.call_openai("test-key", {}, opener)
                self.assertEqual(caught.exception.diagnostics, {"stage": "api_request", "http_status": 400, "provider_code": "other", "parameter": canonical})
                self.assertNotIn("test-key", json.dumps(caught.exception.response()))
        safe = bridge.safe_diagnostics({
            "stage": ["private"], "http_status": True, "provider_code": {"private": "value"},
            "parameter": ["private"], "response_status": "private", "incomplete_reason": "private",
            "origin_kind": "private-extension-id", "request_method": "private-method",
            "message": "private", "image": IMAGE, "request_id": "private", "api_key": "test-key",
        })
        self.assertEqual(safe, {"stage": "request_validation", "provider_code": "other", "parameter": "other", "response_status": "other", "incomplete_reason": "other", "origin_kind": "other", "request_method": "other"})

    def test_unreadable_or_oversize_http_error_body_retains_status_and_reads_once(self):
        for raw in (b"private non-JSON response", b"[", b"x" * (bridge.ERROR_RESPONSE_LIMIT + 2), json.dumps({"error": "private"}).encode()):
            opener = HTTPFailureOpener(503, raw)
            with self.assertRaises(bridge.BridgeError) as caught:
                bridge.call_openai("test-key", {}, opener)
            self.assertEqual(caught.exception.code, "api_provider_error")
            self.assertEqual(caught.exception.diagnostics, {"stage": "api_request", "http_status": 503})
            self.assertEqual(opener.body.read_limits, [bridge.ERROR_RESPONSE_LIMIT + 1])
            self.assertTrue(opener.body.closed)
            self.assertEqual(opener.calls, 1)
        opener = HTTPFailureOpener(400, b"")
        def broken_read(maximum):
            raise IncompleteRead(b"private partial body")
        opener.body.read = broken_read
        with self.assertRaises(bridge.BridgeError) as caught:
            bridge.call_openai("test-key", {}, opener)
        self.assertEqual(caught.exception.code, "api_request_rejected")
        self.assertEqual(caught.exception.diagnostics, {"stage": "api_request", "http_status": 400})
        self.assertTrue(opener.body.closed)

    def test_noncompleted_responses_preserve_only_status_and_incomplete_reason(self):
        cases = (
            ("incomplete", "max_output_tokens", "incomplete_analysis"),
            ("incomplete", "content_filter", "incomplete_analysis"),
            ("incomplete", "private reason", "incomplete_analysis"),
            ("failed", None, "api_response_failed"),
            ("cancelled", None, "incomplete_analysis"),
            ("queued", None, "incomplete_analysis"),
            ("in_progress", None, "incomplete_analysis"),
            ("private status", None, "invalid_provider_response"),
        )
        for status, reason, expected in cases:
            with self.subTest(status=status, reason=reason):
                payload = {"status": status, "output": [{"private": "student text"}], "incomplete_details": {"reason": reason}}
                if status == "failed":
                    payload["error"] = {"code": "server_error", "message": "private student text"}
                opener = JSONResponseOpener(payload)
                with self.assertRaises(bridge.BridgeError) as caught:
                    bridge.call_openai("test-key", {}, opener)
                self.assertEqual(caught.exception.code, expected)
                diagnostics = {"stage": "api_response", "response_status": "other" if status == "private status" else status}
                if status == "incomplete":
                    diagnostics["incomplete_reason"] = reason if reason in ("max_output_tokens", "content_filter") else "other"
                if status == "failed":
                    diagnostics["provider_code"] = "server_error"
                self.assertEqual(caught.exception.diagnostics, diagnostics)
                self.assertNotIn("private", json.dumps(caught.exception.response()))
                self.assertEqual(opener.calls, 1)

    def test_refusal_has_distinct_code_without_refusal_text(self):
        opener = JSONResponseOpener({"status": "completed", "output": [{"type": "message", "content": [{"type": "refusal", "refusal": "private text"}]}]})
        with self.assertRaises(bridge.BridgeError) as caught:
            bridge.call_openai("test-key", {}, opener)
        self.assertEqual(caught.exception.code, "analysis_unavailable")
        self.assertEqual(caught.exception.diagnostics, {"stage": "api_response", "response_status": "completed"})
        self.assertNotIn("private text", json.dumps(caught.exception.response()))

    def test_rubric_loader_enforces_consistent_totals(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "rubric.json"
            path.write_text(json.dumps(rubric()))
            self.assertEqual(bridge.load_rubric(path), rubric())
            wrong = rubric(); wrong["base_points"] = 0
            path.write_text(json.dumps(wrong))
            with self.assertRaises(bridge.BridgeError):
                bridge.load_rubric(path)

    def test_rotating_spring_rubric_and_human_review(self):
        active = bridge.load_rubric(Path(__file__).resolve().parent.parent / "tests/fixtures/rotating-spring-system.json")
        self.assertEqual(active["total_points"], 16)
        self.assertEqual(active["base_points"], 0)
        ids = [item["id"] for item in active["criteria"]]
        schema = bridge.analysis_schema(active)
        self.assertEqual(schema["properties"]["criteria"]["items"]["properties"]["id"]["enum"], ids)
        result = {"criteria": [{"id": item["id"], "status": "uncertain" if item.get("review_note") else "correct", "page_id": "p1", "box": dict(BOX), "transcription": "Relevant work", "explanation": "Review evidence", "error_ids": []} for item in active["criteria"]], "errors": [], "review_notes": []}
        self.assertIs(bridge.validate_analysis(result, {"p1"}, active), result)
        app = bridge.BridgeApplication("test-key", CODE, bridge.DEFAULT_MODEL, active, lambda *args: result)
        self.assertEqual(app.health_response()["rubric_total"], 16)
        self.assertEqual(app.health_response()["rubric_fingerprint"], bridge.rubric_fingerprint(active))
        self.assertEqual(app.handle("POST", "/analyze", headers(), json.dumps(self.payload).encode())[0], 200)
        result["criteria"][-1]["status"] = "correct"
        with self.assertRaises(bridge.BridgeError):
            bridge.validate_analysis(result, {"p1"}, active)

    def test_revised_rotating_spring_rubric_allows_automatic_part_d(self):
        active = bridge.load_rubric()
        self.assertEqual(active["total_points"], 16)
        self.assertEqual(active["base_points"], 0)
        self.assertEqual(len(active["criteria"]), 7)
        ids = [item["id"] for item in active["criteria"]]
        schema = bridge.analysis_schema(active)
        self.assertEqual(schema["properties"]["criteria"]["items"]["properties"]["id"]["enum"], ids)
        result = {"criteria": [{"id": item["id"], "status": "uncertain" if item.get("review_note") else "correct", "page_id": "p1", "box": dict(BOX), "transcription": "Relevant work", "explanation": "Review evidence", "error_ids": []} for item in active["criteria"]], "errors": [], "review_notes": []}
        self.assertIs(bridge.validate_analysis(result, {"p1"}, active), result)
        app = bridge.BridgeApplication("test-key", CODE, bridge.DEFAULT_MODEL, active, lambda *args: result)
        self.assertEqual(app.health_response()["rubric_total"], 16)
        self.assertEqual(app.health_response()["rubric_fingerprint"], bridge.rubric_fingerprint(active))
        self.assertEqual(app.handle("POST", "/analyze", headers(), json.dumps(self.payload).encode())[0], 200)
        self.assertTrue(all(item["status"] == "correct" for item in result["criteria"]))
        self.assertFalse(any(item.get("review_note") for item in active["criteria"]))
        result["criteria"][-1].update(status="uncertain", page_id=None, box=None, transcription="")
        self.assertIs(bridge.validate_analysis(result, {"p1"}, active), result)

    def test_arbitrary_rubric_size_and_base_points(self):
        custom = rubric()
        custom["criteria"] = custom["criteria"][:1]
        custom["base_points"] = 3
        custom["total_points"] = 6
        self.assertEqual(bridge.validate_rubric(custom), custom)
        result = analysis(); result["criteria"] = result["criteria"][:1]
        self.assertIs(bridge.validate_analysis(result, {"p1"}, custom), result)
        wrong = copy.deepcopy(custom); wrong["criteria"].append(wrong["criteria"][0]); wrong["total_points"] = 9
        with self.assertRaises(ValueError):
            bridge.validate_rubric(wrong)

    def test_http_handler_rejects_auth_and_length_before_reading_images(self):
        class MustNotRead:
            def read(self, length):
                raise AssertionError("must not read")
        for h, expected in ((headers(Authorization=None, **{"Content-Length": "5"}), 401), (headers(**{"Content-Length": str(bridge.REQUEST_LIMIT + 1)}), 413), (headers(**{"Content-Length": "5", "Transfer-Encoding": "chunked"}), 400)):
            handler = object.__new__(bridge.Handler)
            handler.server = SimpleNamespace(application=self.app)
            handler.headers, handler.path, handler.rfile = h, "/analyze", MustNotRead()
            sent = []
            handler._send = lambda *args: sent.append(args)
            handler._handle("POST")
            self.assertEqual(sent[0][0], expected)
        self.assertEqual(self.calls, [])

    def test_http_handler_checks_null_origin_auth_and_small_health_cap_before_body(self):
        class MustNotRead:
            def read(self, length):
                raise AssertionError("must not read")
        cases = (
            ("/health", headers(Origin="null", Authorization=None, **{"Content-Length": "22"}), 401, "connection_code_invalid"),
            ("/analyze", headers(Origin="null", Authorization=None, **{"Content-Length": "22"}), 401, "connection_code_invalid"),
            ("/health", headers(Origin="null", **{"Content-Length": str(bridge.HEALTH_REQUEST_LIMIT + 1)}), 413, "request_too_large"),
            ("/health", headers(Origin="https://private.invalid", **{"Content-Length": "22"}), 403, "invalid_origin"),
            ("/health", headers(Origin="null", Host="localhost:8765", **{"Content-Length": "22"}), 403, "invalid_host"),
        )
        for path, h, expected_status, expected_code in cases:
            handler = object.__new__(bridge.Handler)
            handler.server = SimpleNamespace(application=self.app)
            handler.headers, handler.path, handler.rfile = h, path, MustNotRead()
            sent = []
            handler._send = lambda *args: sent.append(args)
            handler._handle("POST")
            self.assertEqual((sent[0][0], sent[0][1]["code"]), (expected_status, expected_code))
        self.assertEqual(self.calls, [])

    def test_http_handler_rejects_incomplete_body_without_provider_call(self):
        handler = object.__new__(bridge.Handler)
        handler.server = SimpleNamespace(application=self.app)
        handler.headers = headers(**{"Content-Length": "10"})
        handler.path, handler.rfile = "/analyze", io.BytesIO(b"short")
        sent = []
        handler._send = lambda *args: sent.append(args)
        handler._handle("POST")
        self.assertEqual(sent[0][1]["code"], "incomplete_request")
        self.assertEqual(sent[0][1]["diagnostics"], {"stage": "request_validation"})
        self.assertEqual(self.calls, [])


class StreamTests(unittest.TestCase):
    def test_prefix_publishes_only_complete_valid_rows(self):
        a = analysis()
        rows = []
        prefix = bridge.CriteriaPrefix(rubric(), {"p1"}, rows.append)
        text = json.dumps(a, ensure_ascii=False)
        for character in text:
            prefix.feed(character)
        self.assertEqual([r["id"] for r in rows], [r["id"] for r in a["criteria"]])
        self.assertTrue(all("error_ids" not in row for row in rows))
        rows.clear()
        prefix = bridge.CriteriaPrefix(rubric(), {"p1"}, rows.append)
        a["criteria"][0]["page_id"] = "bad"
        prefix.feed(json.dumps(a))
        self.assertNotIn(a["criteria"][0]["id"], [r["id"] for r in rows])

    def test_sse_uses_final_provider_response_and_reports_usage(self):
        a = analysis(); text = json.dumps(a)
        final = {"status":"completed", "output":[{"type":"message","content":[{"type":"output_text","text":text}]}],"usage":{"total_tokens":123}}
        def event(kind, **fields):
            return ("data: " + json.dumps({"type":kind, **fields}) + "\n\n").encode()
        wire = event("response.output_text.delta", delta=text[:20]) + event("response.output_text.delta", delta=text[20:]) + event("response.completed",response=final)
        class Opener:
            def open(self, req, timeout):
                self.body = json.loads(req.data)
                return io.BytesIO(wire)
        opener = Opener(); rows = []; parser = bridge.CriteriaPrefix(rubric(), {"p1"}, rows.append)
        result, usage = bridge.call_openai("key", {}, opener, include_usage=True, on_delta=parser.feed)
        self.assertTrue(opener.body["stream"])
        self.assertEqual(result,a); self.assertEqual(usage,{"total_tokens":123}); self.assertEqual(len(rows),len(a["criteria"]))
        with self.assertRaises(bridge.BridgeError) as caught:
            bridge.read_response_events(io.BytesIO(event("response.output_text.delta",delta=text)), lambda _: None)
        self.assertEqual(caught.exception.code,"incomplete_analysis")

    def test_application_stream_preserves_final_validation(self):
        a = analysis(); a["errors"] = [{"id":"broken"}]
        app = bridge.BridgeApplication("key", CODE, bridge.DEFAULT_MODEL, rubric())
        rows = []
        def mock_stream(key, body, delta):
            delta(json.dumps(a)); return a, {}
        app.streaming_provider = mock_stream
        status, value, _ = app.handle("POST", "/analyze", headers(), json.dumps({"pages":[{"id":"p1","data_url":IMAGE}]}).encode(), emit=rows.append)
        self.assertEqual(status,502); self.assertEqual(value["code"],"invalid_analysis"); self.assertTrue(rows)


if __name__ == "__main__":
    unittest.main()
