"""Read-only account discovery using the same server credential as imports."""
import asyncio
import os
from typing import Optional

import httpx
from fastapi import APIRouter, Header, HTTPException
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field

from utils.auth import verify_service_key

router = APIRouter()
_ACCOUNTS_URL = "https://graph.facebook.com/v26.0/me/adaccounts"


class Account(BaseModel):
    # Never pass through provider paging URLs, tokens, or unrelated fields.
    model_config = ConfigDict(strict=True, extra="ignore")
    id: str = Field(pattern=r"^act_[0-9]+$")
    name: str | None = None
    account_status: int | None = None
    currency: str | None = None
    timezone_name: str | None = None
    amount_spent: str | None = None


async def discover_accounts(client, token):
    params = {"limit": "100", "fields": ",".join(Account.model_fields)}
    accounts, cursors = {}, set()
    for _ in range(100):
        response = await client.get(_ACCOUNTS_URL, params=params, headers={"Authorization": f"Bearer {token}"})
        if response.status_code == 429:
            raise HTTPException(503, "meta_rate_limited")
        page = response.json()
        if not response.is_success or "error" in page:
            code = (page.get("error") or {}).get("code")
            if code in (102, 190) or response.status_code == 401:
                raise HTTPException(502, "meta_authorization_expired")
            if code in (4, 17, 32, 613, 80004):
                raise HTTPException(503, "meta_rate_limited")
            if code in (10, 200) or response.status_code == 403:
                raise HTTPException(502, "meta_permission_denied")
            raise HTTPException(502, "meta_lookup_failed")
        if not isinstance(page["data"], list):
            raise ValueError("Incomplete account list")
        for raw in page["data"]:
            item = Account.model_validate(raw)
            accounts[item.id] = item.model_dump(exclude_none=True)
        paging = page.get("paging", {})
        if not paging.get("next"):
            return list(accounts.values())
        # Follow only the cursor. The request destination is always fixed.
        after = paging["cursors"]["after"]
        if not isinstance(after, str) or not after or after in cursors:
            raise ValueError("Invalid cursor")
        cursors.add(after)
        params["after"] = after
    raise ValueError("Too many pages")


@router.get("/meta-ads/accounts")
async def meta_accounts(authorization: Optional[str] = Header(None)):
    verify_service_key(authorization)
    token = os.environ.get("META_ACCESS_TOKEN", "").strip()
    if not token:
        raise HTTPException(503, "meta_not_configured")
    try:
        async with httpx.AsyncClient(timeout=12, follow_redirects=False) as client:
            accounts = await asyncio.wait_for(discover_accounts(client, token), timeout=22)
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(502, "meta_lookup_failed") from None
    return JSONResponse({"accounts": accounts}, headers={"Cache-Control": "private, no-store"})
