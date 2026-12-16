import asyncio

import httpx
import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from routers import meta_accounts as api


def test_discovery_requires_the_service_key(monkeypatch):
    monkeypatch.setenv("DATA_ENGINE_API_KEY", "service")
    monkeypatch.delenv("META_ACCESS_TOKEN", raising=False)
    app = FastAPI()
    app.include_router(api.router)
    client = TestClient(app)
    assert client.get("/meta-ads/accounts").status_code == 401
    assert client.get("/meta-ads/accounts", headers={"Authorization": "Bearer other"}).status_code == 401
    headers = {"Authorization": "Bearer service"}
    assert client.get("/meta-ads/accounts", headers=headers).json() == {"detail": "meta_not_configured"}
    monkeypatch.setenv("META_ACCESS_TOKEN", "provider")

    async def discover(_, token):
        assert token == "provider"
        return [{"id": "act_12"}]

    monkeypatch.setattr(api, "discover_accounts", discover)
    result = client.get("/meta-ads/accounts", headers=headers)
    assert result.json() == {"accounts": [{"id": "act_12"}]}
    assert "no-store" in result.headers["cache-control"]

    async def failure(*args):
        raise RuntimeError("provider secret")

    monkeypatch.setattr(api, "discover_accounts", failure)
    assert client.get("/meta-ads/accounts", headers=headers).json() == {"detail": "meta_lookup_failed"}


def read(handler):
    async def fetch():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            return await api.discover_accounts(client, "credential")
    return asyncio.run(fetch())


def test_meta_pagination_keeps_host_fixed_and_redacts_unlisted_fields():
    def provider(req):
        assert req.url.host == "graph.facebook.com"
        assert req.headers["authorization"] == "Bearer credential"
        assert "access_token" not in req.url.params
        if req.url.params.get("after") == "two":
            return httpx.Response(200, json={"data": [{"id": "act_2", "currency": "USD"}]})
        return httpx.Response(200, json={"data": [{"id": "act_1", "name": "Test", "access_token": "secret"}],
                                      "paging": {"next": "https://example.org/", "cursors": {"after": "two"}}})
    assert read(provider) == [{"id": "act_1", "name": "Test"}, {"id": "act_2", "currency": "USD"}]


@pytest.mark.parametrize("code,detail", [(190, "meta_authorization_expired"), (4, "meta_rate_limited"),
                                          (200, "meta_permission_denied"), (1, "meta_lookup_failed")])
def test_provider_failure_is_redacted(code, detail):
    with pytest.raises(HTTPException) as e:
        read(lambda _: httpx.Response(400, json={"error": {"message": "secret", "code": code}}))
    assert e.value.detail == detail


def test_repeated_cursors_fail_instead_of_showing_partial_list():
    with pytest.raises(ValueError):
        read(lambda _: httpx.Response(200, json={"data": [], "paging": {"next": "x", "cursors": {"after": "y"}}}))
