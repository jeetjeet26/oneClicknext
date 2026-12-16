// Report timestamps use UTC. Explicit month-to-date questions should not inherit
// the chart's rolling window. Always return the dates used with the answer.
export function questionPeriod(question: string, selected: { start: string; end: string }, now = new Date()) {
  if (!/\b(this month|month[- ]to[- ]date|mtd)\b/i.test(question)) return selected;
  const end = now.toISOString().slice(0, 10);
  return { start: end.slice(0,7) + "-01", end };
}
