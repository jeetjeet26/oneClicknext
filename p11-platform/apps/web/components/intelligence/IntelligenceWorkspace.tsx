"use client";
import { useSearchParams } from 'next/navigation';
import { addUtcDays, isoDay, readReportScope } from '@/utils/analytics/reporting-period';
import { usePropertyContext } from "@/components/layout/PropertyContext";
import { ReviewedRecordsWorkspace, type PerformanceSection } from "./ReviewedRecordsWorkspace";

export function IntelligenceWorkspace({ section = "insights" }: { section?: PerformanceSection }) {
  const { currentProperty } = usePropertyContext();
  const query = useSearchParams();
  if (!currentProperty?.id) return <p>Select a property to continue.</p>;
  const scope = readReportScope(query ?? new URLSearchParams(), currentProperty.id);
  // Match the staff reporting workspace unless the user selected dates.
  if (section === "insights" && !query?.get("start") && !query?.get("end")) {
    scope.end = isoDay(new Date());
    scope.start = addUtcDays(scope.end, -29);
  }
  return <ReviewedRecordsWorkspace reportScope={scope} key={`${currentProperty.id}:${section}`} propertyId={currentProperty.id} propertyName={currentProperty.name} mode="performance" initialSection={section} />;
}
