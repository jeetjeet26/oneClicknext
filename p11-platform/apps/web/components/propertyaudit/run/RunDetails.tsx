'use client';
import { formatWhen } from '@/utils/format/display'
import { AuditEvaluations } from '../AuditEvaluations';
import { AuditRunDecisionControls } from '../AuditRunDecisionControls';
import type { AuditDecisionController } from '@/utils/propertyaudit/use-audit-decisions';
import { useState, useEffect } from 'react';
import { X, Sparkles, Globe, CheckCircle2, AlertCircle, Clock, ChevronRight } from 'lucide-react';
import { ScoreRing, ScoreBreakdown } from '../score';
import { AnswerPreview } from '../answer';
import { getSurfaceLabel, type Surface } from '@/utils/propertyaudit/types';
interface RunDetailsProps {
    controller?: AuditDecisionController;
    onReport?:(row:RunData['run'] & {retained:number})=>void;
    onOpenRun?: (id: string) => void;
    runId: string | null;
    isOpen: boolean;
    onClose: () => void;
}
interface Answer {
    id: string;
    queryText: string;
    queryType: string;
    presence: boolean;
    llmRank: number | null;
    linkRank: number | null;
    sov: number | null;
    flags: string[];
    answerSummary: string;
    naturalResponse?: string | null;
    analysisMethod?: string | null;
    orderedEntities: Array<{
        name: string;
        domain: string;
        rationale: string;
        position: number;
    }>;
    citations: Array<{
        url: string;
        domain: string;
        isBrandDomain: boolean;
    }>;
    rawResponse?: unknown;
}
interface RunData {
    run: {
        id: string;
        surface: Surface;
        modelName: string;
        status: string;
        queryCount: number;
        progressPct: number;
        currentQueryIndex: number;
        statusDetail: string;
        isPossiblyStalled: boolean;
        startedAt: string;
        finishedAt: string | null;
        usesWebSearch: boolean;
        errorMessage: string | null;
    };
    score: {
        overallScore: number;
        visibilityPct: number;
        avgLlmRank: number | null;
        avgLinkRank: number | null;
        avgSov: number | null;
        breakdown: {
            position: number;
            link: number;
            sov: number;
            accuracy: number;
        };
    } | null;
    answers: Answer[];
    stats: {
        totalQueries: number;
        withPresence: number;
        avgLlmRank: number | null;
        avgLinkRank: number | null;
        avgSov: number | null;
        flaggedCount: number;
    };
}
export function RunDetails({ runId, isOpen, onClose, controller, onOpenRun, onReport }: RunDetailsProps) {
    const [data, setData] = useState<RunData | null>(null);
    const [loading, setLoading] = useState(false);
    const [selectedAnswer, setSelectedAnswer] = useState<Answer | null>(null);
    const [filterType, setFilterType] = useState<'all' | 'present' | 'absent'>('all');
    const [error, setError] = useState('');
    const scope=controller?.context?.property.id
    useEffect(() => {
        if (!isOpen || !runId) return
        const abort=new AbortController()
        const load=async()=>{
            setLoading(true);setData(null);setError('')
            try{
                const response=await fetch('/api/propertyaudit/runs/'+runId,{cache:'no-store',signal:abort.signal})
                const result=await response.json()
                if(!response.ok)throw new Error(result.error || 'Saved run unavailable.')
                if(result.run?.id!==runId || (scope && result.run?.propertyId!==scope))throw new Error('This source belongs to a different community. Reopen the audit.')
                if(!abort.signal.aborted)setData(result)
            }catch(e){
                if(!abort.signal.aborted)setError(e instanceof Error?e.message:'Saved run details unavailable.')
            }finally{
                if(!abort.signal.aborted)setLoading(false)
            }
        }
        queueMicrotask(()=>{if(!abort.signal.aborted)void load()})
        return ()=>abort.abort()
    }, [isOpen, runId, controller?.version,scope]);
    if (!isOpen)
        return null;
    const filteredAnswers = data?.answers.filter(a => {
        if (filterType === 'present')
            return a.presence;
        if (filterType === 'absent')
            return !a.presence;
        return true;
    }) || [];
    return (<>
      <div className="fixed inset-0 z-50 flex items-end justify-end bg-black/50">
        <div className="h-full w-full max-w-5xl bg-white shadow-xl overflow-y-auto">
          {/* Header */}
          <div className="sticky top-0 z-10 border-b border-gray-200 bg-white p-6">
            <div className="flex items-start justify-between">
              <div className="flex-1">
                <div className="flex items-center gap-3 mb-2">
                  {data?.run.surface === 'chatgpt' || data?.run.surface === 'openai' ? (<Sparkles className="w-6 h-6 text-green-500"/>) : (<Globe className="w-6 h-6 text-purple-500"/>)}
                  <h2 className="text-xl font-semibold text-gray-900 capitalize">
                    {data?.run.surface ? getSurfaceLabel(data.run.surface) : 'Surface'} Run Details
                  </h2>
                </div>
                <div className="flex flex-wrap items-center gap-3 text-sm text-gray-500">
                  <span>{data?.run.modelName}</span>
                  <span>•</span>
                  <span className="flex items-center gap-1">
                    <Clock className="w-3.5 h-3.5"/>
                    {data?.run.startedAt && formatWhen(data.run.startedAt)}
                  </span>
                  <span>•</span>
                  <span>{data?.run.queryCount} queries</span>
                </div>
                {onReport && data && data.run.status==='completed' && <button className="mt-3 rounded-lg border px-3 py-2 text-sm" onClick={()=>onReport({...data.run,retained:data.answers.length})}>Preview and export this run</button>}
                {data?.run &&
            (data.run.status === 'queued' ||
                data.run.status === 'running' ||
                data.run.status === 'failed') && (<div className="mt-3 rounded-lg border border-gray-200 bg-gray-50 px-3 py-2">
                      <p className="text-xs text-gray-600">{data.run.statusDetail}</p>
                      {(data.run.status === 'queued' || data.run.status === 'running') && (<div className="mt-2 h-1.5 w-full rounded-full bg-gray-200 overflow-hidden">
                          <div className={`h-full rounded-full ${data.run.isPossiblyStalled ? 'bg-amber-500' : 'bg-indigo-500'}`} style={{ width: `${Math.max(0, Math.min(100, data.run.progressPct || 0))}%` }}/>
                        </div>)}
                    </div>)}
              </div>
              <div className="ml-4 flex items-center gap-2">
                <button onClick={onClose} className="p-2 rounded-lg hover:bg-gray-100" title="Close">
                  <X className="w-5 h-5 text-gray-500"/>
                </button>
              </div>
            </div>
          </div>

          {controller && runId && <div className="p-6"><AuditRunDecisionControls runId={runId} controller={controller} onOpenRun={onOpenRun}/><div className="mt-4"><AuditEvaluations key={runId+controller.actor} runId={runId} controller={controller}/></div></div>}
          {error && <p role="alert" className="p-6 text-red-700">{error}</p>}
          {loading ? (<div className="p-12 text-center">
              <div className="h-8 w-8 animate-spin rounded-full border-4 border-indigo-500 border-t-transparent mx-auto mb-4"/>
              <p className="text-gray-500">Loading run details...</p>
            </div>) : (<div className="p-6 space-y-6">
              {/* Score Summary */}
              {data?.score && (<div className="grid grid-cols-1 md:grid-cols-4 gap-4">
                  <div className="bg-gray-50 rounded-lg p-4 flex flex-col items-center">
                    <ScoreRing score={data.score.overallScore} size={80}/>
                    <span className="text-xs text-gray-500 mt-2">Overall score</span>
                  </div>
                  <div className="bg-gray-50 rounded-lg p-4">
                    <span className="text-xs text-gray-500">Visibility</span>
                    <p className="text-2xl font-bold text-gray-900 mt-1">
                      {Math.round(data.score.visibilityPct)}%
                    </p>
                    <p className="text-xs text-gray-500 mt-1">
                      {data.stats.withPresence} of {data.stats.totalQueries} queries
                    </p>
                  </div>
                  <div className="bg-gray-50 rounded-lg p-4">
                    <span className="text-xs text-gray-500">Avg LLM Rank</span>
                    <p className="text-2xl font-bold text-gray-900 mt-1">
                      {data.score.avgLlmRank?.toFixed(1) ?? '—'}
                    </p>
                  </div>
                  <div className="bg-gray-50 rounded-lg p-4">
                    <span className="text-xs text-gray-500">Avg SOV</span>
                    <p className="text-2xl font-bold text-gray-900 mt-1">
                      {data.score.avgSov !== null ? `${(data.score.avgSov * 100).toFixed(1)}%` : '—'}
                    </p>
                  </div>
                </div>)}

              {/* Score Breakdown */}
              {data?.score && (<div className="bg-white rounded-lg border border-gray-200 p-4">
                  <ScoreBreakdown score={data.score.overallScore} breakdown={data.score.breakdown}/>
                </div>)}

              {/* Answers List */}
              <div>
                <div className="flex items-center justify-between mb-3">
                  <h3 className="text-sm font-medium text-gray-700">
                    Query Results ({filteredAnswers.length})
                  </h3>
                  <div className="flex items-center gap-1 bg-gray-100 p-1 rounded-lg">
                    {(['all', 'present', 'absent'] as const).map((filter) => (<button key={filter} onClick={() => setFilterType(filter)} className={`px-3 py-1 text-xs font-medium rounded transition-colors ${filterType === filter
                    ? 'bg-white text-gray-900 shadow-sm'
                    : 'text-gray-500 hover:text-gray-700'}`}>
                        {filter === 'all' ? 'All' : filter === 'present' ? 'With Presence' : 'No Presence'}
                      </button>))}
                  </div>
                </div>

                <div className="space-y-2">
                  {filteredAnswers.map((answer) => (<button key={answer.id} onClick={() => setSelectedAnswer(answer)} className="w-full text-left rounded-lg border border-gray-200 bg-white p-4 hover:bg-gray-50 transition-colors">
                      <div className="flex items-start justify-between">
                        <div className="flex-1">
                          <div className="flex items-center gap-2 mb-1">
                            {answer.presence ? (<CheckCircle2 className="w-4 h-4 text-green-500"/>) : (<AlertCircle className="w-4 h-4 text-gray-400"/>)}
                            <span className="font-medium text-gray-900">
                              {answer.queryText}
                            </span>
                          </div>
                          <div className="flex items-center gap-3 text-xs text-gray-500">
                            <span className="capitalize">{answer.queryType}</span>
                            {answer.llmRank && <span>Rank: {answer.llmRank}</span>}
                            {answer.sov !== null && <span>SOV: {(answer.sov * 100).toFixed(0)}%</span>}
                            <span>{answer.orderedEntities.length} entities</span>
                            <span>{answer.citations.length} citations</span>
                          </div>
                          {answer.flags.length > 0 && (<div className="flex gap-1 mt-2">
                              {answer.flags.map((flag) => (<span key={flag} className="inline-flex px-2 py-0.5 rounded text-xs font-medium bg-red-100 text-red-700">
                                  {flag}
                                </span>))}
                            </div>)}
                        </div>
                        <ChevronRight className="w-5 h-5 text-gray-400 flex-shrink-0"/>
                      </div>
                    </button>))}
                </div>
              </div>
            </div>)}
        </div>
      </div>

      {/* Answer Preview Drawer */}
      {selectedAnswer && (<AnswerPreview isOpen={true} onClose={() => setSelectedAnswer(null)} answers={[{
                    ...selectedAnswer,
                    surface: data?.run.surface || 'openai',
                    rawResponse: selectedAnswer.rawResponse
                }]}/>)}
    </>);
}
