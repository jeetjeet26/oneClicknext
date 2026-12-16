'use client'

import {useEffect,useRef,useState} from 'react'

const examples=['What is your pet policy?','Is parking included?','Is this a good area for families with kids?']
const kinds={model:'AI reply',housing:'Housing suitability redirect',off_topic:'Off-topic redirect'}
type Answer={id:string;question:string;content:string;kind:keyof typeof kinds}

export function LumaAnswerTest({propertyId}:{propertyId:string}){
  const [question,setQuestion]=useState('')
  const [answers,setAnswers]=useState<Answer[]>([])
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const active=useRef<AbortController|null>(null)
  useEffect(()=>()=>active.current?.abort(),[])

  async function ask(){
    const text=question.trim()
    if (!text || active.current) return
    const controller=new AbortController()
    active.current=controller
    setBusy(true)
    setError('')
    try{
      const requestId=crypto.randomUUID()
      const response=await fetch('/api/lumaleasing/admin/test-answer',{
        method:'POST',headers:{'Content-Type':'application/json'},signal:controller.signal,
        body:JSON.stringify({propertyId,requestId,question:text}),
      })
      const result=await response.json()
      if (!response.ok) throw new Error(result.error || 'Could not prepare a test answer.')
      if (result.propertyId!==propertyId||result.requestId!==requestId||!result.content||!Object.hasOwn(kinds,result.kind))
        throw new Error('This answer could not be confirmed for the current community.')
      if (controller.signal.aborted) return
      setAnswers(history=>[{id:requestId,question:text,content:result.content,kind:result.kind},...history].slice(0,10))
      setQuestion('')
    } catch(cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error && !(cause instanceof TypeError) ? cause.message : 'Test unavailable. Try again later.')
    } finally {
      active.current=null
      if (!controller.signal.aborted) setBusy(false)
    }
  }

  return <section id="luma-answer-test" aria-label="Test assistant answers" className="space-y-3 rounded-xl border border-border bg-card p-4 text-sm">
    <h2 className="font-semibold">Test answers with approved public information</h2>
    <p>Each question starts a fresh conversation using saved settings. AI replies use this community’s daily allowance. Tests stay out of the inbox and reports. No leads, bookings or follow-ups are created.</p>
    <div className="flex flex-wrap gap-2">
      {examples.map(q=><button type="button" key={q} disabled={busy} className="rounded-lg border border-border px-3 py-2 text-left hover:bg-muted" onClick={()=>setQuestion(q)}>{q}</button>)}
    </div>
    <form onSubmit={event=>{event.preventDefault();void ask()}} className="space-y-2">
      <label className="block">Visitor question
        <textarea className="mt-1 block w-full rounded-lg border border-border bg-background p-3" rows={2} value={question}
          disabled={busy} required maxLength={1000} onChange={event=>setQuestion(event.target.value)}
          placeholder="Ask a question without personal contact information"/>
      </label>
      <div className="flex flex-wrap gap-3">
        <button className="console-action console-action-primary" disabled={busy||!question.trim()}>{busy?'Preparing answer…':'Ask a test question'}</button>
        {answers.length>0 && <button type="button" className="underline" disabled={busy} onClick={()=>setAnswers([])}>Clear answers</button>}
      </div>
    </form>
    {error&&<p role="alert" className="text-red-700">{error}</p>}
    <ol aria-live="polite" className="space-y-3">
      {answers.map(answer=><li key={answer.id} className="space-y-2 break-words rounded-lg bg-muted p-3">
        <p className="font-medium">{answer.question}</p>
        <p className="whitespace-pre-wrap">{answer.content}</p>
        <span className="text-xs text-muted-foreground">{kinds[answer.kind]}</span>
      </li>)}
    </ol>
  </section>
}
