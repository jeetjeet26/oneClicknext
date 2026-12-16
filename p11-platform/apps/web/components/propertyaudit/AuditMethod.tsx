export function AuditMethod() {
  return <details className="rounded-lg border bg-white px-4 py-3 text-sm">
    <summary className="cursor-pointer font-medium">How Property Audit measures visibility and citation quality</summary>
    <div className="mt-3 space-y-2 text-muted-foreground">
      <p>Each selected service answers the active questions. We save the answers and citations, then average repeats for each question and model. ChatGPT, Gemini and Google AI use API approximations. Results can differ from a customer’s live search.</p>
      <p><strong>Branded recognition</strong> measures mentions in questions tagged as branded. <strong>Discovery</strong> measures mentions in category and local questions, excluding broad city searches.</p>
      <p><strong>Citation quality</strong> combines position in the answer (45%), link rank (25%), share of voice (20%) and automated warning checks (10%). These checks flag possible errors but cannot prove factual accuracy.</p>
      <p><strong>Owned citations</strong> count answers that cite the community’s own domain. Website crawls support separate recommendations. They do not raise the visibility score.</p>
    </div>
  </details>
}
