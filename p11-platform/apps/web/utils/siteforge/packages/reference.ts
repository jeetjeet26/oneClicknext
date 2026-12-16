import type { FileDetail } from '@/utils/knowledge/file-contracts'
import { readFiles, verifyOriginal } from '@/utils/knowledge/file-store'
import { PackageError } from './contracts'

export type DesignReference = { fileId: string; hash: string; confirmed: true }

// Private design attachments must be the operator's own confirmed upload for this community.
// Never substitute a URL or feed a document to the public media library.
export async function readDesignReference(propertyId: string, actorId: string, reference: DesignReference) {
  const { file } = (await readFiles(actorId, propertyId, {
    kind: 'file',
    fileId: reference.fileId,
  })) as unknown as FileDetail
  const format = (
    { 'application/pdf': 'pdf', 'image/png': 'png', 'image/jpeg': 'jpg' } as Record<string, string>
  )[file?.input?.mimeType]
  if (
    !format ||
    !reference.confirmed ||
    file.id !== reference.fileId ||
    file.property_id !== propertyId ||
    file.actor_id !== actorId ||
    file.state !== 'stored' ||
    file.input.byteHash !== reference.hash ||
    file.input.size > 4_000_000 ||
    file.input.reason !== 'Private website design reference'
  ) {
    throw new PackageError(
      'Choose your own saved PDF, PNG or JPEG design reference for this community (up to 4 MB).',
      422,
    )
  }
  const bytes = await verifyOriginal(file)
  const required =
    format === 'pdf'
      ? [37, 80, 68, 70, 45]
      : format === 'png'
        ? [137, 80, 78, 71, 13, 10, 26, 10]
        : [255, 216, 255]
  if (!required.every((b, i) => bytes[i] === b))
    throw new PackageError(
      'The design file does not match its format. Export it again before continuing.',
      422,
    )
  return { path: 'design-reference/layout.' + format, bytes }
}
