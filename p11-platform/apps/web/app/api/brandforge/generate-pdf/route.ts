import { NextRequest } from 'next/server'
import { brandExportLocation, exportBucket } from '@/utils/brandforge/private-export'
import { buildBrandBookPdf } from '@/utils/brandforge/pdf'
import { normalizeBrandAssetRow } from '@/utils/brandforge/normalize'

import { runBrandCommand } from '@/utils/brandforge/operations'

export async function POST(request: NextRequest) {
 return runBrandCommand(request, 'export', {}, async ({ body, brand, client: supabaseAdmin }) => {
    const contract = normalizeBrandAssetRow(
      brand as unknown as Record<string, unknown>,
    )
    const primaryLogo = contract.logos.variants.find(logo => logo.role === 'primary')

    const brandBook = {
      metadata: {
        brandName: contract.identity.name,
        generatedAt: new Date().toISOString(),
        revision: brand.revision
      },
      sections: {
        cover: {
          brandName: contract.identity.name,
          tagline: contract.identity.tagline,
          logo: primaryLogo?.url,
        },
        introduction: contract.introduction,
        positioning: contract.positioning,
        targetAudience: contract.audience,
        personas: contract.personas,
        nameStory: contract.identity,
        logo: contract.logos,
        typography: contract.typography,
        colors: contract.colors,
        designElements: contract.designElements,
        photoGuidelines: {
          yep: contract.photographyYes,
          nope: contract.photographyNo,
        },
        implementation: contract.implementation,
      }
    }

    const pdfBytes = buildBrandBookPdf(brandBook)
    const file = brandExportLocation(brand.property_id, brand.id, brand.revision, body.requestId)
    const { error } = await supabaseAdmin.storage.from(exportBucket).upload(file.path, pdfBytes, {
      contentType: 'application/pdf', cacheControl: '0', upsert: false,
    })
    if (error) throw new Error('Private brand export upload failed')
    return { updates: { brand_book_pdf_url: file.url, pdf_generated_at: new Date().toISOString() },
      result: { pdfUrl: file.url, exportFormat: 'pdf', embeddedToKnowledgeBase: false, exportedRevision: brand.revision } }
 })
}
