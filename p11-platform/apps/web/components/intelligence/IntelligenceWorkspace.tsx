"use client";
import { useSearchParams } from 'next/navigation';
import { readReportScope } from '@/utils/analytics/reporting-period';
import { usePropertyContext } from "@/components/layout/PropertyContext";
import { ReviewedRecordsWorkspace, type PerformanceSection } from "./ReviewedRecordsWorkspace";

export function IntelligenceWorkspace({ section = "insights" }: { section?: PerformanceSection }) {
  const { currentProperty } = usePropertyContext();
  const query = useSearchParams();
  if (!currentProperty?.id) return <p>Select a property to continue.</p>;
  const scope = readReportScope(query ?? new URLSearchParams(), currentProperty.id);
  return <ReviewedRecordsWorkspace reportScope={scope} key={`${currentProperty.id}:${section}`} propertyId={currentProperty.id} propertyName={currentProperty.name} mode="performance" initialSection={section} />;
}
