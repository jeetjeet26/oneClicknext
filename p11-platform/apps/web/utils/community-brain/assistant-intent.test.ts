import { expect, it } from 'vitest'
import { suggestAssistantSource } from './assistant-intent'

it.each([
  ['Which campaigns are working?', 'campaigns'],
  ['How much did we spend on Meta?', 'campaigns'],
  ['Which community had the lowest cost per click?', 'campaigns'],
  ['Do pet policies differ?', 'search'],
  ['What are current pricing and specials?', 'facts'],
  ['How do the floor plans compare?', 'floorplans'],
  ['Download campaign logos', 'assets'],
])('suggests a source for %s', (question, operation) => {
  expect(suggestAssistantSource(question)).toBe(operation)
})
