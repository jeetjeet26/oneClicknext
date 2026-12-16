import asyncio
from datetime import datetime, timezone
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
        return httpx.Response(200, json=report())

    async def fetch():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handle)) as client:
            return await fetch_traffic(client, GRANT, '125', 'LAST_7_DAYS', REF)
    assert asyncio.run(fetch()) == {
        'account_id': '125', 'revision': 3, 'timezone': ZONE, 'start_date': START, 'end_date': END,
        'records': [{'day': '2026-12-03', 'channel': 'Organic Search', 'sessions': 25,
                     'engaged_sessions': 12, 'key_events': 1.5}],
    }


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
