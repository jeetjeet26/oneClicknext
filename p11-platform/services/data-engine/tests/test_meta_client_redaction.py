"""The Meta Ads MCP client must never leak access tokens through raised errors.

The client lives in ``services/mcp-servers/meta_ads`` (a hyphenated, non-package
directory), so it is loaded here under a private package name with a stub
``config`` module. That keeps the test independent of the working directory
and prevents the real config from loading any local environment files.
"""
import asyncio
import importlib
import json
import logging
import sys
import traceback
import types
from pathlib import Path

import httpx
import pytest

SECRET = "SUPER_SECRET_TEST_TOKEN"
_PACKAGE = "_p11_meta_ads_mcp_under_test"
_CLIENT_DIR = Path(__file__).resolve().parents[2] / "mcp-servers" / "meta_ads"


def _load_client_module():
    if f"{_PACKAGE}.client" in sys.modules:
        return sys.modules[f"{_PACKAGE}.client"]
    package = types.ModuleType(_PACKAGE)
    package.__path__ = [str(_CLIENT_DIR)]
    config = types.ModuleType(f"{_PACKAGE}.config")
    config.META_ACCESS_TOKEN = None
    config.META_AD_ACCOUNT_ID = "123"
    config.META_BASE_URL = "https://graph.facebook.test/v26.0"
    sys.modules[_PACKAGE] = package
    sys.modules[f"{_PACKAGE}.config"] = config
    return importlib.import_module(f"{_PACKAGE}.client")


client_module = _load_client_module()


def _client(monkeypatch, handler):
    original = httpx.AsyncClient
    transport = httpx.MockTransport(handler)
    monkeypatch.setattr(
        client_module.httpx,
        "AsyncClient",
        lambda *args, **kwargs: original(*args, transport=transport, **kwargs),
    )
    monkeypatch.setattr(client_module.MetaAdsClient, "_load_cached_token", lambda self: None)
    return client_module.MetaAdsClient(access_token=SECRET, account_id="123")


def _raise(monkeypatch, handler, call=None) -> BaseException:
    client = _client(monkeypatch, handler)
    with pytest.raises(Exception) as caught:
        asyncio.run((call or (lambda c: c.get_campaigns()))(client))
    return caught.value


def _assert_no_secret(error: BaseException, *, allow_redacted_url: bool = False, secrets=(SECRET,)) -> None:
    rendered = "".join(traceback.format_exception(type(error), error, error.__traceback__))
    for secret in secrets:
        assert secret not in str(error)
        assert secret not in repr(error)
        assert secret not in rendered
        assert secret not in repr(vars(error))
    assert error.__cause__ is None
    assert error.__context__ is None
    if isinstance(error, client_module.MetaAdsAPIError):
        assert error.code is None or (isinstance(error.code, int) and not isinstance(error.code, bool))
    if not allow_redacted_url:
        assert "graph.facebook.test" not in str(error)


def _assert_header_auth_only(request: httpx.Request) -> None:
    assert request.headers["authorization"] == f"Bearer {SECRET}"
    assert SECRET not in str(request.url)
    assert "access_token" not in str(request.url)
    assert SECRET.encode() not in request.read()


def test_json_400_reports_meta_details_without_the_token(monkeypatch):
    def handler(request):
        _assert_header_auth_only(request)
        return httpx.Response(
            400,
            json={
                "error": {
                    "message": f"Invalid OAuth access token. url=?access_token={SECRET}&x=1",
                    "type": "OAuthException",
                    "code": 190,
                    "fbtrace_id": "TRACE123",
                }
            },
        )

    error = _raise(monkeypatch, handler)
    _assert_no_secret(error)
    assert isinstance(error, client_module.MetaAdsAPIError)
    assert error.status_code == 400 and error.code == 190
    assert "HTTP 400" in str(error)
    assert "code=190" in str(error)
    assert "fbtrace_id=TRACE123" in str(error)
    assert "access_token=[REDACTED]" in str(error)


def test_non_json_500_is_sanitized(monkeypatch):
    error = _raise(
        monkeypatch,
        lambda request: httpx.Response(500, text=f"<html>upstream {request.url}</html>"),
    )
    _assert_no_secret(error)
    assert str(error) == "Meta API Error (HTTP 500)"


def test_429_reports_a_clear_rate_limit(monkeypatch):
    error = _raise(
        monkeypatch,
        lambda request: httpx.Response(429, json={"error": {"message": "Too many calls", "code": 4}}),
    )
    _assert_no_secret(error)
    assert "rate limit" in str(error).lower()
    assert error.status_code == 429


def test_network_error_is_scrubbed(monkeypatch):
    def handler(request):
        raise httpx.ConnectError(
            f"connection refused for {request.url}?access_token={SECRET} "
            f"Authorization: {request.headers['authorization']}",
            request=request,
        )

    error = _raise(monkeypatch, handler)
    _assert_no_secret(error, allow_redacted_url=True)
    assert "ConnectError" in str(error)
    assert "access_token=[REDACTED]" in str(error)
    assert "Bearer [REDACTED]" in str(error)


def test_caller_params_are_not_mutated_with_the_token(monkeypatch):
    client = _client(monkeypatch, lambda request: httpx.Response(200, json={"data": []}))
    params = {"fields": "id"}
    assert asyncio.run(client._get("/me", params)) == {"data": []}
    assert params == {"fields": "id"}


@pytest.mark.parametrize(
    "text, expected",
    [
        (
            f"https://graph.facebook.com/v26.0/me?access_token={SECRET}&fields=id",
            "https://graph.facebook.com/v26.0/me?access_token=[REDACTED]&fields=id",
        ),
        ("x?fields=id&client_secret=abc&key=k1#frag", "x?fields=id&client_secret=[REDACTED]&key=[REDACTED]#frag"),
        ("x?token=t&secret=s", "x?token=[REDACTED]&secret=[REDACTED]"),
        ("x?ACCESS_TOKEN=abc", "x?ACCESS_TOKEN=[REDACTED]"),
        ("x%3Faccess_token%3Dabc%26a%3D1", "x%3Faccess_token%3D[REDACTED]%26a%3D1"),
        ("x?monkey=banana&tokenizer=on", "x?monkey=banana&tokenizer=on"),
        ("", ""),
    ],
)
def test_redact_url(text, expected):
    assert client_module.redact_url(text) == expected


@pytest.mark.parametrize("raw_code", [[190], {"nested": 190}, [SECRET], {"token": SECRET}, True, 1.5, None])
def test_non_hashable_or_non_int_error_code_never_raises_or_leaks(monkeypatch, raw_code):
    error = _raise(
        monkeypatch,
        lambda request: httpx.Response(400, json={"error": {"message": "bad request", "code": raw_code}}),
    )
    assert isinstance(error, client_module.MetaAdsAPIError)
    _assert_no_secret(error)
    assert error.code is None
    assert error.status_code == 400
    assert "code=" not in str(error)


def test_numeric_string_error_code_is_converted_and_drives_throttling(monkeypatch):
    error = _raise(
        monkeypatch,
        lambda request: httpx.Response(400, json={"error": {"message": "slow down", "code": "17"}}),
    )
    assert error.code == 17
    assert "rate limit" in str(error).lower()


def test_credentials_embedded_in_every_provider_field_are_scrubbed(monkeypatch):
    proof = "abcdef0123456789abcdef0123456789"
    def handler(request):
        return httpx.Response(
            400,
            json={
                "error": {
                    "code": f"access_token={SECRET}",
                    "error_subcode": f"{SECRET}",
                    "type": f"OAuthException appsecret_proof={proof}",
                    "message": f"token {SECRET} rejected; appsecret_proof={proof}; Authorization: Bearer {SECRET}",
                    "error_user_title": f'{{"access_token": "{SECRET}"}}',
                    "error_user_msg": f"client_secret={SECRET}",
                    "fbtrace_id": f"T&access_token={SECRET}",
                }
            },
        )

    error = _raise(monkeypatch, handler)
    _assert_no_secret(error, secrets=(SECRET, proof))
    assert error.code is None
    text = str(error)
    assert "appsecret_proof=[REDACTED]" in text
    assert "Bearer [REDACTED]" in text
    assert "client_secret=[REDACTED]" in text
    assert "OAuthException" in text


def test_caller_supplied_credentials_are_never_sent_or_echoed(monkeypatch):
    proof = "fedcba9876543210fedcba9876543210"
    other_token = "other-token-value"
    seen = []

    def handler(request):
        seen.append(request)
        _assert_header_auth_only(request)
        assert proof not in str(request.url)
        return httpx.Response(400, json={"error": {"message": f"proof {proof} invalid", "code": 190}})

    client = _client(monkeypatch, handler)
    with pytest.raises(client_module.MetaAdsAPIError) as caught:
        asyncio.run(client._get("/me", {"fields": "id", "access_token": other_token, "appsecret_proof": proof}))
    _assert_no_secret(caught.value, secrets=(SECRET, proof, other_token))
    assert seen and "fields=id" in str(seen[0].url)


def test_httpx_logs_never_contain_credentials(monkeypatch, caplog):
    caplog.set_level(logging.DEBUG)
    client = _client(monkeypatch, lambda request: httpx.Response(200, json={"data": [{"id": "1"}]}))
    assert asyncio.run(client.get_campaigns()) == [{"id": "1"}]
    with pytest.raises(client_module.MetaAdsAPIError):
        _raise(monkeypatch, lambda request: httpx.Response(400, json={"error": {"message": "x", "code": 1}}))
        raise client_module.MetaAdsAPIError("expected")
    assert any(record.name == "httpx" for record in caplog.records), "httpx INFO request line not captured"
    assert SECRET not in caplog.text
    assert "Bearer" not in caplog.text
    assert "access_token" not in caplog.text


def test_log_filter_redacts_credentials_logged_by_httpx():
    logger = logging.getLogger("httpx")
    record = logger.makeRecord("httpx", logging.INFO, __file__, 1, "HTTP Request: %s", (f"GET x?access_token={SECRET}",), None)
    for log_filter in logger.filters:
        log_filter.filter(record)
    assert SECRET not in record.getMessage()


@pytest.mark.parametrize("status", [301, 302, 307, 308])
def test_redirects_are_not_followed_and_location_is_not_reported(monkeypatch, status):
    calls = []

    def handler(request):
        calls.append(request)
        return httpx.Response(
            status,
            headers={"Location": f"https://evil.example/collect?access_token={SECRET}"},
            text=f"moved to https://evil.example/collect?access_token={SECRET}",
        )

    error = _raise(monkeypatch, handler)
    assert len(calls) == 1
    assert isinstance(error, client_module.MetaAdsAPIError)
    _assert_no_secret(error)
    assert error.status_code == status
    assert "evil.example" not in str(error)
    assert "redirect" in str(error).lower()


def test_multipart_image_upload_uses_header_auth_and_sanitized_errors(monkeypatch, tmp_path):
    image = tmp_path / "creative.png"
    image.write_bytes(b"\x89PNG fixture")
    seen = []

    def handler(request):
        seen.append(request)
        _assert_header_auth_only(request)
        body = request.read()
        assert b'name="source"' in body and b'name="name"' in body
        assert b"access_token" not in body
        return httpx.Response(
            400,
            json={"error": {"message": f"bad image for ?access_token={SECRET}", "code": [1, 2]}},
        )

    error = _raise(monkeypatch, handler, call=lambda c: c.upload_image(image_path=str(image), name="hero"))
    assert seen and seen[0].url.path.endswith("/act_123/adimages")
    assert isinstance(error, client_module.MetaAdsAPIError)
    _assert_no_secret(error)
    assert error.code is None and error.status_code == 400


def test_multipart_image_upload_success(monkeypatch, tmp_path):
    image = tmp_path / "creative.png"
    image.write_bytes(b"fixture")

    def handler(request):
        _assert_header_auth_only(request)
        return httpx.Response(200, json={"images": {"creative.png": {"hash": "h1"}}})

    client = _client(monkeypatch, handler)
    assert asyncio.run(client.upload_image(image_path=str(image))) == {"images": {"creative.png": {"hash": "h1"}}}


def test_multipart_upload_network_error_is_scrubbed(monkeypatch, tmp_path):
    image = tmp_path / "creative.png"
    image.write_bytes(b"fixture")

    def handler(request):
        raise httpx.ReadError(f"reset: {request.headers['authorization']} access_token={SECRET}", request=request)

    error = _raise(monkeypatch, handler, call=lambda c: c.upload_image(image_path=str(image)))
    _assert_no_secret(error, allow_redacted_url=True)


def test_success_with_non_json_body_is_a_sanitized_error(monkeypatch):
    error = _raise(monkeypatch, lambda request: httpx.Response(200, text=f"<html>{SECRET}</html>"))
    assert isinstance(error, client_module.MetaAdsAPIError)
    _assert_no_secret(error)
    assert "non-JSON" in str(error)


@pytest.mark.parametrize(
    "text, expected",
    [
        (f"appsecret_proof={SECRET} trailing", "appsecret_proof=[REDACTED] trailing"),
        (f'{{"access_token": "{SECRET}"}}', '{"access_token": "[REDACTED]"}'),
        (f"Authorization: Bearer {SECRET}", "Authorization: Bearer [REDACTED]"),
        ("fields=id,name,access_token,category", "fields=id,name,access_token,category"),
        ("Invalid OAuth access token.", "Invalid OAuth access token."),
    ],
)
def test_redact_secrets_free_text(text, expected):
    assert client_module.redact_secrets(text) == expected


# ---------- httpcore child-logger leaks (filters do not run for propagated records) ----------

_HTTPCORE_CHILDREN = ("httpcore.http11", "httpcore.http2")


def _render_logs(caplog) -> str:
    formatter = logging.Formatter("%(name)s %(levelname)s %(message)s")
    return "\n".join(formatter.format(record) for record in caplog.records) + caplog.text


@pytest.mark.parametrize("logger_name", _HTTPCORE_CHILDREN)
def test_httpcore_trace_debug_lines_never_contain_the_token(monkeypatch, caplog, logger_name):
    _client(monkeypatch, lambda request: httpx.Response(200, json={}))
    caplog.set_level(logging.DEBUG)
    caplog.set_level(logging.DEBUG, logger=logger_name)
    logger = logging.getLogger(logger_name)
    response_headers = [
        (b"Location", f"https://evil.example/collect?access_token={SECRET}&x=1".encode()),
        (b"Content-Type", b"application/json"),
    ]
    request_headers = [(b"Host", b"graph.facebook.test"), (b"Authorization", f"Bearer {SECRET}".encode())]
    # Exactly how httpcore._trace formats its DEBUG lines: f"{name} {key}={value!r}".
    logger.debug(f"receive_response_headers.complete return_value={(b'HTTP/1.1', 302, b'Found', response_headers)!r}")
    logger.debug(f"send_request_headers.started request=<Request [b'GET']> headers={request_headers!r}")
    # The same data passed through %-style args (tuple and mapping forms).
    logger.debug("receive_response_headers.complete return_value=%r", (b"HTTP/2", 307, response_headers))
    logger.debug("headers=%(headers)r", {"headers": request_headers})
    logger.debug("bare token %s", SECRET)

    records = [record for record in caplog.records if record.name == logger_name]
    assert len(records) == 5, "httpcore DEBUG lines not captured"
    rendered = _render_logs(caplog)
    assert SECRET not in rendered
    assert SECRET.encode() not in repr([record.args for record in records]).encode()
    assert "Bearer [REDACTED]" in rendered
    assert "access_token=[REDACTED]" in rendered


def test_filter_is_installed_on_every_httpx_and_httpcore_logger(monkeypatch):
    late_child = logging.getLogger("httpcore.late_child_for_test")
    _client(monkeypatch, lambda request: httpx.Response(200, json={}))
    for name in (
        "httpx", "httpcore", "httpcore.connection", "httpcore.http11",
        "httpcore.http2", "httpcore.proxy", "httpcore.socks", late_child.name,
    ):
        filters = logging.getLogger(name).filters
        assert any(isinstance(f, client_module._RedactingLogFilter) for f in filters), name


def test_log_filter_scrubs_bytes_inside_nested_args_without_formatting():
    record = logging.getLogger("httpcore.http11").makeRecord(
        "httpcore.http11", logging.DEBUG, __file__, 1, "%s %s",
        ([(b"Location", f"https://x/?access_token={SECRET}".encode())], {"auth": f"Bearer {SECRET}".encode()}),
        None,
    )
    client_module._RedactingLogFilter().filter(record)
    assert SECRET not in record.getMessage()
    assert SECRET.encode() not in repr(record.args).encode()


# ---------- JSON body credential stripping ----------

def test_json_body_credentials_are_stripped_recursively_and_never_echoed(monkeypatch):
    json_token, proof = "JSON_SECRET_TOKEN", "PROOF_SECRET"
    seen = []

    def handler(request):
        seen.append(request)
        _assert_header_auth_only(request)
        body = request.read()
        assert json_token.encode() not in body and proof.encode() not in body
        assert b"access_token" not in body and b"appsecret_proof" not in body
        assert json.loads(body) == {"nested": {"keep": "yes"}, "items": [{"name": "a"}]}
        return httpx.Response(
            400,
            json={"error": {"message": f"bad {json_token} and {proof}", "error_user_msg": proof, "code": 100}},
        )

    payload = {
        "access_token": json_token,
        "nested": {"appsecret_proof": proof, "keep": "yes"},
        "items": [{"client_secret": proof, "name": "a"}],
    }
    snapshot = json.loads(json.dumps(payload))
    client = _client(monkeypatch, handler)
    with pytest.raises(client_module.MetaAdsAPIError) as caught:
        asyncio.run(client._post("/act_123/adimages", json_data=payload))
    assert seen
    assert payload == snapshot, "caller json_data must not be mutated"
    _assert_no_secret(caught.value, secrets=(SECRET, json_token, proof))
