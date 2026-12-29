import { DEFAULT_TEXT_MODEL, chatOptions } from '@/utils/openai-text'
import OpenAI from 'openai'
import {NextResponse} from 'next/server'
import {z} from 'zod'
import {buildPropertyOnlyResponse, containsContactInfo, detectTourIntent, isPropertyChatInScope, stripMarkdownFormatting} from '@/utils/chat-scope'
import {isHousingSteeringAnswer, isHousingSteeringQuestion, neutralHousingReply, resolveAnswerFairHousingContext} from '@/utils/compliance/fair-housing'
import {BrainError} from '@/utils/community-brain/contracts'
import {brainActor, brainRpc} from '@/utils/community-brain/server'
import {renderPublicCommunityContext, type PublicRead} from '@/utils/community-brain/public-context'
import {safePublicName} from '@/utils/community-brain/public-name'
import {InventoryError} from '@/utils/knowledge/inventory'
import {lumaAnswerPrompt, type AnswerSettings} from '@/utils/lumaleasing/answer-prompt'
import {getPropertyTypeConfig} from '@/utils/property-types'
import {phaseFourDb} from '@/utils/services/phase-four-db'
import {chatLimiter} from '@/utils/services/rate-limiter'
import {createServiceClient} from '@/utils/supabase/admin'
import {requireTeamOrigin, teamBody, teamHeaders as headers} from '@/utils/team/http'

export const runtime='nodejs'

const input=z.object({
  propertyId:z.guid(),
  requestId:z.uuid(),
  question:z.string().trim().min(1).max(1000).refine(s=>!s.includes('\u0000')),
}).strict()

type TestRead = PublicRead & {config:AnswerSettings;publicName:string|null}
const failure=(error:string,status:number)=>NextResponse.json({error},{status,headers})

type PropertyRow={property_type?:string|null;settings?:unknown}
/** The same `properties` row live chat reads. A failed read fails closed (unverified). */
async function readProperty(propertyId:string):Promise<PropertyRow|null>{
  try {
    const {data,error}=await createServiceClient().from('properties').select('property_type, settings').eq('id',propertyId).maybeSingle()
    return error || !data ? null : data as PropertyRow
  } catch { return null }
}
/** Identical inputs to live chat: property type and settings from `properties`, canonical from the rendered context. */
const fairHousingFor=(prop:PropertyRow|null,context:{contextJson:unknown},canonicalPropertyType?:string|null)=>
  resolveAnswerFairHousingContext({propertyType:prop?.property_type ?? canonicalPropertyType,settings:prop?.settings,contextJson:context.contextJson})

// Never call the visitor endpoint. The only writes here are rate and budget
// reservations. A request cannot be submitted to the model twice on retry.
export async function POST(req:Request){
  try {
    requireTeamOrigin(req)
    const parsed=input.safeParse(await teamBody(req,6000))
    if (!parsed.success) return failure('Choose a community and enter a question up to 1,000 characters.',400)
    const {propertyId,question,requestId}=parsed.data
    const actor=await brainActor()
    if (!chatLimiter.check('test-answer:'+actor).allowed) return failure('Please wait a minute before testing again.',429)
    const read=()=>brainRpc<TestRead>('luma_staff_test_context',{
      p_actor_id:actor,p_property_id:propertyId,p_query:question,
    })
    const source=await read()
    if (source.propertyId!==propertyId) return failure('Community access changed. Refresh to try again.',403)
    const reply=(content:string,kind:string)=>NextResponse.json({propertyId,requestId,content,kind},{headers})
    const propertyName=safePublicName(source.publicName) || 'our community'
    if (isHousingSteeringQuestion(question)) return reply(neutralHousingReply,'housing')
    if (!isPropertyChatInScope(question,propertyName)) return reply(buildPropertyOnlyResponse(propertyName),'off_topic')
    if (containsContactInfo(question)) return failure('Remove contact details before testing an answer.',400)
    const context=renderPublicCommunityContext(source,propertyId,question)
    const canonicalPropertyType=(source.canonical.property as {property_type?:string}|undefined)?.property_type
    const prop=await readProperty(propertyId)
    const fairHousingContext=fairHousingFor(prop,context,canonicalPropertyType)
    const prompt=lumaAnswerPrompt({config:source.config,propertyName,
      propertyTypeConfig:getPropertyTypeConfig(prop?.property_type ?? canonicalPropertyType),generatedContext:context,
      leadId:null,wantsTour:detectTourIntent(question),sharedContactInfo:false,inventoryFreshness:context.inventoryFreshness})
    const messages=[
      {role:'system' as const,content:prompt.slice(0,24000)},
      {role:'user' as const,content:question},
    ]
    if (!process.env.OPENAI_API_KEY) return failure('The assistant provider is unavailable. Ask an administrator to review setup.',503)
    const db=phaseFourDb(createServiceClient())
    const now=Date.now()
    const reserve=async(bucket:string,units:number,limit:number,expires:number)=>{
      const result=await db.rpc('reserve_luma_allowance',{p_property_id:propertyId,p_bucket:bucket,
        p_units:units,p_limit:limit,p_expires_at:new Date(now+expires).toISOString()})
      if (result.error || result.data==null) throw new Error('Usage check unavailable')
      return result.data===true
    }
    const allowance=Number(process.env.LUMALEASING_DAILY_TOKEN_ALLOWANCE)
    const limit=Number.isFinite(allowance)&&allowance>0 ? Math.floor(allowance) : 1_000_000
    const minute=Math.floor(now/60000)
    if (!await reserve('test-actor:'+minute+':'+actor,1,20,120000)) return failure('Please wait a minute before testing again.',429)
    if (!await reserve('test-request:'+requestId,1,1,172800000)) return failure('This question is already submitted. Start a new test to try again.',409)
    const budget=Buffer.byteLength(JSON.stringify(messages),'utf8')+1024+400
    if (!await reserve('ai:'+new Date(now).toISOString().slice(0,10),budget,limit,172800000))
      return failure('This community has reached its daily AI usage limit.',429)
    const openai=new OpenAI({apiKey:process.env.OPENAI_API_KEY,timeout:25000,maxRetries:0})
    const response=await openai.chat.completions.create({
      model:DEFAULT_TEXT_MODEL,...chatOptions(DEFAULT_TEXT_MODEL, 400, 0.7),messages,store:false,
    },{signal:req.signal})
    const answer=stripMarkdownFormatting(response.choices[0]?.message?.content || '')
    if (!answer.trim()) return failure('The assistant did not return an answer. Try a new test.',503)
    // Enforce current actor permissions again and withhold stale model output.
    const [fresh,freshProp]=await Promise.all([read(),readProperty(propertyId)])
    if (fresh.propertyId!==propertyId) return failure('Community access changed. Refresh to try again.',403)
    const freshContext=renderPublicCommunityContext(fresh,propertyId,question)
    const freshFairHousingContext=fairHousingFor(freshProp,freshContext,(fresh.canonical.property as {property_type?:string}|undefined)?.property_type)
    if (fresh.publicName!==source.publicName || JSON.stringify(fresh.config)!==JSON.stringify(source.config) ||
        JSON.stringify(freshContext.contextJson)!==JSON.stringify(context.contextJson) ||
        JSON.stringify(freshContext.inventoryFreshness)!==JSON.stringify(context.inventoryFreshness) ||
        JSON.stringify(freshFairHousingContext)!==JSON.stringify(fairHousingContext))
      return failure('Community information changed while answering. Test again using the current facts.',409)
    return isHousingSteeringAnswer(answer,fairHousingContext) ? reply(neutralHousingReply,'housing') : reply(answer,'model')
  } catch(error){
    if (error instanceof InventoryError) return failure(error.message,error.status)
    if (error instanceof BrainError && (error.status===403 || error.status===401))
      return failure('Sign in as a community manager or administrator with permission to generate answers.',error.status)
    if (error instanceof Error && error.message.includes('context limit'))
      return failure('The requested facts or required disclosures are too long to include intact. Review the approved content.',422)
    return failure('The test answer is unavailable. Review community information and try again.',503)
  }
}
