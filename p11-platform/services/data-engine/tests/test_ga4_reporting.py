import asyncio
from datetime import datetime, timezone
import hashlib
import json
import re
from unittest.mock import AsyncMock, MagicMock

import httpx
import pytest

from pipelines.analytics_traffic import DIMENSIONS, METRICS, TrafficError, fetch_traffic, parse_traffic, import_traffic
from pipelines import mcp_marketing_sync  # registers the common reporting calendar
from jobs import marketing_import

START = '2026-12-01'
END = '2026-12-07'
ZONE = 'America/Los_Angeles'
REF = datetime(2026, 12, 9, 4, tzinfo=timezone.utc)
GRANT = dict(clientId='client', clientSecret='secret', refreshToken='refresh', revision=3)
HOST = 'www.ifloorplanner.com'
OAK = '/ifloor/communities/oak/'
PINE = '/ifloor/communities/pine/'
OAK_LINK = '125:087b91684848ac003835cbe8507ce6dc'


def report():
    return {
        'dimensionHeaders': [{'name': name} for name in DIMENSIONS],
        'metricHeaders': [{'name': name} for name in METRICS],
        'metadata': {'timeZone': ZONE}, 'rowCount': 1,
        'rows': [{'dimensionValues': [{'value': '20261203'}, {'value': 'Organic Search'}],
                  'metricValues': [{'value': '25'}, {'value': '12'}, {'value': '1.5'}]}],
    }


def test_uses_property_timezone_and_no_paid_campaign_metrics():
    def handle(req):
        if req.url.host == 'oauth2.googleapis.com':
            assert b'refresh_token=refresh' in req.content
            return httpx.Response(200, json={'access_token': 'access'})
        assert req.headers['authorization'] == 'Bearer access'
        if req.url.host == 'analyticsadmin.googleapis.com':
            return httpx.Response(200, json={'name': 'properties/125', 'timeZone': ZONE})
        assert req.url.path == '/v1beta/properties/125:runReport'
        assert START.encode() in req.content and END.encode() in req.content
        assert 'dimensionFilter' not in json.loads(req.content)
        return httpx.Response(200, json=report())

    async def fetch():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handle)) as client:
            return await fetch_traffic(client, GRANT, '125', 'LAST_7_DAYS', REF)
    assert asyncio.run(fetch()) == {
        'account_id': '125', 'revision': 3, 'timezone': ZONE, 'start_date': START, 'end_date': END,
        'records': [{'day': '2026-12-03', 'channel': 'Organic Search', 'sessions': 25,
                     'engaged_sessions': 12, 'key_events': 1.5}],
    }


@pytest.mark.parametrize(('account', 'paths'), [
    (OAK_LINK, [OAK]),
    ('125:520c16593ae9d9ba5a79a7f6853c566a', [OAK, PINE]),
])
def test_scoped_import_limits_sessions_and_keeps_the_link_identity(monkeypatch, account, paths):
    scope = {'host': HOST, 'paths': paths}
    rpc = AsyncMock(side_effect=[{**GRANT, 'scope': scope}, None])

    def handle(req):
        if req.url.host == 'oauth2.googleapis.com':
            return httpx.Response(200, json={'access_token': 'access'})
        if req.url.host == 'analyticsadmin.googleapis.com':
            assert req.url.path == '/v1beta/properties/125'
            return httpx.Response(200, json={'name': 'properties/125', 'timeZone': ZONE})
        assert req.url.path == '/v1beta/properties/125:runReport'
        query = json.loads(req.content)
        assert query['dimensions'] == [{'name': name} for name in DIMENSIONS]
        assert query['keepEmptyRows'] is True
        host, pages = query['dimensionFilter']['andGroup']['expressions']
        assert host == {'filter': {'fieldName': 'hostName', 'stringFilter': {
            'matchType': 'EXACT', 'value': HOST, 'caseSensitive': True,
        }}}
        filters = [pages] if len(paths) == 1 else pages['orGroup']['expressions']
        assert len(filters) == len(paths)
        for expr, path in zip(filters, paths):
            assert expr['filter']['fieldName'] == 'landingPage'
            predicate = expr['filter']['stringFilter']
            assert predicate['matchType'] == 'FULL_REGEXP' and predicate['caseSensitive'] is True
            matches = re.compile(predicate['value']).fullmatch
            assert matches(path) and matches(path[:-1]) and matches(path + 'plans/one')
            assert not any(matches(other) for other in (
                path[:-1] + '-ridge/', path.upper(), '/redirect' + path, '/', PINE if path == OAK else OAK,
            ))
        # GA4 can omit both rows and rowCount for a quiet reporting window.
        data = report()
        del data['rows'], data['rowCount']
        return httpx.Response(200, json={**data, 'kind': 'analyticsData#runReport'})

    client = httpx.AsyncClient(transport=httpx.MockTransport(handle))
    monkeypatch.setattr('pipelines.analytics_traffic.httpx.AsyncClient', MagicMock(return_value=client))
    asyncio.run(import_traffic(rpc, None, {'p_connection_id': 'conn'}, 'community', account, 'LAST_7_DAYS', REF))
    assert rpc.await_args_list[0].args[2]['p_account_id'] == account
    assert rpc.await_args.args[1] == 'commit_ga4_report'
    assert rpc.await_args.args[2]['p_report'] == {
        'account_id': account, 'scope': scope, 'revision': 3, 'timezone': ZONE,
        'start_date': START, 'end_date': END, 'records': [],
    }


@pytest.mark.parametrize(('account', 'extra'), [
    (OAK_LINK, {}),
    (OAK_LINK, {'scope': None}),
    (OAK_LINK, {'scope': {'host': HOST, 'paths': [PINE]}}),
    (OAK_LINK, {'scope': {'host': 'other.example', 'paths': [OAK]}}),
    (OAK_LINK, {'scope': {'host': HOST, 'paths': [OAK], 'other': True}}),
    (OAK_LINK, {'scope': {'host': HOST, 'paths': OAK}}),
    (OAK_LINK, {'scope': {'host': HOST, 'paths': [None]}}),
    (OAK_LINK.upper(), {'scope': {'host': HOST, 'paths': [OAK]}}),
    ('0125', {}),
    ('125:', {}),
    ('375923196', {}),
    ('351353605', {}),
    ('387201270', {}),
    ('125', {'scope': None}),
    ('125', {'scope': {'host': HOST, 'paths': [OAK]}}),
])
def test_rejects_inconsistent_analytics_links_before_token_exchange(account, extra):
    client = AsyncMock()
    with pytest.raises(TrafficError):
        asyncio.run(fetch_traffic(client, {**GRANT, **extra}, account, 'LAST_7_DAYS', REF))
    client.post.assert_not_called()


@pytest.mark.parametrize(('host', 'paths'), [
    ('example', [OAK]), ('Example.org', [OAK]), ('example..org', [OAK]), ('-host.example', [OAK]),
    ('https://' + HOST, [OAK]), (HOST + ':443', [OAK]), ('*.' + HOST, [OAK]), ('a' * 64 + '.org', [OAK]),
    (HOST, []), (HOST, [OAK, OAK]), (HOST, [PINE, OAK]), (HOST, [OAK, OAK + 'plans/']),
    (HOST, [f'/p{i:02}/' for i in range(11)]), (HOST, ['/' + 'a' * 254 + '/']),
    (HOST, ['/']), (HOST, [OAK[:-1]]), (HOST, ['/oak//']), (HOST, ['/oak/../pine/']),
    (HOST, ['/oak/%2e%2e/']), (HOST, ['/oak|pine/']), (HOST, ['/oak.*/']), (HOST, ['/oak/?x/']),
])
def test_rejects_noncanonical_scope_even_with_matching_identifier(host, paths):
    digest = hashlib.md5('|'.join([host, *paths]).encode(), usedforsecurity=False).hexdigest()
    credentials = {**GRANT, 'scope': {'host': host, 'paths': paths}}
    client = AsyncMock()
    with pytest.raises(TrafficError):
        asyncio.run(fetch_traffic(client, credentials, '125:' + digest, 'LAST_7_DAYS', REF))
    client.post.assert_not_called()


@pytest.mark.parametrize('change', [
    {'rowCount': 12}, {'metricHeaders': []}, {'metadata': {'timeZone': 'UTC'}},
    {'metadata': {'timeZone': ZONE, 'samplingMetadatas': [{}]}},
    {'metadata': {'timeZone': ZONE, 'dataLossFromOtherRow': True}},
    {'metadata': {'timeZone': ZONE, 'subjectToThresholding': True}},
])
def test_refuses_partial_or_unverified_traffic(change):
    with pytest.raises(TrafficError):
        parse_traffic({**report(), **change}, START, END, ZONE)


def test_receipt_validates_row_identity_and_values():
    data = report()
    with pytest.raises(ValueError):
        parse_traffic(data, '2026-12-04', END, ZONE)
    with pytest.raises(ValueError):
        parse_traffic({**data, 'rowCount': 2, 'rows': data['rows'] * 2}, START, END, ZONE)
    data['rows'][0]['metricValues'][0]['value'] = 'NaN'
    with pytest.raises(ValueError):
        parse_traffic(data, START, END, ZONE)
    assert parse_traffic({**data, 'rowCount': 0, 'rows': []}, START, END, ZONE) == []


def test_analytics_errors_are_scoped_without_exposing_credentials(monkeypatch):
    rpc = AsyncMock(return_value=GRANT)
    monkeypatch.setattr('pipelines.analytics_traffic.httpx.AsyncClient', MagicMock())
    monkeypatch.setattr('pipelines.analytics_traffic.fetch_traffic', AsyncMock(side_effect=Exception('PRIVATE')))
    asyncio.run(import_traffic(rpc, None, {'p_connection_id': 'conn'}, 'community', '125', 'LAST_7_DAYS', REF))
    assert rpc.await_args_list[0].args[2] == {'p_connection_id': 'conn', 'p_property_id': 'community', 'p_account_id': '125'}
    assert rpc.await_args.args[1] == 'fail_marketing_import_account'
    assert 'PRIVATE' not in rpc.await_args.args[2]['p_error']


def test_lost_commit_acknowledgement_does_not_write_a_failure(monkeypatch):
    rpc = AsyncMock(side_effect=[GRANT, TimeoutError()])
    monkeypatch.setattr('pipelines.analytics_traffic.httpx.AsyncClient', MagicMock())
    monkeypatch.setattr('pipelines.analytics_traffic.fetch_traffic', AsyncMock(return_value={'records': []}))
    with pytest.raises(TimeoutError):
        asyncio.run(import_traffic(rpc, None, {'p_connection_id': 'conn'}, 'community', '125', 'LAST_7_DAYS', REF))
    assert rpc.await_count == 2 and rpc.await_args.args[1] == 'commit_ga4_report'


def test_worker_dispatches_analytics_without_using_ad_checkpoint(monkeypatch):
    claim = {'job': {'property_id': 'community', 'date_range': 'LAST_7_DAYS', 'created_at': REF.isoformat()},
             'accounts': [{'connection_id': 'conn', 'account_id': '125', 'platform': 'ga4', 'done': False}]}
    rpc = AsyncMock(side_effect=[claim, 'complete'])
    monkeypatch.setattr(marketing_import, 'rpc', rpc)
    monkeypatch.setattr(marketing_import, 'get_supabase_client', lambda: 'db')
    monkeypatch.setattr(mcp_marketing_sync, 'get_supabase_client', lambda: 'db')
    fetch = AsyncMock()
    monkeypatch.setattr('pipelines.analytics_traffic.import_traffic', fetch)
    asyncio.run(marketing_import.run_import_job('job'))
    assert fetch.await_args.args[3:] == ('community', '125', 'LAST_7_DAYS', REF)
    assert rpc.await_args.args[1] == 'finish_marketing_import'
