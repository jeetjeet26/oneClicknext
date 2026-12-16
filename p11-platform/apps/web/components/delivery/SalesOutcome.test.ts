import { load } from "cheerio";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { communityModel } from "@/utils/community-model";
import type { Workspace } from "@/utils/delivery/contracts";
import { inquiryOutcomesHref } from "@/utils/delivery/outcome-scope";
import { propertyFromRoute, switchDestination } from "@/components/layout/property-route";
import { OutcomesPanel } from "./DeliveryPanels";

const context = vi.hoisted(() => ({ usePropertyContext: vi.fn() }));
vi.mock("@/components/layout/PropertyContext", () => context);

const propertyId = "80000000-0000-4000-8000-000000000001";
const lead = "80000000-0000-4000-8000-000000000002";

function form(salesLeadId: string | null, transaction = "for_sale", canManage = true) {
  context.usePropertyContext.mockReturnValue({
    currentProperty: { id: propertyId, model: communityModel({ settings: { onboarding: { transaction } } }) },
  });
  const data = {
    propertyId, canManage, outcomes: [], outcomeTotal: 0, funnel: { end: "2026-12-16" },
    leads: [{ id: lead, name: "Taylor Example", created_at: "2026-10-31T19:00:00-07:00", source: "Manual" }],
  } as unknown as Workspace;
  return load(renderToStaticMarkup(createElement(OutcomesPanel, {
    data, salesLeadId, disabled: !canManage, save: vi.fn(), search: "", setSearch: vi.fn(),
  })));
}

it("pins the community in the lead link and drops the lead on a community switch", () => {
  const url = new URL(inquiryOutcomesHref(propertyId, lead), "https://example.com");
  expect(url.pathname).toBe("/dashboard/delivery");
  expect(propertyFromRoute(url.pathname, url.searchParams)).toBe(propertyId);
  expect(url.searchParams.get("lead")).toBe(lead);
  expect(switchDestination(url, "other")).toBe(inquiryOutcomesHref("other"));
});

it("requires an explicit stage, verified date and reference for the exact linked inquiry", () => {
  const $ = form(lead);
  expect($("section").text()).toContain("Taylor Example");
  expect($('[name="leadId"]')).toHaveLength(0);
  expect($('[name="stage"][required] option').map((_, o) => $(o).attr("value")).get())
    .toEqual(["", "contract", "closing"]);
  const date = $('[name="occurredOn"][required]');
  expect(date.attr("min")).toBe("2026-11-01");
  expect(date.attr("max")).toBe("2026-12-16");
  expect(date.val()).toBe("");
  expect($('[name="reference"][required]').attr("minlength")).toBe("3");
});

it("never substitutes another inquiry or offers a linked sale without access", () => {
  expect(form("other")("form")).toHaveLength(0);
  expect(form(lead, "for_sale", false)("form")).toHaveLength(0);
  expect(form(lead, "rental")("form")).toHaveLength(0);
});

it("retains inquiry selection, CSV import and lease stages in the ordinary rental flow", () => {
  const $ = form(null, "rental");
  expect($('[name="leadId"]')).toHaveLength(1);
  expect($('input[type="file"]')).toHaveLength(1);
  expect($('[name="stage"] option').map((_, o) => $(o).attr("value")).get())
    .toEqual(["booked", "attended", "application", "lease"]);
});
