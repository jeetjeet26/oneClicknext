import type { OutcomeScope } from "@/utils/delivery/outcome-scope";
import type { publishedCoverage, propertyCoverage } from "./coverage";
import { propertyIdSchema } from '@/utils/property-setup/contracts'
import type { BiReport } from "@/utils/analytics/report-data";
import type { Funnel, Goal, ReportEvidence } from "@/utils/delivery/contracts";
import { z } from "zod";
import { productSelection, legacyPortalProducts, type PortalProduct } from "./products";
export const id = z.string().uuid();
export const portalQuery = z
  .object({
    propertyId: propertyIdSchema.optional(),
    days: z.coerce
      .number()
      .pipe(z.union([z.literal(7), z.literal(30), z.literal(90)]))
      .default(30),
    reportOffset: z.coerce.number().int().min(0).max(100000).default(0),
  })
  .strict();
const properties = z
  .array(propertyIdSchema)
  .min(1)
  .max(100)
  .refine((p) => new Set(p).size === p.length);
export const accessCommand = z.discriminatedUnion("operation", [
  z.object({
    operation: z.literal("update_invitation_products"),
    requestId: id,
    targetId: id,
    revision: z.number().int().positive(),
    products: productSelection,
  }).strict(),
  z
    .object({
      operation: z.literal("invite"),
      requestId: id,
      name: z.string().trim().min(1).max(120),
      email: z
        .email()
        .max(254)
        .transform((v) => v.toLowerCase()),
      propertyIds: properties,
      products: productSelection.default(legacyPortalProducts),
    })
    .strict(),
  z
    .object({
      operation: z.literal("update"),
      requestId: id,
      targetId: id,
      revision: z.number().int().positive(),
      propertyIds: properties,
      products: productSelection.default(legacyPortalProducts),
    })
    .strict(),
  z
    .object({
      operation: z.literal("revoke"),
      requestId: id,
      targetId: id,
      revision: z.number().int().positive(),
    })
    .strict(),
  z
    .object({
      operation: z.literal("revoke_invitation"),
      requestId: id,
      targetId: id,
    })
    .strict(),
]);
export type PortalProperty = {
  id: string;
  name: string;
  address: {
    street: string | null;
    city: string | null;
    state: string | null;
    zip: string | null;
  };
};
export type PortalScope = {
  products?: PortalProduct[];
  state: "ready";
  name: string;
  orgId: string;
  revision: number;
  properties: PortalProperty[];
  brandName?: string | null;
  brandLogoUrl?: string | null;
};
export type Totals = {
  spend: number | null;
  impressions: number;
  clicks: number;
  conversions: number;
  ctr: number | null;
};
export type ClientReport = {
  outcomeScope: OutcomeScope;
  id: string;
  name: string;
  propertyName: string;
  createdAt: string;
  start: string;
  end: string;
  totals: Totals;
  records: number;
  summary: string;
  nextSteps: string;
  evidence: ReportEvidence;
  comparison: BiReport["comparison"];
  coverage: ReturnType<typeof publishedCoverage>;
  channels?: ({ channel: string } & Totals)[];
};
export type PortalData = {
  outcomeScope: OutcomeScope;
  chatbotProperties: string[];
  products?: PortalProduct[];
  name: string;
  hasLumaLeasing: boolean;
  properties: PortalProperty[];
  selectedProperty: string | null;
  period: { start: string; end: string; days: number };
  inquiries: number;
  tours: number;
  marketing: Totals;
  hasMarketingData: boolean;
  incompleteMarketingRows?: number;
  channels: ({ channel: string } & Totals)[];
  trend: {
    date: string;
    impressions: number;
    clicks: number;
    spend: number | null;
    adSpend?: number | null;
    adClicks?: number;
    adImpressions?: number;
    websiteSessions?: number;
    hasAds?: boolean;
    hasWebsite?: boolean;
  }[];
  reports: ClientReport[];
  nextReportOffset: number | null;
  updatedAt: string;
  funnel: Funnel;
  previousFunnel: Funnel;
  comparison: BiReport["comparison"];
  coverage: ReturnType<typeof propertyCoverage>[];
  goals: (Goal & { propertyName: string })[];
  brandName?: string | null;
  brandLogoUrl?: string | null;
  /** Undefined only when the package read failed or was incomplete; [] when confirmed empty. */
  ilsPackages?: {
    source: string;
    label: string;
    periodSpend: number | null;
    monthlySpend: number | null;
    prorated: boolean;
  }[];
};
export type AccessAccount = {
  products?: PortalProduct[];
  id: string;
  name: string;
  email: string;
  status: "active" | "revoked";
  revision: number;
  properties: string[];
};
export type AccessInvitation = {
  revision: number;
  products?: PortalProduct[];
  id: string;
  name: string;
  email: string;
  status: string;
  properties: string[];
  expiresAt: string;
};
export type AccessRoster = {
  state: "ready";
  orgId: string;
  canManage: boolean;
  properties: { id: string; name: string }[];
  accounts: AccessAccount[];
  invitations: AccessInvitation[];
};
