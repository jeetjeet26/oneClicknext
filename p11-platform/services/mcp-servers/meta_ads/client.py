"""Meta Graph API client for ads management.

Credential handling rules (regression-tested in
``services/data-engine/tests/test_meta_client_redaction.py``):

* The access token travels only in the ``Authorization: Bearer`` header. It is
  never placed in a URL query string or a request body, so httpx's INFO request
  log line, redirect ``Location`` handling and exception messages that embed the
  request URL cannot expose it.
* Redirects are never followed; a 3xx is reported as a sanitized failure.
* Every failure is raised as ``MetaAdsAPIError`` outside any ``except`` block,
  so no httpx exception is chained as ``__cause__`` or ``__context__``.
* Provider error fields are scrubbed of credential parameters, ``Bearer``
  values and literal occurrences of the active credentials. ``code`` is stored
  only as a validated ``int``.
"""
import httpx
import json
import logging
import re
from typing import Any, Optional, Literal
from pathlib import Path
from .config import META_ACCESS_TOKEN, META_BASE_URL, META_AD_ACCOUNT_ID

# Token cache location (inspired by meta-ads-mcp)
TOKEN_CACHE = Path.home() / ".meta-ads-mcp" / "token_cache.json"

REDACTED = "[REDACTED]"
# Value of a credential parameter: stops at a separator, quote, or URL-encoded '&'.
_PARAM_VALUE = r"(?:(?!%26)[^&;#\s'\",<>])"
_SENSITIVE_QUERY_PARAM = re.compile(
    r"(?i)((?:[?&;]|%3F|%26)(?:access_token|client_secret|appsecret_proof|token|secret|key)(?:=|%3D))"
    rf"{_PARAM_VALUE}*",
)
# Credential names written anywhere in free text: "appsecret_proof=..", "access_token: ..", JSON keys.
_SENSITIVE_ASSIGNMENT = re.compile(
    r"(?i)((?<![A-Za-z0-9])(?:access_token|appsecret_proof|client_secret|app_secret)"
    r"[\"']?\s*(?:=|:|%3D)\s*[\"']?)"
    rf"{_PARAM_VALUE}+",
)
_BEARER = re.compile(r"(?i)\b(Bearer)(\s+|%20|\+)[A-Za-z0-9._~+/=\-]+")
_SENSITIVE_PARAM_NAMES = frozenset({"access_token", "appsecret_proof", "client_secret", "app_secret"})
# Meta Graph error codes that signal throttling even when the HTTP status is 400/403.
_META_RATE_LIMIT_CODES = frozenset({4, 17, 32, 613, 80000, 80003, 80004, 80014})
_MAX_FIELD_CHARS = 500
_MIN_LITERAL_SECRET_CHARS = 8


def redact_secrets(text: Any) -> str:
    """Replace credential values in any text (URLs, headers, prose) with [REDACTED]."""
    if text is None:
        return ""
    scrubbed = str(text)
    if not scrubbed:
        return scrubbed
    scrubbed = _SENSITIVE_QUERY_PARAM.sub(lambda match: f"{match.group(1)}{REDACTED}", scrubbed)
    scrubbed = _SENSITIVE_ASSIGNMENT.sub(lambda match: f"{match.group(1)}{REDACTED}", scrubbed)
    return _BEARER.sub(lambda match: f"{match.group(1)}{match.group(2)}{REDACTED}", scrubbed)


def redact_url(text: str) -> str:
    """Backward-compatible name for :func:`redact_secrets`."""
    if not text:
        return text
    return redact_secrets(text)


# Literal credential values seen by this process (active tokens and values dropped from
# caller params/bodies). Log records are scrubbed of them as well as of the patterns above.
_LITERAL_SECRETS: set[str] = set()
_MAX_LITERAL_SECRETS = 256


def _register_literal_secrets(values: Any) -> None:
    for value in values or ():
        if isinstance(value, str) and len(value) >= _MIN_LITERAL_SECRET_CHARS:
            if len(_LITERAL_SECRETS) >= _MAX_LITERAL_SECRETS and value not in _LITERAL_SECRETS:
                _LITERAL_SECRETS.pop()
            _LITERAL_SECRETS.add(value)


def _scrub_literals(text: str, secrets: Any) -> str:
    for secret in secrets:
        if isinstance(secret, str) and len(secret) >= _MIN_LITERAL_SECRET_CHARS and secret in text:
            text = text.replace(secret, REDACTED)
    return text


def _scrub_log_text(text: str) -> str:
    return _scrub_literals(redact_secrets(text), tuple(_LITERAL_SECRETS))


def _scrub_log_value(value: Any, depth: int = 0) -> Any:
    """Scrub str/bytes leaves inside log args (tuples, lists, dicts), preserving container types."""
    if depth > 8:
        return value
    if isinstance(value, str):
        return _scrub_log_text(value)
    if isinstance(value, (bytes, bytearray)):
        decoded = bytes(value).decode("utf-8", errors="surrogateescape")
        scrubbed = _scrub_log_text(decoded)
        if scrubbed == decoded:
            return value
        return scrubbed.encode("utf-8", errors="surrogateescape")
    if isinstance(value, tuple):
        return tuple(_scrub_log_value(item, depth + 1) for item in value)
    if isinstance(value, list):
        return [_scrub_log_value(item, depth + 1) for item in value]
    if isinstance(value, dict):
        return {key: _scrub_log_value(item, depth + 1) for key, item in value.items()}
    return value


class _RedactingLogFilter(logging.Filter):
    """Defense in depth: scrub credentials from httpx/httpcore log records.

    Python runs a logger's filters only for records created on that logger, not for
    records propagated from children, so this filter is installed on every
    ``httpx``/``httpcore`` logger individually (see :func:`_install_log_redaction`).
    """

    def filter(self, record: logging.LogRecord) -> bool:
        try:
            message = record.getMessage()
        except Exception:  # pragma: no cover - malformed third-party record
            message = None
        if message is not None:
            redacted = _scrub_log_text(message)
            if redacted != message:
                # Collapse to the scrubbed final text so no formatter can re-render raw args.
                record.msg, record.args = redacted, ()
                return True
        if record.args:
            record.args = _scrub_log_value(record.args)
        return True


_REDACTED_LOGGER_ROOTS = ("httpx", "httpcore")
_REDACTED_LOGGER_NAMES = (
    "httpx",
    "httpcore",
    "httpcore.connection",
    "httpcore.http11",
    "httpcore.http2",
    "httpcore.proxy",
    "httpcore.socks",
)


def _install_log_redaction() -> None:
    """Attach the redaction filter to httpx/httpcore and every existing child logger."""
    names = set(_REDACTED_LOGGER_NAMES)
    for name in list(logging.Logger.manager.loggerDict):
        if isinstance(name, str) and any(
            name == root or name.startswith(f"{root}.") for root in _REDACTED_LOGGER_ROOTS
        ):
            names.add(name)
    for name in names:
        target = logging.getLogger(name)
        if not any(isinstance(existing, _RedactingLogFilter) for existing in target.filters):
            target.addFilter(_RedactingLogFilter())


_install_log_redaction()


def _collect_strings(value: Any, into: list[str], depth: int = 0) -> None:
    """Collect every string (or scalar) leaf of a dropped credential value."""
    if value is None or depth > 32:
        return
    if isinstance(value, dict):
        for item in value.values():
            _collect_strings(item, into, depth + 1)
    elif isinstance(value, (list, tuple, set)):
        for item in value:
            _collect_strings(item, into, depth + 1)
    elif isinstance(value, (bytes, bytearray)):
        into.append(bytes(value).decode("utf-8", errors="replace"))
    else:
        into.append(str(value))


def _coerce_error_code(value: Any) -> Optional[int]:
    """Accept only a scalar int (or an all-digit string); anything else is not a Meta code."""
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value
    if isinstance(value, str) and re.fullmatch(r"\s*-?\d{1,12}\s*", value):
        return int(value)
    return None


class MetaAdsAPIError(Exception):
    """A sanitized Meta Graph API failure that never carries request URLs or credentials."""

    def __init__(self, message: str, status_code: Optional[int] = None, code: Optional[int] = None):
        super().__init__(message)
        self.status_code = status_code if isinstance(status_code, int) and not isinstance(status_code, bool) else None
        self.code = _coerce_error_code(code)


class MetaAdsClient:
    """
    Client for Meta Marketing API.
    
    Features:
    - Token caching for OAuth persistence
    - Header-only (Bearer) authentication
    - Rate limit handling
    - Sanitized error messages
    """
    
    def __init__(self, access_token: Optional[str] = None, account_id: Optional[str] = None):
        self.access_token = access_token or self._load_cached_token() or META_ACCESS_TOKEN
        self.account_id = account_id or META_AD_ACCOUNT_ID
        self.base_url = META_BASE_URL
        
        if not self.access_token:
            raise ValueError("Meta access token not configured. Run authentication setup.")
        _register_literal_secrets([self.access_token])
        _install_log_redaction()
    
    def _load_cached_token(self) -> Optional[str]:
        """Load cached OAuth token if available."""
        if TOKEN_CACHE.exists():
            try:
                with open(TOKEN_CACHE) as f:
                    data = json.load(f)
                    return data.get("access_token")
            except Exception:
                return None
        return None
    
    def _save_token(self, token: str):
        """Cache OAuth token for future use."""
        TOKEN_CACHE.parent.mkdir(parents=True, exist_ok=True)
        with open(TOKEN_CACHE, "w") as f:
            json.dump({"access_token": token}, f)

    def _auth_headers(self) -> dict[str, str]:
        return {"Authorization": f"Bearer {self.access_token}"}

    @staticmethod
    def _without_credentials(values: Optional[dict]) -> tuple[dict, list[str]]:
        """Copy caller params, dropping any credential the caller tried to pass.

        Returns the cleaned copy plus the dropped values so they are still scrubbed
        from any provider error text. Authentication is header-only.
        """
        cleaned, dropped = {}, []
        for key, value in dict(values or {}).items():
            if isinstance(key, str) and key.lower() in _SENSITIVE_PARAM_NAMES:
                _collect_strings(value, dropped)
                continue
            cleaned[key] = value
        return cleaned, dropped

    @staticmethod
    def _json_without_credentials(value: Any) -> tuple[Any, list[str]]:
        """Deep-copy a JSON body, removing credential keys at any depth.

        The caller's object is never mutated. Dropped string values are returned so
        they are scrubbed from error text and log records.
        """
        dropped: list[str] = []

        def strip(node: Any, depth: int) -> Any:
            if depth > 32:
                return node
            if isinstance(node, dict):
                result = {}
                for key, item in node.items():
                    if isinstance(key, str) and key.lower() in _SENSITIVE_PARAM_NAMES:
                        _collect_strings(item, dropped)
                        continue
                    result[key] = strip(item, depth + 1)
                return result
            if isinstance(node, list):
                return [strip(item, depth + 1) for item in node]
            if isinstance(node, tuple):
                return [strip(item, depth + 1) for item in node]
            return node

        return strip(value, 0), dropped

    async def _request(
        self, 
        method: Literal["GET", "POST", "DELETE"],
        endpoint: str, 
        params: Optional[dict] = None,
        json_data: Optional[dict] = None,
        *,
        data: Optional[dict] = None,
        files: Optional[dict] = None,
    ) -> dict[str, Any]:
        """Make a Graph API request; every request, including multipart uploads, goes through here.

        Failures are raised after the ``except`` block as sanitized
        ``MetaAdsAPIError`` values, so neither ``__cause__`` nor ``__context__``
        refers to an httpx exception.
        """
        if method not in ("GET", "POST", "DELETE"):
            raise ValueError("Unsupported Meta API method")
        query, dropped_query = self._without_credentials(params)
        form, dropped_form = self._without_credentials(data)
        body, dropped_body = self._json_without_credentials(json_data)
        extra_secrets = dropped_query + dropped_form + dropped_body
        _register_literal_secrets(extra_secrets)
        _install_log_redaction()

        kwargs: dict[str, Any] = {"params": query, "headers": self._auth_headers()}
        if method == "POST":
            if files is not None:
                kwargs["files"] = files
                if form:
                    kwargs["data"] = form
            elif json_data is not None:
                kwargs["json"] = body
            elif form:
                kwargs["data"] = form

        failure: Optional[MetaAdsAPIError] = None
        response: Optional[httpx.Response] = None
        async with httpx.AsyncClient(timeout=30.0, follow_redirects=False) as client:
            try:
                response = await client.request(method, f"{self.base_url}{endpoint}", **kwargs)
            except httpx.RequestError as e:
                failure = MetaAdsAPIError(
                    f"Meta API request failed ({type(e).__name__}): "
                    f"{self._scrub(str(e), extra_secrets) or 'network error'}"
                )
            except httpx.HTTPError as e:
                failure = MetaAdsAPIError(f"Meta API request failed ({type(e).__name__})")

        if failure is None and response is not None:
            if response.is_success:
                payload: Any = None
                try:
                    payload = response.json()
                except ValueError:
                    failure = MetaAdsAPIError(
                        f"Meta API returned a non-JSON response (HTTP {response.status_code})",
                        status_code=response.status_code,
                    )
                if failure is None:
                    return payload
            else:
                failure = self._http_status_failure(response, extra_secrets)

        raise failure or MetaAdsAPIError("Meta API request failed")

    def _scrub(self, text: Any, extra_secrets: Optional[list[str]] = None) -> str:
        """Redact credential patterns and any literal occurrence of an active credential."""
        return _scrub_literals(redact_secrets(text), [self.access_token, *(extra_secrets or [])])

    def _http_status_failure(
        self, response: httpx.Response, extra_secrets: Optional[list[str]] = None,
    ) -> MetaAdsAPIError:
        """Build a sanitized error from Meta's error payload. Never includes the URL or Location."""
        status = response.status_code
        error: dict = {}
        try:
            payload = response.json()
            candidate = payload.get("error") if isinstance(payload, dict) else None
            if isinstance(candidate, dict):
                error = candidate
        except Exception:
            error = {}

        code = _coerce_error_code(error.get("code"))
        subcode = _coerce_error_code(error.get("error_subcode"))

        if status == 429 or code in _META_RATE_LIMIT_CODES:
            summary = f"Meta API rate limit reached (HTTP {status}); retry after the limit resets"
        elif 300 <= status < 400:
            summary = f"Meta API returned an unexpected redirect (HTTP {status}); redirects are not followed"
        else:
            summary = f"Meta API Error (HTTP {status})"

        details = []
        if code is not None:
            details.append(f"code={code}")
        if subcode is not None:
            details.append(f"error_subcode={subcode}")
        for field in ("type", "message", "error_user_title", "error_user_msg", "fbtrace_id"):
            value = error.get(field)
            if isinstance(value, bool) or not isinstance(value, (str, int)) or value == "":
                continue
            details.append(f"{field}={self._scrub(value, extra_secrets)[:_MAX_FIELD_CHARS]}")
        text = f"{summary}: {', '.join(details)}" if details else summary
        return MetaAdsAPIError(self._scrub(text, extra_secrets), status_code=status, code=code)
    
    async def _get(self, endpoint: str, params: Optional[dict] = None) -> dict[str, Any]:
        """Make a GET request to the Graph API."""
        return await self._request("GET", endpoint, params)
    
    async def _post(self, endpoint: str, params: Optional[dict] = None, json_data: Optional[dict] = None) -> dict[str, Any]:
        """Make a POST request to the Graph API."""
        return await self._request("POST", endpoint, params, json_data)
    
    async def _delete(self, endpoint: str, params: Optional[dict] = None) -> dict[str, Any]:
        """Make a DELETE request to the Graph API."""
        return await self._request("DELETE", endpoint, params)
    
    # ========== ACCOUNT MANAGEMENT ==========
    
    async def get_ad_accounts(self) -> list[dict[str, Any]]:
        """Get all ad accounts the user has access to."""
        result = await self._get("/me/adaccounts", {
            "fields": "id,name,account_status,currency,timezone_name,amount_spent"
        })
        return result.get("data", [])
    
    async def get_account_info(self, account_id: Optional[str] = None) -> dict[str, Any]:
        """Get detailed info about an ad account."""
        acct = account_id or self.account_id
        return await self._get(f"/act_{acct}", {
            "fields": "id,name,account_status,currency,timezone_name,amount_spent,spend_cap,balance"
        })
    
    # ========== CAMPAIGN MANAGEMENT ==========
    
    async def get_campaigns(
        self, 
        account_id: Optional[str] = None,
        limit: int = 50
    ) -> list[dict[str, Any]]:
        """Get campaigns for an ad account."""
        acct = account_id or self.account_id
        result = await self._get(f"/act_{acct}/campaigns", {
            "fields": "id,name,status,objective,daily_budget,lifetime_budget,created_time,updated_time",
            "limit": limit
        })
        return result.get("data", [])
    
    async def get_campaign_insights(
        self,
        account_id: Optional[str] = None,
        date_preset: str = "last_30d",
        limit: int = 50
    ) -> list[dict[str, Any]]:
        """Get campaign performance insights."""
        acct = account_id or self.account_id
        result = await self._get(f"/act_{acct}/insights", {
            "level": "campaign",
            "fields": "campaign_id,campaign_name,impressions,clicks,spend,ctr,cpc,conversions,actions",
            "date_preset": date_preset,
            "limit": limit
        })
        return result.get("data", [])
    
    async def get_daily_campaign_insights(
        self, account_id: str, date_range: str, reference_time=None, *, campaign_ids: list[str] | None = None,
    ) -> dict[str, Any]:
        """Read a complete daily report; an incomplete page sequence is an error."""
        from shared.daily_reports import ReportValidationError, DATE_RANGES, account_id as clean_account, reporting_window

        acct = clean_account(account_id, 'meta_ads')
        if date_range not in DATE_RANGES:
            raise ReportValidationError('Unsupported date range')
        if campaign_ids is not None and (
            not isinstance(campaign_ids, list) or not 1 <= len(campaign_ids) <= 50
            or any(not isinstance(value, str) or not re.fullmatch(r'[0-9]{1,30}', value) for value in campaign_ids)
            or len(set(campaign_ids)) != len(campaign_ids)
        ):
            raise ReportValidationError('Meta Ads reporting scope needs a valid campaign ID list')
        account = await self._get(f'/act_{acct}', {
            'fields': 'account_id,currency,timezone_name',
        })
        if not isinstance(account, dict) or str(account.get('account_id')) != acct:
            raise ReportValidationError('Meta returned an unexpected account')
        start, end = reporting_window(date_range, account.get('timezone_name'), reference_time)
        params = {
            'level': 'campaign', 'time_increment': 1,
            'time_range': json.dumps({'since': start, 'until': end}),
            'fields': 'account_id,account_currency,campaign_id,campaign_name,date_start,date_stop,impressions,clicks,spend,actions',
            'limit': 100,
        }
        reports = []
        if campaign_ids is None:
            reports.append((f'/act_{acct}/insights', None))
        else:
            for campaign_id in campaign_ids:
                campaign = await self._get(f'/{campaign_id}', {'fields': 'id,account_id'})
                if not isinstance(campaign, dict) or campaign.get('id') != campaign_id or campaign.get('account_id') != acct:
                    raise ReportValidationError('A configured Meta campaign could not be verified in this ad account')
                reports.append((f'/{campaign_id}/insights', campaign_id))

        rows, pages = [], 0
        for endpoint, campaign_id in reports:
            report_params = dict(params)
            cursors = set()
            while True:
                # Keep the token on the verified endpoint through pagination.
                page = await self._get(endpoint, dict(report_params))
                pages += 1
                if not isinstance(page, dict) or 'error' in page or not isinstance(page.get('data'), list):
                    raise ReportValidationError('Meta daily report page was not confirmed')
                for row in page['data']:
                    if not isinstance(row, dict):
                        raise ReportValidationError('Meta daily report contains an invalid row')
                    if campaign_id is not None and row.get('campaign_id') != campaign_id:
                        raise ReportValidationError('Meta returned a campaign outside the property reporting scope')
                    rows.append({
                        'account_id': row.get('account_id'), 'currency': row.get('account_currency'),
                        'date': row.get('date_start'), 'date_stop': row.get('date_stop'),
                        'campaign_id': row.get('campaign_id'), 'campaign_name': row.get('campaign_name'),
                        'spend': row.get('spend'), 'impressions': row.get('impressions'),
                        'clicks': row.get('clicks'), 'actions': row.get('actions', []),
                    })
                if len(rows) > 50_000 or pages > 500:
                    raise ReportValidationError('Daily report exceeds the bounded import capacity')
                paging = page.get('paging', {})
                if not isinstance(paging, dict):
                    raise ReportValidationError('Meta daily report pagination was not confirmed')
                if not paging.get('next'):
                    break
                cursor_data = paging.get('cursors', {})
                after = cursor_data.get('after') if isinstance(cursor_data, dict) else None
                if not isinstance(after, str) or not after or after in cursors:
                    raise ReportValidationError('Meta daily report pagination did not advance')
                cursors.add(after)
                report_params['after'] = after
        return {'account_id': acct, 'currency': account.get('currency'),
                'timezone': account.get('timezone_name'), 'start_date': start, 'end_date': end, 'rows': rows,
                'pagination_complete': True, 'pages': pages}

    # ========== ADSET MANAGEMENT ==========
    
    async def get_adsets(
        self,
        campaign_id: Optional[str] = None,
        account_id: Optional[str] = None,
        limit: int = 50
    ) -> list[dict[str, Any]]:
        """Get ad sets, optionally filtered by campaign."""
        if campaign_id:
            endpoint = f"/{campaign_id}/adsets"
        else:
            acct = account_id or self.account_id
            endpoint = f"/act_{acct}/adsets"
        
        result = await self._get(endpoint, {
            "fields": "id,name,status,targeting,daily_budget,optimization_goal,bid_strategy",
            "limit": limit
        })
        return result.get("data", [])
    
    async def get_adset_insights(
        self,
        account_id: Optional[str] = None,
        date_preset: str = "last_30d",
        limit: int = 50
    ) -> list[dict[str, Any]]:
        """Get ad set performance insights."""
        acct = account_id or self.account_id
        result = await self._get(f"/act_{acct}/insights", {
            "level": "adset",
            "fields": "adset_id,adset_name,impressions,clicks,spend,ctr,cpc,conversions",
            "date_preset": date_preset,
            "limit": limit
        })
        return result.get("data", [])
    
    # ========== AD MANAGEMENT ==========
    
    async def get_ads(
        self,
        adset_id: Optional[str] = None,
        account_id: Optional[str] = None,
        limit: int = 50
    ) -> list[dict[str, Any]]:
        """Get ads, optionally filtered by ad set."""
        if adset_id:
            endpoint = f"/{adset_id}/ads"
        else:
            acct = account_id or self.account_id
            endpoint = f"/act_{acct}/ads"
        
        result = await self._get(endpoint, {
            "fields": "id,name,status,creative,effective_status",
            "limit": limit
        })
        return result.get("data", [])
    
    async def get_ad_insights(
        self,
        account_id: Optional[str] = None,
        date_preset: str = "last_30d",
        limit: int = 100
    ) -> list[dict[str, Any]]:
        """Get ad-level performance insights."""
        acct = account_id or self.account_id
        result = await self._get(f"/act_{acct}/insights", {
            "level": "ad",
            "fields": "ad_id,ad_name,impressions,clicks,spend,ctr,cpc,conversions",
            "date_preset": date_preset,
            "limit": limit
        })
        return result.get("data", [])
    
    async def get_custom_audiences(
        self,
        account_id: Optional[str] = None,
        limit: int = 50
    ) -> list[dict[str, Any]]:
        """Get custom audiences."""
        acct = account_id or self.account_id
        result = await self._get(f"/act_{acct}/customaudiences", {
            "fields": "id,name,subtype,approximate_count,data_source",
            "limit": limit
        })
        return result.get("data", [])
    
    # ========== TARGETING TOOLS (Inspired by meta-ads-mcp) ==========
    
    async def search_interests(
        self,
        query: str,
        account_id: Optional[str] = None,
        limit: int = 25
    ) -> list[dict[str, Any]]:
        """Search for interest targeting options."""
        result = await self._get("/search", {
            "type": "adinterest",
            "q": query,
            "limit": limit
        })
        return result.get("data", [])
    
    async def get_interest_suggestions(
        self,
        interest_list: list[str],
        account_id: Optional[str] = None,
        limit: int = 25
    ) -> list[dict[str, Any]]:
        """Get related interest suggestions."""
        acct = account_id or self.account_id
        result = await self._get(f"/act_{acct}/targetingsuggestions", {
            "interest_list": json.dumps(interest_list),
            "limit": limit
        })
        return result.get("data", [])
    
    async def validate_interests(
        self,
        interest_list: Optional[list[str]] = None,
        interest_fbid_list: Optional[list[str]] = None,
        account_id: Optional[str] = None
    ) -> dict[str, Any]:
        """Validate interest names or IDs."""
        acct = account_id or self.account_id
        params = {}
        if interest_list:
            params["interest_list"] = json.dumps(interest_list)
        if interest_fbid_list:
            params["interest_fbid_list"] = json.dumps(interest_fbid_list)
        
        return await self._get(f"/act_{acct}/targetingvalidation", params)
    
    async def search_behaviors(
        self,
        account_id: Optional[str] = None,
        limit: int = 50
    ) -> list[dict[str, Any]]:
        """Get behavior targeting options."""
        acct = account_id or self.account_id
        result = await self._get(f"/act_{acct}/targetingbrowse", {
            "type": "behaviors",
            "limit": limit
        })
        return result.get("data", [])
    
    async def search_demographics(
        self,
        demographic_class: str = "demographics",
        account_id: Optional[str] = None,
        limit: int = 50
    ) -> list[dict[str, Any]]:
        """
        Get demographic targeting options.
        
        Classes: demographics, life_events, industries, income, 
                 family_statuses, user_device, user_os
        """
        acct = account_id or self.account_id
        result = await self._get(f"/act_{acct}/targetingbrowse", {
            "type": demographic_class,
            "limit": limit
        })
        return result.get("data", [])
    
    async def search_geo_locations(
        self,
        query: str,
        location_types: Optional[list[str]] = None,
        limit: int = 25
    ) -> list[dict[str, Any]]:
        """Search for geographic targeting locations."""
        location_types = location_types or ["country", "region", "city"]
        result = await self._get("/search", {
            "type": "adgeolocation",
            "location_types": json.dumps(location_types),
            "q": query,
            "limit": limit
        })
        return result.get("data", [])
    
    # ========== PAGES & ASSETS ==========
    
    async def get_pages(self, limit: int = 50) -> list[dict[str, Any]]:
        """Get Facebook/Instagram pages the user manages."""
        result = await self._get("/me/accounts", {
            "fields": "id,name,access_token,category,fan_count,instagram_business_account",
            "limit": limit
        })
        return result.get("data", [])
    
    # ========== IMAGE HANDLING ==========
    
    async def upload_image(
        self,
        image_url: Optional[str] = None,
        image_path: Optional[str] = None,
        name: Optional[str] = None,
        account_id: Optional[str] = None
    ) -> dict[str, Any]:
        """Upload an image for ad creative."""
        acct = account_id or self.account_id
        
        if image_url:
            json_data = {"url": image_url, "name": name or "uploaded_image"}
            return await self._post(f"/act_{acct}/adimages", json_data=json_data)
        
        elif image_path:
            # Multipart upload goes through the same header-authenticated, sanitized path.
            with open(image_path, "rb") as f:
                return await self._request(
                    "POST",
                    f"/act_{acct}/adimages",
                    data={"name": name or "uploaded_image"},
                    files={"source": f},
                )
        
        raise ValueError("Either image_url or image_path must be provided")
    
    async def get_ad_image(self, ad_id: str) -> dict[str, Any]:
        """Get ad creative image details."""
        result = await self._get(f"/{ad_id}", {
            "fields": "creative{image_url,image_hash,thumbnail_url}"
        })
        return result
    
    # ========== BUDGET SCHEDULING ==========
    
    async def create_budget_schedule(
        self,
        campaign_id: str,
        budget_value: int,
        budget_value_type: Literal["ABSOLUTE", "MULTIPLIER"],
        time_start: int,
        time_end: int
    ) -> dict[str, Any]:
        """Create a budget schedule for high-demand periods."""
        json_data = {
            "budget_value": budget_value,
            "budget_value_type": budget_value_type,
            "time_start": time_start,
            "time_end": time_end
        }
        
        return await self._post(f"/{campaign_id}/adscheduling", json_data=json_data)
    
    # ========== UNIVERSAL INSIGHTS ==========
    
    async def get_insights(
        self,
        object_id: str,
        time_range: Optional[dict] = None,
        breakdown: Optional[str] = None,
        level: str = "ad",
        date_preset: str = "last_30d"
    ) -> list[dict[str, Any]]:
        """Get universal insights for any object (campaign/adset/ad/account)."""
        params = {
            "level": level,
            "fields": "impressions,clicks,spend,ctr,cpc,conversions,reach,frequency",
        }
        
        if time_range:
            params["time_range"] = json.dumps(time_range)
        else:
            params["date_preset"] = date_preset
        
        if breakdown:
            params["breakdowns"] = breakdown
        
        result = await self._get(f"/{object_id}/insights", params)
        return result.get("data", [])
