import type { DeliveryReport } from "./contracts";
import type { AccessRoster } from "@/utils/client-portal/contracts";
import { visibleProducts } from "@/utils/client-portal/products";

export function reportAudience(roster: AccessRoster, propertyId: string) {
  return roster.accounts
    .filter(
      (account) =>
        account.status === "active" &&
        account.properties.includes(propertyId) &&
        visibleProducts(account).includes("reporting"),
    )
    .map(({ id, name, email }) => ({ id, name, email }));
}

/** Compare the rendered narrative, including whitespace, to the reviewed revision. */
export function reportReview(
  report: Pick<DeliveryReport, "state" | "summary" | "next_steps">,
  summary: string,
  nextSteps: string,
  hasEvidence: boolean,
) {
  const dirty = summary !== report.summary || nextSteps !== report.next_steps;
  const valid = summary.trim().length >= 10 && nextSteps.trim().length >= 3;
  return {
    dirty,
    valid,
    next:
      !hasEvidence || dirty || !valid
        ? null
        : report.state === "draft"
          ? ("approved" as const)
          : report.state === "approved"
            ? ("published" as const)
            : null,
  };
}
