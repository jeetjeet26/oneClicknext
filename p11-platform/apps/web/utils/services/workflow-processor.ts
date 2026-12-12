import {createServiceClient} from '@/utils/supabase/admin'
export {processWorkflowDeliveries as processWorkflows} from './workflow-delivery'
export type {ProcessResult} from './workflow-delivery'
export interface WorkflowStep {id:number;delay_hours:number;action:'sms'|'email'|'wait';template_slug:string}

/**
 * Start a workflow for a lead
 */
export async function startWorkflow(
  leadId: string,
  propertyId: string,
  trigger: string = 'lead_created'
): Promise<{ success: boolean; workflowId?: string; error?: string }> {
  const supabase = createServiceClient()

  // Find active workflow for this trigger
  const { data: workflow, error } = await supabase
    .from('workflow_definitions')
    .select('id, steps')
    .eq('property_id', propertyId)
    .eq('trigger_on', trigger)
    .eq('is_active', true)
    .maybeSingle()

  // An empty or paused sequence is an intentional no-op. Never create live
  // follow-ups while processing an incoming lead or retry a skipped enrollment.
  if (error) return { success: false, error: 'Active follow-up could not be checked' }
  if (!workflow) return { success: true }

  const steps = workflow.steps as unknown as WorkflowStep[]
  if (!Array.isArray(steps) || steps.length === 0) {
    return { success: false, error: 'Workflow has no executable steps' }
  }
  const firstStep = steps[0]
  const nextActionAt = new Date(Date.now() + (firstStep?.delay_hours || 0) * 60 * 60 * 1000)

  // Prevent duplicate active workflows for same lead + workflow definition.
  const { data: existing } = await supabase
    .from('lead_workflows')
    .select('id')
    .eq('lead_id', leadId)
    .eq('workflow_id', workflow.id)
    .in('status', ['active', 'paused'])
    .limit(1)
    .maybeSingle()

  if (existing?.id) {
    return { success: true, workflowId: existing.id }
  }

  // Create lead workflow
  const { data: leadWorkflow, error: insertError } = await supabase
    .from('lead_workflows')
    .insert({
      lead_id: leadId,
      workflow_id: workflow.id,
      current_step: 0,
      status: 'active',
      next_action_at: nextActionAt.toISOString(),
      processing_started_at: null,
      processing_expires_at: null,
    })
    .select('id')
    .single()

  if (insertError) {
    const { data: existingAfterInsertError } = await supabase
      .from('lead_workflows')
      .select('id')
      .eq('lead_id', leadId)
      .eq('workflow_id', workflow.id)
      .in('status', ['active', 'paused'])
      .limit(1)
      .maybeSingle()

    if (existingAfterInsertError?.id) {
      return { success: true, workflowId: existingAfterInsertError.id }
    }

    return { success: false, error: insertError.message }
  }

  return { success: true, workflowId: leadWorkflow?.id }
}
