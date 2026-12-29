import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createClient } from '@/utils/supabase/server'
import { createServiceClient } from '@/utils/supabase/admin'
import { validatePropertyAccess, validatePropertyManagerAccess } from '@/utils/services/auth-guard'
import { badRequest, forbidden, notFound, safeError, serverError, unauthorized } from '@/utils/services/api-helpers'

// Community ILS packages: staff-entered listing spend for a community over an
// effective period. Readable by any member with community access; changes
// require an admin or manager role *and* a current community management grant
// (validatePropertyManagerAccess). The table is service-role only (RLS), so
// every query here is explicitly scoped by property and organization.

const PAGE_SIZE = 500
const COLUMNS = 'id,org_id,property_id,source,label,monthly_spend,effective_start,effective_end,notes,created_by,created_at,updated_at'
const NO_STORE = { 'Cache-Control': 'no-store' }

type PackageRow = {
  id: string
  org_id: string
  property_id: string
  source: string
  label: string
  monthly_spend: number | string | null
  effective_start: string
  effective_end: string | null
  notes: string | null
  created_by: string | null
  created_at: string
  updated_at: string
}
type QueryResult<T> = { data: T | null; error: unknown; count?: number | null }
// Narrow wrapper until generated Supabase types include community_ils_packages.
interface PackageQuery<T> extends PromiseLike<QueryResult<T>> {
  select(columns: string): PackageQuery<T>
  eq(column: string, value: string): PackageQuery<T>
  order(column: string, options?: { ascending?: boolean }): PackageQuery<T>
  range(from: number, to: number): PackageQuery<T>
  single(): PackageQuery<T>
}
type PackagesTable = {
  select(columns: string, options?: { count: 'exact' }): PackageQuery<PackageRow[]>
  insert(values: Record<string, unknown>): { select(columns: string): { single(): PromiseLike<QueryResult<PackageRow>> } }
  delete(): PackageQuery<{ id: string }[]>
}
const packagesTable = (db: unknown) =>
  (db as { from(table: 'community_ils_packages'): PackagesTable }).from('community_ils_packages')

const uuid = z.string().uuid()
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => {
  const [y, m, d] = value.split('-').map(Number)
  const date = new Date(Date.UTC(y, m - 1, d))
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d
}, 'Use a real calendar date (YYYY-MM-DD).')
const text = (max: number) => z.string().trim().min(1).max(max).refine((v) => !/[\u0000-\u001f\u007f]/.test(v), 'Remove control characters.')
const createSchema = z.object({
  propertyId: uuid,
  source: text(80),
  label: text(120),
  monthlySpend: z.number().finite().min(0).max(10_000_000)
    .refine((v) => Math.abs(Math.round(v * 100) - v * 100) < 1e-6, 'Use at most two decimal places.')
    .nullable(),
  effectiveStart: isoDate,
  effectiveEnd: isoDate.nullable().optional(),
  notes: z.string().trim().max(1000).nullable().optional(),
}).strict().refine((v) => !v.effectiveEnd || v.effectiveEnd >= v.effectiveStart, {
  message: 'The end date must be on or after the start date.',
  path: ['effectiveEnd'],
})

function toPackage(row: PackageRow) {
  const spend = row.monthly_spend === null ? null : Number(row.monthly_spend)
  return {
    id: row.id,
    propertyId: row.property_id,
    source: row.source,
    label: row.label,
    monthlySpend: spend !== null && Number.isFinite(spend) ? spend : null,
    effectiveStart: row.effective_start,
    effectiveEnd: row.effective_end,
    notes: row.notes,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

async function actor() {
  const { data: { user }, error } = await (await createClient()).auth.getUser()
  return error || !user ? null : user
}

async function propertyOrg(db: ReturnType<typeof createServiceClient>, propertyId: string) {
  const { data, error } = await db.from('properties').select('org_id').eq('id', propertyId).single()
  if (error || !data?.org_id) return null
  return data.org_id as string
}

const unavailable = (internal?: unknown) =>
  safeError('ILS packages are temporarily unavailable. Try again shortly.', 503, internal ?? 'incomplete package scan', NO_STORE)

/**
 * Every package for the community, read in id-ordered pages and verified
 * against the exact count reported on every page. Returns null on any failure, duplicate or count
 * mismatch so a partial list is never presented as complete.
 */
async function readAllPackages(db: ReturnType<typeof createServiceClient>, propertyId: string, orgId: string) {
  const rows: PackageRow[] = []
  const ids = new Set<string>()
  let expected = -1
  for (let from = 0; ; from += PAGE_SIZE) {
    const result = await packagesTable(db).select(COLUMNS, { count: 'exact' })
      .eq('property_id', propertyId).eq('org_id', orgId)
      .order('id', { ascending: true }).range(from, from + PAGE_SIZE - 1)
    if (result.error || !Array.isArray(result.data)) return { error: result.error ?? 'missing page' }
    // Each page carries its own exact count. A missing count, or one that
    // changed between pages (concurrent insert/delete), fails the whole scan.
    if (typeof result.count !== 'number' || !Number.isSafeInteger(result.count) || result.count < 0) return { error: 'missing exact count' }
    if (expected === -1) expected = result.count
    else if (result.count !== expected) return { error: `package count changed between pages: ${expected} then ${result.count}` }
    for (const row of result.data) {
      if (!row?.id || ids.has(row.id)) return { error: 'duplicate or missing package id' }
      ids.add(row.id)
      rows.push(row)
    }
    if (rows.length >= expected || result.data.length < PAGE_SIZE) break
  }
  if (rows.length !== expected) return { error: `package count mismatch: expected ${expected}, fetched ${rows.length}` }
  // Present newest effective period first, then by source, with id as a stable tiebreak.
  rows.sort((a, b) =>
    a.effective_start < b.effective_start ? 1 : a.effective_start > b.effective_start ? -1
      : a.source < b.source ? -1 : a.source > b.source ? 1
        : a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  return { rows }
}

export async function GET(request: NextRequest) {
  try {
    const user = await actor()
    if (!user) return unauthorized()
    const propertyId = uuid.safeParse(request.nextUrl.searchParams.get('propertyId'))
    if (!propertyId.success) return badRequest('A valid propertyId is required.')
    if (!(await validatePropertyAccess(user.id, propertyId.data)).authorized) return forbidden()
    const db = createServiceClient()
    const orgId = await propertyOrg(db, propertyId.data)
    if (!orgId) return notFound('Property')
    const scan = await readAllPackages(db, propertyId.data, orgId)
    if (!scan.rows) return unavailable(scan.error)
    return NextResponse.json({ packages: scan.rows.map(toPackage) }, { headers: NO_STORE })
  } catch (error) {
    return serverError(error)
  }
}

export async function POST(request: NextRequest) {
  try {
    const user = await actor()
    if (!user) return unauthorized()
    const input = createSchema.safeParse(await request.json().catch(() => null))
    if (!input.success) return badRequest(input.error.issues[0]?.message ?? 'Review the package details and try again.')
    const access = await validatePropertyManagerAccess(user.id, input.data.propertyId)
    if (!access.authorized || !access.orgId) return forbidden()
    const orgId = access.orgId
    const db = createServiceClient()
    const { data, error } = await packagesTable(db).insert({
      org_id: orgId,
      property_id: input.data.propertyId,
      source: input.data.source,
      label: input.data.label,
      monthly_spend: input.data.monthlySpend,
      effective_start: input.data.effectiveStart,
      effective_end: input.data.effectiveEnd ?? null,
      notes: input.data.notes ? input.data.notes : null,
      created_by: user.id,
    }).select(COLUMNS).single()
    if (error || !data) return serverError(error)
    return NextResponse.json({ package: toPackage(data) }, { status: 201, headers: NO_STORE })
  } catch (error) {
    return serverError(error)
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const user = await actor()
    if (!user) return unauthorized()
    const id = uuid.safeParse(request.nextUrl.searchParams.get('id'))
    const propertyId = uuid.safeParse(request.nextUrl.searchParams.get('propertyId'))
    if (!id.success || !propertyId.success) return badRequest('A valid id and propertyId are required.')
    const access = await validatePropertyManagerAccess(user.id, propertyId.data)
    if (!access.authorized || !access.orgId) return forbidden()
    const orgId = access.orgId
    const db = createServiceClient()
    const { data, error } = await packagesTable(db).delete()
      .eq('id', id.data).eq('property_id', propertyId.data).eq('org_id', orgId).select('id')
    if (error || !data) return serverError(error)
    if (!data.length) return notFound('ILS package')
    return NextResponse.json({ deleted: data[0].id }, { headers: NO_STORE })
  } catch (error) {
    return serverError(error)
  }
}
