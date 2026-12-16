import { beforeEach, describe, it, expect, vi } from 'vitest';
const mocked = vi.hoisted(() => ({ actor: vi.fn(), rpc: vi.fn(), raw: vi.fn(), current: vi.fn(), grant: vi.fn() }));
vi.mock('@/utils/services/auth-guard', () => ({ hasCommunityManagementGrant: mocked.grant }));
vi.mock('@/utils/analytics/schedule-store', async () => { const { InventoryError } = await import('@/utils/knowledge/inventory'); return { BiError: InventoryError, scheduleActor: mocked.actor, scheduleDecisionRpc: mocked.rpc, scheduleRpc: mocked.raw }; });
vi.mock('@/utils/analytics/report-store', () => ({ currentBiReport: mocked.current }));
import { GET, POST, PATCH, DELETE } from './route';
import { InventoryError } from '@/utils/knowledge/inventory';
const propertyId = '33333333-3333-3333-3333-333333333333', actor = '11111111-1111-1111-1111-111111111111', id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const command = { operation: 'cancel_request', propertyId, id, expectedActorId: actor };
const post = (body: unknown, origin = 'http://localhost') => new Request('http://localhost/api/reports/scheduled', { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(body) });
beforeEach(() => { vi.clearAllMocks(); mocked.actor.mockResolvedValue(actor); mocked.rpc.mockResolvedValue({ state: 'saved', propertyId, id, status: 'cancelled_request' }); });
describe('recorded schedule API', () => {
    const config = { name: 'October fixture', frequency: 'monthly', weekday: null, monthday: 1, hour: 9, window: 'previous_period', comparison: true, campaigns: true, recipients: ['test@fixture.invalid'] };
    it.each([[true, true, true], [true, false, false], [false, true, false]])(
        'requires role permission %s and management grant %s for schedule controls', async (role, grant, expected) => {
            mocked.rpc.mockResolvedValue({ state: 'ready', propertyId, canManage: role });
            mocked.grant.mockResolvedValue(grant);
            const r = await GET(new Request(`http://localhost/api/reports/scheduled?propertyId=${propertyId}`));
            expect((await r.json()).canManage).toBe(expected);
            expect(mocked.grant).toHaveBeenCalledTimes(role ? 1 : 0);
        });
    it('reports a revoked preview grant as forbidden without fetching data', async () => {
        mocked.raw.mockResolvedValue({ state: 'forbidden' });
        const r = await POST(post({ operation: 'preview', propertyId, expectedActorId: actor, config }));
        expect(r.status).toBe(403);
        expect(mocked.current).not.toHaveBeenCalled();
    });
    it.each([0, 1])('supports preview and paused creation with %i imported records', async records => {
        const filters = { startDate: '2026-10-01', endDate: '2026-10-31', compare: true, channel: null, account: null };
        mocked.raw.mockResolvedValue({ state: 'ready', filters });
        mocked.current.mockResolvedValue({ coverage: { records } });
        const preview = await POST(post({ operation: 'preview', propertyId, expectedActorId: actor, config }));
        expect((await preview.json()).report.coverage.records).toBe(records);
        expect(mocked.current).toHaveBeenCalledWith(actor, propertyId, filters);
        mocked.rpc.mockResolvedValue({ state: 'saved', id, propertyId, status: 'paused' });
        const saved = await POST(post({ ...command, operation: 'create', config }));
        expect((await saved.json()).status).toBe('paused');
        expect(mocked.rpc).toHaveBeenCalledWith('decide_bi_schedule', { p_id: id, p_actor_id: actor, p_property_id: propertyId, p_input: { operation: 'create', config } });
    });
    it('rejects cross-origin requests before looking up credentials', async () => { expect((await POST(post(command, 'https://other.test'))).status).toBe(403); expect(mocked.actor).not.toHaveBeenCalled(); });
    it('requires current authentication on reads', async () => { mocked.actor.mockRejectedValue(new InventoryError('Sign in.', 401)); expect((await GET(new Request(`http://localhost/api/reports/scheduled?propertyId=${propertyId}`))).status).toBe(401); });
    it('holds changed-account recovery', async () => { expect((await POST(post({ ...command, expectedActorId: id }))).status).toBe(409); expect(mocked.rpc).not.toHaveBeenCalled(); });
    it('binds server actor to bounded decision and disables cache', async () => { const r = await POST(post(command)); expect(r.status).toBe(200); expect(r.headers.get('cache-control')).toContain('no-store'); expect(mocked.rpc).toHaveBeenCalledWith('decide_bi_schedule', { p_id: id, p_actor_id: actor, p_property_id: propertyId, p_input: { operation: 'cancel_request' } }); });
    it('preserves native role denial without leaking internals', async () => { mocked.rpc.mockRejectedValue(new InventoryError('Permission denied.', 403)); expect((await POST(post(command))).status).toBe(403); });
    it('rejects malformed pagination and missing detail identity', async () => {
        for (const q of ['offset=-1', 'kind=detail'])
            expect((await GET(new Request(`http://localhost/api/reports/scheduled?propertyId=${propertyId}&${q}`))).status).toBe(400);
    });
    it('bounds request body', async () => expect((await POST(post({ large: 'x'.repeat(9000) }))).status).toBe(413));
    it('retains old history by refusing old destructive API', async () => { expect((await PATCH()).status).toBe(410); expect((await DELETE()).status).toBe(410); expect(mocked.rpc).not.toHaveBeenCalled(); });
    it('sanitizes unexpected errors', async () => { mocked.rpc.mockRejectedValue(new Error('SECRET_INTERNAL_ROW')); const r = await POST(post(command)); expect(r.status).toBe(503); expect(await r.text()).not.toContain('SECRET_INTERNAL_ROW'); });
});
