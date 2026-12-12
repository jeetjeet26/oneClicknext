import { describe, expect, it } from "vitest";
import { communityModel } from "@/utils/community-model";
import { combinedScope, outcomeLabels, reportOutcomeScope } from "./outcome-scope";
import { reportReview, reportAudience } from "./review";
import type { AccessAccount, AccessRoster } from "@/utils/client-portal/contracts";

describe("report review gates", () => {
  it.each(["draft", "approved"] as const)(
    "blocks transitions while the %s text differs from the reviewed revision",
    (state) => {
      const r = { state, summary: "This is the saved text.", next_steps: "Check again." };
      expect(reportReview(r, r.summary, r.next_steps, true).next).toBe(
        state === "draft" ? "approved" : "published",
      );
      expect(reportReview(r, r.summary + " ", r.next_steps, true).next).toBeNull();
      expect(reportReview(r, r.summary, "Edited", true).next).toBeNull();
      expect(reportReview(r, r.summary, r.next_steps, false).next).toBeNull();
    },
  );
  it("shows only active clients who can read reports at the current property", () => {
    const member: AccessAccount = {
      id: "a",
      name: "A",
      email: "a@example.org",
      status: "active",
      revision: 1,
      properties: ["one"],
      products: ["reporting"],
    };
    const roster: AccessRoster = {
      state: "ready",
      orgId: "org",
      canManage: true,
      properties: [],
      invitations: [],
      accounts: [
        member,
        { ...member, id: "b", products: ["reviewflow"] },
        { ...member, id: "c", properties: ["two"] },
        { ...member, id: "d", status: "revoked" },
      ],
    };
    expect(reportAudience(roster, "one").map((a) => a.id)).toEqual(["a"]);
  });
});

it("keeps sale, rental, mixed and unknown outcomes distinct", () => {
  const scope = (transaction: string) =>
    reportOutcomeScope(communityModel({ settings: { onboarding: { transaction } } }));
  expect(outcomeLabels(scope("for_sale")).booked).toBe("Appointments booked");
  expect(outcomeLabels(scope("rental")).booked).toBe("Tours booked");
  expect(outcomeLabels(scope("commercial_lease")).attended).toBe("Tours attended");
  expect(reportOutcomeScope(communityModel({}))).toBe("other");
  expect(reportOutcomeScope(communityModel({property_type:"multifamily"}))).toBe("other");
  expect(combinedScope(["for_sale", "rental"])).toBe("mixed");
});
