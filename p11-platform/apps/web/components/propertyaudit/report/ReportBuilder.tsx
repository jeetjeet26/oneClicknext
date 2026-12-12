"use client";
import { WorkspaceDialog } from '@/components/ui/workspace-dialog'
import { X } from 'lucide-react';
import { RetainedAuditReports } from './RetainedAuditReports';
import type { AuditReportOptions } from '@/utils/propertyaudit/report-contracts';
import type { ReportRun } from './RetainedAuditReports'
import type { Surface } from '@/utils/propertyaudit/types';
export type ReportTemplate = AuditReportOptions['template'];
export function ReportBuilder({ isOpen, onClose, propertyId, propertyName, runId, batchId, initialFormat, runs, onSource }: {
    isOpen: boolean;
    onClose: () => void;
    propertyId: string;
    propertyName: string;
    runId: string | null;
    batchId?: string | null;
    runs?:ReportRun[];
    onSource?:(id:string)=>void;
    runSummary?: {
        surface: Surface;
        startedAt: string;
    } | null;
    initialFormat?: AuditReportOptions['format'];
}) {
    if (!isOpen)
        return null;
    return <WorkspaceDialog label="Audit reports and exports" onDismiss={onClose} className="m-auto w-[96vw] max-h-[92dvh] max-w-4xl overflow-y-auto rounded-xl p-4 sm:p-6"><div className="sticky top-0 z-10 mb-5 flex items-start justify-between gap-3 bg-white pb-3"><div><h2 className="text-xl font-semibold">Audit reports and exports</h2><p className="text-sm text-gray-500">{propertyName}</p></div><button aria-label="Close report workspace" onClick={onClose}><X className="h-5 w-5"/></button></div><RetainedAuditReports key={propertyId} propertyId={propertyId} runId={runId} batchId={batchId} initialFormat={initialFormat} runs={runs} onSource={onSource}/></WorkspaceDialog>;
}
