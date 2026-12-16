import { z } from 'zod'

const delayMinutes = z.number().int().min(0).max(43200)
function message(max: number) {
  return z
    .string()
    .trim()
    .min(1, 'Enter a message.')
    .max(max)
    .refine(
      (value) =>
        !/[{}]/.test(
          value.replace(
            /\{\{(first_name|last_name|property_name|tour_link)\}\}|\{(first_name|last_name|property_name|tour_link)\}/g,
            '',
          ),
        ),
      'Use the listed personalization fields only.',
    )
    .refine((value) => !value.includes('\0'), 'Remove invalid characters.')
}

export const followUpEdits = z
  .array(
    z.discriminatedUnion('action', [
      z.object({ action: z.literal('wait'), delayMinutes }).strict(),
      z.object({ action: z.literal('sms'), delayMinutes, body: message(1600) }).strict(),
      z
        .object({
          action: z.literal('email'),
          delayMinutes,
          body: message(10000),
          subject: message(200).refine(
            (value) => !/[\r\n]/.test(value),
            'Use a single line for the subject.',
          ),
        })
        .strict(),
    ]),
  )
  .min(1)
  .max(100)
export type FollowUpEdit = z.infer<typeof followUpEdits>[number]

export const followUpSave = z
  .object({
    propertyId: z.string().uuid(),
    workflowIds: z.tuple([z.string().uuid()]),
    revision: z.string().regex(/^[a-f0-9]{64}$/),
    edits: followUpEdits,
  })
  .strict()

/** Keep a whole-minute edit legible after its conversion to fractional hours in storage. */
export function formatFollowUpDelay(minutes: number) {
  if (minutes === 0) return 'Immediately'
  if (minutes < 60) return 'After ' + minutes + ' min'
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return 'After ' + hours + (hours === 1 ? ' hour' : ' hours') + (rest ? ' ' + rest + ' min' : '')
}
