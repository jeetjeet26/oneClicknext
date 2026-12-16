import type { Portfolio } from "./portfolio";
export function answerPortfolioQuestion(question: string, data: Portfolio) {
  const q = question.toLowerCase().trim();
  if (/last month|last week|last year|yesterday/.test(q))
    return {
      supported: false,
      answer: [
        "Set the reporting dates to the period you mean, then ask again. Answers use the dates shown above.",
      ],
      evidence: [],
    };
  if (!q || q.length > 2000)
    throw new Error("Ask a question in 2,000 characters or fewer.");
  const named = data.properties.filter((p) =>
    q.includes(p.score.name.toLowerCase()),
  );
  const selected = named.length ? named : data.properties;
  let answer: string[] = [];
  let supported = true;
  if (/budget|move.*\$|allocate|predict|forecast|cause|caused/.test(q))
    return {
      supported: false,
      answer: [
        "The recorded data does not establish causation or support a reliable budget allocation or forecast. Review the comparison and source coverage before making that decision.",
      ],
      evidence: [],
    };
  if (/lead|inquir/.test(q) && /source|where.*(?:from|originate)|channel|origin|breakdown|came from|come from/.test(q)) {
    answer = selected.map(p => {
      const sources = [...(p.inquirySources ?? [])].sort((a,b) => b.inquiries - a.inquiries || a.source.localeCompare(b.source));
      const total = p.score.inquiries;
      const count = total + (total === 1 ? " inquiry" : " inquiries");
      const detail = sources.map(s => (s.source?.trim() || "Unknown") + " (" + s.inquiries + ")").join(", ");
      return p.score.name + " · " + data.start + " through " + data.end + " UTC · " + count + ". " +
        (detail ? "Recorded lead sources include " + detail + "." : total ? "No source breakdown is available." : "There were no recorded sources for this period.");
    });
  } else if (/contract|closing|sale[s]? closed/.test(q)) {
    answer = selected.map(p => p.salesActivity
      ? p.score.name + " · " + data.start + " through " + data.end + " · Reported contracts signed " + p.salesActivity.contracts + ", sales closed " + p.salesActivity.closings + "."
      : p.score.name + " · No sales reporting is available for this community.");
  } else if (/tour|appointment|booking|visit/.test(q) && !/drop|decline|change|increase|difference|compar|rank|highest|lowest|most|fewest|website/.test(q) && selected.every(p => p.visitActivity)) {
    answer = selected.map(p => {
      const v = p.visitActivity!;
      return p.score.name + " · " + data.start + " through " + data.end + " · " + v.bookings + " reservations made, " + v.scheduled + " visits scheduled and " + v.attended + " attended. " +
        p.score.tours + " of the " + p.score.inquiries + " inquiries received in this period had a recorded booking by the end date.";
    });
  } else if (/coverage|missing|fresh|source|sync/.test(q))
    answer = selected.map(
      (p) =>
        `${p.score.name}: marketing has ${p.score.observedDays}/${p.score.days} days; ${p.coverage.map((c) => `${c.provider}: ${c.status}${c.latest ? " (latest " + c.latest + ")" : ""}`).join("; ")}.`,
    );
  else if (/experiment|test|after.*launch|after.*change/.test(q))
    answer = selected.flatMap((p) =>
      p.experiments.map(
        (e) => `${p.score.name} — ${e.title}: ${e.result}. ${e.limitations}`,
      ),
    );
  else if (/tour|appointment|booking/.test(q) && /drop|decline|change|increase|difference|compar/.test(q))
    answer = selected.map(({ score: s }) => {
      const delta = s.tours - s.previous.tours
      const label = s.outcome === 'for_sale' ? 'appointments' : s.outcome === 'rental' ? 'tours' : 'bookings'
      return `${s.name} recorded ${s.tours} ${label} vs ${s.previous.tours} previously (${delta > 0 ? '+' : ''}${delta}). Counts reflect the inquiry cohorts. Recent inquiries have had less time to progress.`
    })
  else if (/click|spend|lead|inquir/.test(q) && /drop|decline|change|increase|difference|compar/.test(q))
    answer = selected.map(({ score: s }) => {
      const metric = /spend/.test(q) ? 'spend' : /click/.test(q) ? 'clicks' : 'inquiries'
      if (metric !== 'inquiries' && (s.comparisonReason || s.observedDays < s.days || s.previousObservedDays < s.days))
        return s.name + ' · ' + (s.comparisonReason || 'Comparison unavailable. Check marketing records for both periods.')
      const current = s[metric], previous = s.previous[metric]
      if (current == null || previous == null) return s.name + ' · A value is unavailable for this comparison.'
      const format = (n:number) => metric === 'spend' ? '$' + n.toFixed(2) : n.toLocaleString()
      const difference = current - previous
      return s.name + ' · Recorded ' + metric + ' ' + format(current) + ' vs ' + format(previous) +
        ' previously (' + (difference > 0 ? '+' : difference < 0 ? '−' : '') + format(Math.abs(difference)) + ').'
    })
  else if (/why|drop|decline|change|driver|weak|friction/.test(q))
    answer = selected.flatMap((p) =>
      p.insights.map(
        (i) =>
          `${p.score.name}: ${i.observation} ${i.interpretation} Suggested review: ${i.action}`,
      ),
    );
  else if (
    /which|rank|compare|highest|lowest|most|fewest|performance|summary|tour|appointment|booking|lead|inquir|spend|click|lease|application/.test(
      q,
    )
  ) {
    const metric = /tour|appointment|booking/.test(q)
      ? "tours"
      : /lease/.test(q)
        ? "leases"
        : /application/.test(q)
          ? "applications"
          : /spend/.test(q)
            ? "spend"
            : /click/.test(q)
              ? "clicks"
              : "inquiries";
    const sorted = [...selected].sort(
      (a, b) => (b.score[metric] ?? -Infinity) - (a.score[metric] ?? -Infinity),
    );
    if (/lowest|fewest/.test(q)) sorted.reverse();
    answer = sorted.map(
      (p) => (metric === "leases" || metric === "applications") && p.score.outcome && p.score.outcome !== "rental" ?
        `${p.score.name}: this business model does not track rental outcomes.` :
        `${p.score.name}: ${["spend", "clicks"].includes(metric) && p.score.observedDays === 0 ? "unavailable" : (p.score[metric] ?? "unavailable")} recorded ${metric === 'tours' && p.score.outcome !== 'rental' ? p.score.outcome === 'for_sale' ? 'appointments' : 'bookings' : metric}. Marketing records cover ${p.score.observedDays}/${p.score.days} dates. Recorded outcomes are staff or system reports.`,
    );
  } else supported = false;
  return {
    supported,
    answer: answer.length
      ? answer
      : [
          supported
            ? "No matching observations are available for this period."
            : "I can compare recorded inquiries, bookings, spend and clicks, explain observed changes, and review coverage or experiments.",
        ],
    evidence: selected.map((p) => ({
      propertyId: p.score.id,
      label: p.score.name,
      start: data.start,
      end: data.end,
      generatedAt: data.generatedAt,
    })),
  };
}
