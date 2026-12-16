import type { ProductKey } from '@/utils/actions/catalog'

// Activity retains historical product identifiers even when destinations move.
export const activityLabels: Record<ProductKey,string> = {
  platform:'Console',
  knowledge:'Community knowledge',
  property:'Community knowledge · Onboarding',
  brandforge:'Community knowledge · Brand (BrandForge)',
  tourspark:'Leads · Leads and tours (TourSpark)',
  leadpulse:'Leads · Lead scoring (LeadPulse)',
  lumaleasing:'Conversations (LumaLeasing)',
  reviewflow:'Reviews (ReviewFlow)',
  bi:'Performance',
  siteforge:'Website (SiteForge)',
  forgestudio:'Content (Forge Studio)',
  marketvision:'Market · Competitors (MarketVision)',
  propertyaudit:'Market · Search and AI visibility (Property Audit)',
  reports:'Reporting · Client reports',
  agency:'Reporting · Agency review',
  pipelines:'Setup · Data imports',
  crm:'Setup · CRM',
  integrations:'Setup · Integrations',
  team:'Team and clients',
  settings:'Settings',
}
