import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/utils/supabase/server'
import { createAdminClient } from '@/utils/supabase/admin'
import { validatePropertyAccess } from '@/utils/services/auth-guard'
import { brandId } from '@/utils/brandforge/operations'
import { brandExportLocation, exportBucket } from '@/utils/brandforge/private-export'

const headers = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' }
function failure(status: number, error: string) {
  return NextResponse.json({ error }, { status, headers })
}
export async function GET(req: NextRequest) {
  try {
    const auth = await createClient()
    const { data: { user }, error } = await auth.auth.getUser()
    if (error || !user) return failure(401, 'Sign in to download the brand book.')
    const params = req.nextUrl.searchParams
    const brandIdValue = brandId.safeParse(params.get('brandAssetId'))
    const request = brandId.safeParse(params.get('request'))
    const version = Number(params.get('version'))
    if (!brandIdValue.success || !request.success || !Number.isSafeInteger(version) || version < 1)
      return failure(400, 'Open the brand book to get the current download.')
    const db = createAdminClient()
    const { data: brand, error: readError } = await db.from('property_brand_assets')
      .select('id,property_id,approval_status,brand_book_pdf_url').eq('id',brandIdValue.data).maybeSingle()
    if (readError) return failure(503, 'The brand book is temporarily unavailable.')
    if (!brand?.property_id || brand.approval_status !== 'approved' ||
        !(await validatePropertyAccess(user.id,brand.property_id)).authorized)
      return failure(404,'This brand book is unavailable for your account.')
    const file = brandExportLocation(brand.property_id,brand.id,version,request.data)
    if (brand.brand_book_pdf_url !== file.url) return failure(404,'Open the brand book to download the current version.')
    const { data, error: storageError } = await db.storage.from(exportBucket).download(file.path)
    if (storageError || !data) return failure(503,'The file could not be opened. Try downloading it again.')
    return new Response(data, { headers: { ...headers, 'Content-Type':'application/pdf',
      'Content-Disposition':'attachment; filename="Brand-Book.pdf"', 'Content-Security-Policy':"default-src 'none'; sandbox" } })
  } catch {
    return failure(503,'The brand book is temporarily unavailable.')
  }
}
