import { ACTION_LABELS } from "@/utils/actions/catalog";
import { currentWork, productLinks, workSourceLabels, type AgencyProduct, type Evidence } from "./contracts";
import type { PlanDocument } from "./plans";

export function workDestination(product: AgencyProduct, propertyId: string) {
  const [path, query] = productLinks[product].split("?");
  const params = new URLSearchParams(query);
  params.set("propertyId", propertyId);
  return (product === "brandforge" ? path + "/" + encodeURIComponent(propertyId) : path) + "?" + params;
}
export function followUpHref(propertyId: string, product: AgencyProduct, finding: string) {
  return "/dashboard/agency/plans?" + new URLSearchParams({ propertyId, product, finding });
}

// Query parameters identify a record only. Never trust the URL for its label,
// evidence or resolution status. Recheck against the current property board.
export function followUpSource(e: Evidence, id?: string) {
  if (!id) return null;
  const failure = e.failures.find((f) => f.eventId === id);
  const work = currentWork(e)?.items.find((w) => w.id === id);
  if (failure)
    return {
      title: ACTION_LABELS[failure.action] || "Failed product action",
      detail: "Check the failed action and verify the result before retrying.",
      link: "/dashboard/activity?" + new URLSearchParams({ propertyId: e.propertyId, eventId: id }),
      label: "Open activity record",
      id,
    };
  if (work)
    return {
      title: workSourceLabels[work.source],
      detail: "Review the recorded status and confirm the outcome in the product.",
      link: workDestination(e.product, e.propertyId),
      label: "Open product",
      id,
    };
  return null;
}

export function followUpStep(
  source: NonNullable<ReturnType<typeof followUpSource>>,
): PlanDocument["steps"][number] {
  return { action: "inspect_work", detail: `${source.title} · ${source.id}\n${source.detail}` };
}

export function basecampTask(text: string) {
  const url = text.match(
    /https:\/\/(?:app|3)\.basecamp\.com\/\d+\/buckets\/\d+\/todos\/\d+(?:#[\w-]+)?(?=\s|$)/,
  )?.[0];
  return url ?? null;
}
