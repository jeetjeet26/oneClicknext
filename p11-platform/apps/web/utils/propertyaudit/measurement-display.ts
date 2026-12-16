import {isBrandedQuery,isDiscoveryQuery,queryRefFromAnswer,type HeadlineAnswer} from './client-headline'

export type MetricBasis = {answers:number; mentions:number; questions:number}
export type MentionBases = {brand:MetricBasis; discovery:MetricBasis; total:number}
export type VisibilityEvidence = {
  basis:MentionBases
  previous:null | {basis:MentionBases; brand:number|null; discovery:number|null; runs:{id:string;date:string|null;surface:string|null}[]}
}

export function mentionBases(answers:(HeadlineAnswer & {run_id?:string|null})[]):MentionBases {
  function count(rows:typeof answers) {
    return {answers:rows.length,mentions:rows.filter(a=>a.presence===true).length,
      questions:new Set(rows.map(a=>(a.run_id || '')+':'+(a.query_id||''))).size}
  }
  return {brand:count(answers.filter(a=>isBrandedQuery(queryRefFromAnswer(a)))),
    discovery:count(answers.filter(a=>isDiscoveryQuery(queryRefFromAnswer(a)))),total:answers.length}
}

export function describeBasis(basis?:MetricBasis) {
  if(!basis?.answers)return 'No measured answers'
  return 'Mentioned in '+basis.mentions+' of '+basis.answers+(basis.answers===1?' answer':' answers')+(basis.questions!==basis.answers?' · '+basis.questions+(basis.questions===1?' model–question pair':' model–question pairs')+', repeats averaged':'')
}

export function auditReadiness(input:{queries:number; repeats:number; models:number}) {
  const {queries,repeats,models}=input
  const count=queries*repeats
  const maximum=queries>0?Math.min(5,Math.floor(300/queries)):0
  const problem=!models?'Choose at least one model.':!queries?'Prepare and activate questions first.':
    !maximum?'Reduce the active set to 300 questions or fewer.':
    !Number.isInteger(repeats)||repeats<1||repeats>maximum?'Choose '+(maximum===1?'1 repeat':'1 to '+maximum+' repeats')+' to stay within 300 measurements per model.':''
  return {count,countAll:count*models,maximum,problem}
}

export function auditNameIssue(name?:string | null) {
  if (!name?.trim() || hasInternalAuditLabel(name)) {
    return 'Approve a public name in Community knowledge before preparing or running an audit.'
  }
  return ''
}

export function hasInternalAuditLabel(value:string) {
  return /\b(?:test|demo|qa)\s*[-:]+\s|\(onboarding qa\)|\[property name\]/i.test(value)
}
