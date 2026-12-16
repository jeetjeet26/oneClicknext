import { describe, expect, it } from 'vitest'
import { followUpDefaults } from './follow-up-defaults'
import { followUpEdits, formatFollowUpDelay } from './follow-up-editor'

describe('Follow-up drafts', () => {
  it('supports every starter sequence and preserves its minute delays', () => {
    const { templates, workflows } = followUpDefaults('fixture')
    const minutes = workflows.map((row) => {
      const edits = row.steps.map((step) => {
        const template = templates.find((t) => t.slug === step.template_slug)!
        return {
          action: step.action,
          delayMinutes: Math.round(step.delay_hours * 60),
          body: template.body,
          ...(template.subject ? { subject: template.subject } : {}),
        }
      })
      return followUpEdits.parse(edits).map((step) => step.delayMinutes)
    })
    expect(minutes).toEqual([
      [5, 1440, 2880],
      [120, 1440],
      [240, 2880],
    ])
  })
  it('presents edited delays without decimal hours', () => {
    expect([0, 5, 60, 75, 1440].map(formatFollowUpDelay)).toEqual([
      'Immediately',
      'After 5 min',
      'After 1 hour',
      'After 1 hour 15 min',
      'After 24 hours',
    ])
  })
})
