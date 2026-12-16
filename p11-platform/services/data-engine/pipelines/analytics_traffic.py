"""Read a bounded GA4 report in the property's calendar for the leased importer."""
from datetime import datetime
from decimal import Decimal, InvalidOperation
import re

import httpx

DIMENSIONS = ['date', 'sessionDefaultChannelGroup']
METRICS = ['sessions', 'engagedSessions', 'keyEvents']
MAX_ROWS = 10000  # At most 31 days by default channel group. Refuse truncation.


class TrafficError(Exception):
    """Only safe, actionable messages for the importer are raised using this type."""


def _number(value, *, integer=False):
    try:
        n = Decimal(value)
    except (InvalidOperation, TypeError, ValueError):
        raise ValueError('Bad metric') from None
    if not isinstance(value, str) or not n.is_finite() or n < 0 or n > 2**53 - 1 or (integer and n != int(n)):
        raise ValueError('Bad metric')
    return int(n) if integer else float(n)


def parse_traffic(report, start, end, timezone):
    metadata = report.get('metadata') or {}
    rows = report.get('rows', [])
    count = report.get('rowCount', 0)
    if (not isinstance(rows, list) or type(count) is not int or count != len(rows) or count > MAX_ROWS
            or metadata.get('timeZone') != timezone
            or metadata.get('samplingMetadatas') or metadata.get('dataLossFromOtherRow')
            or metadata.get('subjectToThresholding') or metadata.get('schemaRestrictionResponse', {}).get('activeMetricRestrictions')
            or [item['name'] for item in report['dimensionHeaders']] != DIMENSIONS
            or [item['name'] for item in report['metricHeaders']] != METRICS):
        raise TrafficError('Analytics returned a partial or restricted report. Review the date range and access before retrying.')
    seen, results = set(), []
    for row in rows:
        raw_day, channel = [item['value'] for item in row['dimensionValues']]
        sessions, engaged, events = [item['value'] for item in row['metricValues']]
        day = datetime.strptime(raw_day, '%Y%m%d').date().isoformat()
        if (day.replace('-', '') != raw_day or not start <= day <= end or not isinstance(channel, str)
                or not 1 <= len(channel.strip()) <= 150 or (day, channel) in seen):
            raise ValueError('Invalid date or channel')
        seen.add((day, channel))
        results.append({'day': day, 'channel': channel, 'sessions': _number(sessions, integer=True),
                        'engaged_sessions': _number(engaged, integer=True), 'key_events': _number(events)})
    return results


async def fetch_traffic(client, credentials, account, period, reference):
    from shared.daily_reports import reporting_window
    if not credentials or not re.fullmatch('[1-9][0-9]{0,19}', account):
        raise TrafficError('Check the Analytics property link and agency authorization.')
    token = await client.post('https://oauth2.googleapis.com/token', data={
        'grant_type': 'refresh_token', 'client_id': credentials['clientId'],
        'client_secret': credentials['clientSecret'], 'refresh_token': credentials['refreshToken'],
    })
    if token.status_code in (400, 401, 403):
        raise TrafficError('Reauthorize Google Analytics in Agency advertising settings.')
    token.raise_for_status()
    headers = {'Authorization': 'Bearer ' + token.json()['access_token']}
    details = await client.get('https://analyticsadmin.googleapis.com/v1beta/properties/' + account, headers=headers)
    if details.status_code in (401, 403, 404):
        raise TrafficError('Check that the agency still has access to this Analytics property.')
    details.raise_for_status()
    info = details.json()
    if info.get('name') != 'properties/' + account or info.get('deleteTime'):
        raise TrafficError('The linked Analytics property is no longer available.')
    zone = info['timeZone']
    start, end = reporting_window(period, zone, reference)
    response = await client.post('https://analyticsdata.googleapis.com/v1beta/properties/' + account + ':runReport',
                                 headers=headers, json={
        'dimensions': [{'name': name} for name in DIMENSIONS],
        'metrics': [{'name': name} for name in METRICS],
        'dateRanges': [{'startDate': start, 'endDate': end}], 'limit': str(MAX_ROWS),
        'keepEmptyRows': True,
    })
    if response.status_code in (401, 403):
        raise TrafficError('Check reporting permission and the Analytics Data API for this property.')
    response.raise_for_status()
    return {'account_id': account, 'revision': credentials['revision'], 'timezone': zone,
            'start_date': start, 'end_date': end, 'records': parse_traffic(response.json(), start, end, zone)}


async def import_traffic(rpc, db, lease, property_id, account, period, reference):
    try:
        credentials = await rpc(db, 'read_ga4_import_credentials', {
            'p_property_id': property_id, 'p_account_id': account, 'p_connection_id': lease['p_connection_id'],
        })
        async with httpx.AsyncClient(timeout=20.0, follow_redirects=False) as client:
            report = await fetch_traffic(client, credentials, account, period, reference)
    except TrafficError as error:
        detail = str(error)
    except Exception:
        # Provider response errors can contain credentials and request URLs.
        detail = 'Analytics traffic could not be verified. Check the property and reporting permissions, then retry.'
    else:
        try:
            await rpc(db, 'commit_ga4_report', {**lease, 'p_report': report})
            return
        except Exception as error:
            # A lost acknowledgement must be recovered from the existing checkpoint.
            if getattr(error, 'code', None) not in {'23514', '22003', '22007', '23505', 'P0001'}:
                raise
            detail = 'Analytics data or the connection changed. Refresh and request a new report.'
    await rpc(db, 'fail_marketing_import_account', {**lease, 'p_error': detail})
