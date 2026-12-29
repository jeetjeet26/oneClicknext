import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createClient } from '@/utils/supabase/server'
import { createServiceClient } from '@/utils/supabase/admin'
import { validatePropertyAccess } from '@/utils/services/auth-guard'
import { createRequestContext } from '@/utils/services/request-context'
import { isSiteForgeSemanticEditorEnabled } from '@/utils/siteforge/editor/feature'
import { SITEFORGE_EDITOR_ATTACHMENT_BUCKET } from '@/utils/siteforge/editor/attachments'

type AttachmentStorageLocation = {
  id: string
  org_id: string
  property_id: string
  website_id: string
  artifact_id: string
  session_id: string
  storage_bucket: string
  storage_path: string
}

// Mirrors the upload path built by the attachments POST route:
// editor-context/{org}/{property}/{website}/{artifact}/{session}/{attachment}.{ext}
function isExpectedStorageLocation(
  attachment: AttachmentStorageLocation,
  sessionId: string
): boolean {
  if (attachment.storage_bucket !== SITEFORGE_EDITOR_ATTACHMENT_BUCKET) return false
  if (attachment.session_id !== sessionId) return false
  const prefix = [
    'editor-context',
    attachment.org_id,
    attachment.property_id,
    attachment.website_id,
    attachment.artifact_id,
    attachment.session_id,
    attachment.id,
  ].join('/')
  return (
    !attachment.storage_path.includes('..') &&
    !attachment.storage_path.includes('//') &&
    /^\.(jpg|png|webp)$/.test(attachment.storage_path.slice(prefix.length)) &&
    attachment.storage_path.startsWith(`${prefix}.`)
  )
}

export async function DELETE(
  request: NextRequest,
  {
    params,
  }: {
    params: Promise<{ sessionId: string; attachmentId: string }>
  }
) {
  const ctx = createRequestContext(
    request,
    '/api/siteforge/editor/sessions/[sessionId]/attachments/[attachmentId]'
  )
  ctx.logStart()
  if (!isSiteForgeSemanticEditorEnabled()) {
    return NextResponse.json(
      { error: 'Semantic editor is not enabled' },
      { status: 404, headers: ctx.responseHeaders }
    )
  }

  try {
    const { sessionId, attachmentId } = await params
    if (
      !z.string().uuid().safeParse(sessionId).success ||
      !z.string().uuid().safeParse(attachmentId).success
    ) {
      return NextResponse.json(
        { error: 'Invalid editor attachment identifier' },
        { status: 400, headers: ctx.responseHeaders }
      )
    }
    const supabase = await createClient()
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser()
    if (authError || !user) {
      return NextResponse.json(
        { error: 'Unauthorized' },
        { status: 401, headers: ctx.responseHeaders }
      )
    }

    const service = createServiceClient()
    const { data: attachment, error } = await service
      .from('siteforge_edit_attachments')
      .select(
        'id, org_id, property_id, website_id, artifact_id, session_id, storage_bucket, storage_path, user_message_id, created_by'
      )
      .eq('id', attachmentId)
      .eq('session_id', sessionId)
      .single()
    if (error || !attachment) {
      return NextResponse.json(
        { error: 'Editor attachment not found' },
        { status: 404, headers: ctx.responseHeaders }
      )
    }
    const access = await validatePropertyAccess(user.id, attachment.property_id)
    if (!access.authorized) {
      return NextResponse.json(
        { error: 'Forbidden' },
        { status: 403, headers: ctx.responseHeaders }
      )
    }
    if (attachment.user_message_id) {
      return NextResponse.json(
        { error: 'Submitted editor context is immutable' },
        { status: 409, headers: ctx.responseHeaders }
      )
    }

    if (attachment.created_by !== user.id) {
      return NextResponse.json(
        { error: 'Only the person who attached this screenshot can remove it' },
        { status: 403, headers: ctx.responseHeaders }
      )
    }
    if (!isExpectedStorageLocation(attachment, sessionId)) {
      ctx.logError(500, new Error('Editor attachment storage location is invalid'), {
        operation: 'validate_attachment_storage_location',
        attachmentId,
      })
      return NextResponse.json(
        { error: 'Failed to remove editor screenshot' },
        { status: 500, headers: ctx.responseHeaders }
      )
    }

    // Delete the metadata row first, conditioned on it still being unbound.
    // A concurrent message submit that binds the attachment makes this match
    // zero rows, so the private object is never removed from under it.
    const { data: deleted, error: deleteError } = await service
      .from('siteforge_edit_attachments')
      .delete()
      .eq('id', attachment.id)
      .eq('session_id', sessionId)
      .eq('created_by', user.id)
      .is('user_message_id', null)
      .select('storage_bucket, storage_path')
    if (deleteError) {
      throw new Error(
        `Failed to remove screenshot metadata: ${deleteError.message}`
      )
    }
    if (!deleted || deleted.length === 0) {
      return NextResponse.json(
        { error: 'Submitted editor context is immutable' },
        { status: 409, headers: ctx.responseHeaders }
      )
    }

    // The row is gone; an orphaned object is a cleanup concern, not a failed
    // delete. Log it without reporting a 500 that implies the row still exists.
    const removed = deleted[0]
    if (
      !isExpectedStorageLocation(
        { ...attachment, storage_bucket: removed.storage_bucket, storage_path: removed.storage_path },
        sessionId
      )
    ) {
      ctx.logError(500, new Error('Deleted editor attachment storage location is invalid'), {
        operation: 'remove_attachment_object',
        attachmentId,
      })
    } else {
      // Both a returned `{ error }` and a rejected promise leave an orphaned
      // object; neither may turn the completed metadata delete into a 500.
      const orphanReceipt = {
        operation: 'remove_attachment_object',
        attachmentId,
        storageCleanupPending: true,
        storageBucket: removed.storage_bucket,
        storagePath: removed.storage_path,
      }
      try {
        const { error: storageError } = await service.storage
          .from(removed.storage_bucket)
          .remove([removed.storage_path])
        if (storageError) {
          ctx.logError(500, new Error(`Failed to remove private screenshot: ${storageError.message}`), orphanReceipt)
        }
      } catch (storageFailure) {
        ctx.logError(500, storageFailure instanceof Error
          ? new Error(`Failed to remove private screenshot: ${storageFailure.message}`)
          : new Error('Failed to remove private screenshot'), orphanReceipt)
      }
    }
    ctx.logSuccess(200, { attachmentId })
    return NextResponse.json(
      { success: true, attachmentId },
      { headers: ctx.responseHeaders }
    )
  } catch (error) {
    ctx.logError(500, error)
    return NextResponse.json(
      { error: 'Failed to remove editor screenshot' },
      { status: 500, headers: ctx.responseHeaders }
    )
  }
}
