import { it, expect } from "vitest";
import { followUpSource, followUpHref, workDestination, basecampTask } from "./follow-up";
import type { Evidence } from "./contracts";

it("carries a real finding to a plan without trusting the URL for the evidence", () => {
  const e: Evidence = {
    product: "bi",
    propertyId: "p",
    orgId: "o",
    windowStart: "",
    ruleVersion: "recorded-failures-v1",
    capturedAt: "",
    confirmedCount: 1,
    failedCount: 1,
    observedCount: 0,
    latestConfirmedAt: null,
    eventFingerprint: "",
    sourceHash: "",
    failures: [{ eventId: "f", episodeId: "e", action: "failed", recordedAt: "" }],
  };
  expect(followUpHref("p", "bi", "f")).toBe("/dashboard/agency/plans?propertyId=p&product=bi&finding=f");
  expect(followUpSource(e, "unknown")).toBeNull();
  expect(followUpSource(e, "f")?.link).toBe("/dashboard/activity?propertyId=p&eventId=f");
  expect(workDestination("bi", "p")).toBe("/dashboard/intelligence?section=campaigns&propertyId=p");
  expect(workDestination("brandforge", "p")).toBe("/dashboard/brandforge/p?propertyId=p");
});
it("only links to recognized Basecamp to-do URLs", () => {
  const url = "https://app.basecamp.com/123/buckets/456/todos/987";
  expect(basecampTask("Assigned to someone\n" + url)).toBe(url);
  expect(basecampTask("https://app.basecamp.com.example/123/buckets/456/todos/987")).toBeNull();
});
