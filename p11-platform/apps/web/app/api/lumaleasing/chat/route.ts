import { DEFAULT_TEXT_MODEL, chatOptions } from '@/utils/openai-text'
import { lumaAnswerPrompt } from '@/utils/lumaleasing/answer-prompt'
import { lumaPublicName } from '@/utils/lumaleasing/identity'
import { isHousingSteeringQuestion, isHousingSteeringAnswer, neutralHousingReply, resolveAnswerFairHousingContext } from '@/utils/compliance/fair-housing'
import {loadPublicChatContext} from '@/utils/community-brain/chat-release'
import { buildPropertyOnlyResponse,containsContactInfo,detectTourIntent,detectTourOffer,isPropertyChatInScope,stripMarkdownFormatting } from '@/utils/chat-scope';
import { getPropertyTypeConfig } from '@/utils/property-types';
import { badRequest,buildCorsHeaders,corsPreflightResponse,rateLimited,serverError } from '@/utils/services/api-helpers';
import { auditLog,getRequestIp } from '@/utils/services/audit-logger';
import { upsertLeadByContact } from '@/utils/services/lead-upsert';
import { budgetedLumaCompletion } from '@/utils/services/luma-ai-budget';
import { groundVisitorContact } from '@/utils/services/luma-contact-grounding';
import { linkLumaVisitorLead,saveLumaMessage,withLumaRequest } from '@/utils/services/luma-requests';
import { chatLimiter,getRateLimitKey,rateLimitHeaders } from '@/utils/services/rate-limiter';
import { createRequestContext } from '@/utils/services/request-context';
import { chatRequestSchema,validateBody } from '@/utils/services/validation';
import { isWidgetSessionExpired } from '@/utils/services/widget-session';
import { createServiceClient } from '@/utils/supabase/admin';
import { NextRequest,NextResponse } from 'next/server';
import OpenAI from 'openai';

// Type for extracted conversation data
interface ExtractedData {
  lead: {
    first_name: string | null;
    last_name: string | null;
    email: string | null;
    phone: string | null;
  } | null;
  tour: {
    requested: boolean;
    date: string | null; // ISO date string
    time: string | null; // HH:MM format
    notes: string | null;
  } | null;
}

type RecentMessageRow = {
  role: string | null
  content: string | null
  created_at: string | null
}

async function incrementSessionMessageCount(
  supabase: ReturnType<typeof createServiceClient>,
  sessionId: string
): Promise<number | null> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const { data: current } = await supabase
      .from('widget_sessions')
      .select('message_count')
      .eq('id', sessionId)
      .single();

    const currentCount = current?.message_count || 0;
    const { data: updated, error } = await supabase
      .from('widget_sessions')
      .update({
        last_activity_at: new Date().toISOString(),
        message_count: currentCount + 1
      })
      .eq('id', sessionId)
      .eq('message_count', currentCount)
      .select('message_count')
      .single();

    if (!error && updated) {
      return updated.message_count as number;
    }
  }

  await supabase
    .from('widget_sessions')
    .update({ last_activity_at: new Date().toISOString() })
    .eq('id', sessionId);
  return null;
}

async function loadTrustedConversationHistory(
  supabase: ReturnType<typeof createServiceClient>,
  conversationId: string
): Promise<RecentMessageRow[]> {
  try {
    const messagesTable = supabase.from('messages') as unknown as {
      select?: (columns: string) => {
        eq: (column: string, value: string) => {
          order: (column: string, options: { ascending: boolean }) => {
            limit: (count: number) => Promise<{ data: unknown[] | null; error: unknown }>
          }
        }
      }
    }
    if (typeof messagesTable.select !== 'function') return []

    const { data, error } = await messagesTable
      .select('role, content, created_at')
      .eq('conversation_id', conversationId)
      .order('created_at', { ascending: false })
      .limit(12)

    if (error || !data) throw new Error('Could not load saved conversation history')
    return (data as RecentMessageRow[])
      .filter(row => (
        (row.role === 'user' || row.role === 'assistant') &&
        typeof row.content === 'string' &&
        row.content.length > 0
      ))
      .slice()
      .reverse()
  } catch (error) {
    throw error
  }
}

// LLM-based extraction of lead info and tour requests from conversation
async function extractAndProcessConversation(
  openai: OpenAI,
  supabase: ReturnType<typeof createServiceClient>,
  messages: Array<{ role: string; content: string }>,
  propertyId: string,
  sessionId: string | null,
  conversationId: string | null,
  existingLeadId: string | null,
  modeRevision: number,
  attribution?: Record<string, string | undefined>,
): Promise<void> {
  // Low-PII trace; conversation content is intentionally excluded.
  console.log('[LumaLeasing] extraction_started', {
    propertyId,
    sessionId,
    conversationId,
    messageCount: messages.length,
  });
  
  // Build conversation text for analysis
  const conversationText = messages
    .map(m => `${m.role.toUpperCase()}: ${m.content}`)
    .join('\n').slice(-6000);
  const visitorText = messages.filter(message => message.role === 'user')
    .map(message => message.content).join('\n').slice(-6000);

  // Extract structured data using LLM
  const extractionPrompt = `Analyze these visitor messages and extract their own contact information and tour booking requests.

VISITOR MESSAGES:
${visitorText}

Extract the following if mentioned by the USER (not the assistant):
1. Lead contact info: first name, last name, email, phone number
2. Tour request: whether they want a tour, preferred date, preferred time, any special notes

IMPORTANT:
- Only extract info explicitly provided by the user
- Do not treat property sales contact details, quoted replies, or questions about someone else's contact information as the visitor's own details
- For dates, convert relative dates (like "tomorrow", "next Monday") to actual dates based on today being ${new Date().toISOString().split('T')[0]}
- For times, use 24-hour format (HH:MM)
- If info is not provided, use null

Respond with ONLY valid JSON in this exact format:
{
  "lead": {
    "first_name": "string or null",
    "last_name": "string or null", 
    "email": "string or null",
    "phone": "string or null"
  },
  "tour": {
    "requested": true/false,
    "date": "YYYY-MM-DD or null",
    "time": "HH:MM or null",
    "notes": "string or null"
  }
}`;

  try {
    const extraction = await budgetedLumaCompletion(openai, supabase, propertyId, {
      model: DEFAULT_TEXT_MODEL,
      messages: [{ role: 'user', content: extractionPrompt }],
      response_format: { type: 'json_object' },
      ...chatOptions(DEFAULT_TEXT_MODEL, 500, 0),
    }, 'extraction', {conversationId,modeRevision});

    const rawJson = extraction.choices[0].message.content;
    if (!rawJson) throw new Error('The retained contact extraction returned no usable result.');

    const data: ExtractedData = JSON.parse(rawJson);
    const contact = groundVisitorContact(data.lead, messages);
    // A model instruction alone cannot prevent copying an assistant's sales
    // referral into a new lead. Require visitor evidence before any write.
    if (data.lead) data.lead = { ...data.lead, ...contact };
    // Avoid logging extracted PII (name/email/phone/notes). Capture only
    // structured presence flags so we keep observability without leaking
    // contact data into shared log sinks.
    console.log('[LumaLeasing] extraction_result', {
      propertyId,
      hasLead: Boolean(data.lead),
      hasEmail: Boolean(data.lead?.email),
      hasPhone: Boolean(data.lead?.phone),
      hasFirstName: Boolean(data.lead?.first_name),
      tourRequested: Boolean(data.tour?.requested),
      hasTourDate: Boolean(data.tour?.date),
      hasTourTime: Boolean(data.tour?.time),
    });

    if (!contact.email && !contact.phone) return;

    // Generate conversation summary for lead notes
    const summaryPrompt = `Summarize this conversation in 2-3 concise sentences for a CRM note. Focus on:
- What the prospect is interested in (unit types, amenities, etc.)
- Their timeline/urgency
- Any specific questions or concerns
- Tour preferences if mentioned

CONVERSATION:
${conversationText}

Write a professional CRM note (no bullet points, just flowing text):`;

    const summaryResponse = await budgetedLumaCompletion(openai, supabase, propertyId, {
      model: DEFAULT_TEXT_MODEL,
      messages: [{ role: 'user', content: summaryPrompt }],
      ...chatOptions(DEFAULT_TEXT_MODEL, 150, 0.3),
    }, 'summary', {conversationId,modeRevision});

    const conversationSummary = summaryResponse.choices[0].message.content?.trim() || null;

    // Process lead info if we found new contact data
    let leadId = existingLeadId;
    const leadData = data.lead;

    if (leadData && (leadData.email || leadData.phone)) {
      const timestamp = new Date().toLocaleString('en-US', {
        month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'
      });
      const leadNotes = conversationSummary
        ? `[${timestamp}] ${conversationSummary}`
        : 'Initial contact via LumaLeasing widget';
      const leadResult = await upsertLeadByContact({
        client: supabase,
        propertyId,
        existingLeadId: leadId,
        email: leadData.email,
        phone: leadData.phone,
        create: {
          first_name: leadData.first_name || '',
          last_name: leadData.last_name || '',
          email: leadData.email || '',
          phone: leadData.phone || '',
          source: 'LumaLeasing Widget',
          ...(attribution && { attribution }),
          status: 'new',
          notes: leadNotes,
        },
        update: {
          ...(leadData.first_name ? { first_name: leadData.first_name } : {}),
          ...(leadData.last_name ? { last_name: leadData.last_name } : {}),
          ...(leadData.email ? { email: leadData.email } : {}),
          ...(leadData.phone ? { phone: leadData.phone } : {}),
          ...(conversationSummary ? { notes: conversationSummary } : {}),
        },
        repeatActivity: {
          description: `Returned via LumaLeasing Chat: ${
            conversationSummary || 'Updated contact information'
          }`,
          metadata: {
            source: 'lumaleasing_chat_extraction',
            conversationSummary,
          },
        },
      });
      leadId = leadResult.leadId;

      if (leadResult.isExisting) {
        console.log('[LumaLeasing] lead_updated', { leadId });
      } else {
        console.log('[LumaLeasing] lead_created', { leadId, propertyId });


      }


    }

    if (leadId && !existingLeadId) {
      await linkLumaVisitorLead(supabase,propertyId,leadId,sessionId,conversationId);
    }

    // Tour intent is shown as a visitor-confirmed scheduling CTA. Extracted
    // relative dates or an inferred default time must not create a reservation.
  } catch (error) {
    console.error('[LumaLeasing] Extraction failed:', error);
    throw error;
  }
}

function extractApiKey(req: NextRequest): string | null {
  const headerKey = req.headers.get('X-API-Key') || req.headers.get('x-api-key');
  const authHeader = req.headers.get('Authorization') || req.headers.get('authorization');
  const authKey = authHeader?.replace(/^Bearer\s+/i, '');
  const urlKey = new URL(req.url).searchParams.get('apiKey') || new URL(req.url).searchParams.get('api_key');

  const raw = headerKey || authKey || urlKey;
  if (!raw) return null;

  const normalized = raw.trim();
  return normalized.length ? normalized : null;
}

// Handle CORS preflight — origin-restricted in production
export async function OPTIONS(req: NextRequest) {
  const origin = req.headers.get('origin')
  return corsPreflightResponse(origin, 'POST, OPTIONS')
}

export async function POST(req: NextRequest) {
  return withLumaRequest(req, 'chat', handlePost)
}

async function handlePost(req: NextRequest) {
  const ctx = createRequestContext(req, '/api/lumaleasing/chat')
  ctx.logStart()
  const origin = req.headers.get('origin')
  const corsHeaders = buildCorsHeaders(origin, 'POST, OPTIONS')
  const responseHeaders = { ...corsHeaders, ...ctx.responseHeaders }

  try {
    // Rate limit — 20 requests/minute per IP (protects OpenAI spend)
    const rlKey = getRateLimitKey(req, 'chat')
    const rl = chatLimiter.check(rlKey)
    if (!rl.allowed) {
      auditLog({ eventType: 'rate_limit_exceeded', ip: getRequestIp(req), resource: 'lumaleasing/chat' })
      ctx.logSuccess(429, { reason: 'rate_limited' })
      return rateLimited({ ...responseHeaders, ...rateLimitHeaders(rl) })
    }

    const apiKey = extractApiKey(req);
    const visitorId = req.headers.get('X-Visitor-ID');

    if (!apiKey) {
      ctx.logSuccess(401, { reason: 'missing_api_key' })
      return NextResponse.json(
        { error: 'API key required' },
        { status: 401, headers: responseHeaders }
      );
    }

    // Validate input with Zod
    const rawBody = await req.json();
    const validation = validateBody(rawBody, chatRequestSchema);
    if (!validation.success) {
      ctx.logSuccess(400, { reason: 'validation_failed' })
      return badRequest(validation.error, responseHeaders);
    }

    const { messages, sessionId, leadInfo, attribution } = validation.data;

    const lastMessage = messages[0]?.content;
    if (!lastMessage) {
      ctx.logSuccess(400, { reason: 'missing_message' })
      return NextResponse.json(
        { error: 'Message required' },
        { status: 400, headers: responseHeaders }
      );
    }

    const supabase = createServiceClient();


    // 1. Validate API key and get config
    const { data: config, error: configError } = await supabase
      .from('lumaleasing_config')
      // Avoid !inner join so an orphaned config row doesn't look like "invalid key"
      .select('*, properties(id, name, address, settings, property_type)')
      .eq('api_key', apiKey)
      .eq('is_active', true)
      .single();

    if (configError || !config) {
      // This is the error users see in WordPress; log details for Vercel runtime logs.
      ctx.logError(401, configError || 'Missing config', {
        operation: 'validate_luma_api_key',
        hasConfig: Boolean(config),
        hasConfigError: Boolean(configError),
      });
      return NextResponse.json(
        { error: 'Invalid or inactive API key' },
        { status: 401, headers: responseHeaders }
      );
    }

    const propertyId = config.property_id;
    if (!propertyId) {
      ctx.logSuccess(404, { reason: 'property_not_found' })
      return NextResponse.json(
        { error: 'Property not found' },
        { status: 404, headers: responseHeaders }
      );
    }
    const propertyName = await lumaPublicName(supabase,propertyId).catch(()=>null) || 'our community';
    const propertyTypeConfig = getPropertyTypeConfig(config.properties?.property_type);

    // 2. Get or create widget session
    let activeSessionId: string | null = sessionId || null;
    let widgetSession: { id?: string; lead_id?: string | null; message_count?: number | null } | null = null;

    if (activeSessionId) {
      const { data: existingSession, error: sessionError } = await supabase
        .from('widget_sessions')
        .select('*')
        .eq('id', activeSessionId)
        .eq('property_id', propertyId)
        .maybeSingle();
      
      if (sessionError) throw sessionError;
      widgetSession = existingSession;

      if (!widgetSession) {
        ctx.logSuccess(404, { reason: 'invalid_session_id', sessionId: activeSessionId, propertyId })
        return NextResponse.json({ error: 'Session not found', code: 'invalid_widget_session' }, { status: 404, headers: responseHeaders });
      }
      if (isWidgetSessionExpired(existingSession!)) {
        return NextResponse.json({ error: 'Session expired', code: 'session_expired' }, { status: 410, headers: responseHeaders });
      }
    }

    if (!widgetSession) {
      // Create new session
      const { data: newSession, error: newSessionError } = await supabase
        .from('widget_sessions')
        .insert({
          property_id: propertyId,
          visitor_id: visitorId || crypto.randomUUID(),
          user_agent: req.headers.get('user-agent'),
          referrer_url: req.headers.get('referer'),
        })
        .select()
        .single();
      
      if (newSessionError || !newSession?.id) throw new Error('Could not confirm the new widget session');
      widgetSession = newSession;
      activeSessionId = newSession?.id || null;
    }

    // 3. Handle lead capture if info provided
    let leadId: string | null = widgetSession?.lead_id ?? null;

    if (leadInfo) {
      const directLeadResult = await upsertLeadByContact({
        client: supabase,
        propertyId,
        existingLeadId: leadId,
        email: leadInfo.email,
        phone: leadInfo.phone,
        create: {
          first_name: leadInfo.first_name || '',
          last_name: leadInfo.last_name || '',
          email: leadInfo.email || '',
          phone: leadInfo.phone || '',
          source: 'LumaLeasing Widget',
          ...(attribution && { attribution }),
          status: 'new',
        },
        update: {
          ...(leadInfo.first_name ? { first_name: leadInfo.first_name } : {}),
          ...(leadInfo.last_name ? { last_name: leadInfo.last_name } : {}),
          ...(leadInfo.email ? { email: leadInfo.email } : {}),
          ...(leadInfo.phone ? { phone: leadInfo.phone } : {}),
        },
        repeatActivity: {
          description: 'Returned via LumaLeasing Chat: Updated contact information',
          metadata: { source: 'lumaleasing_chat' },
        },
      });
      leadId = directLeadResult.leadId;

      if (leadId && activeSessionId) {
        await linkLumaVisitorLead(supabase,propertyId,leadId,activeSessionId,null);
      }
    }

    // 4. Get or create conversation
    let conversationId: string | null = null;
    let trustedHistory: RecentMessageRow[] = [];

    if (widgetSession && activeSessionId) {
      // Check for existing conversation
      const { data: existingConv, error: conversationError } = await supabase
        .from('conversations')
        .select('id, is_human_mode')
        .eq('widget_session_id', activeSessionId)
        .eq('property_id', propertyId)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();

      if (conversationError) throw conversationError;

      if (existingConv) {
        conversationId = existingConv.id;

        // If in human mode, save message but don't generate AI response
        if (existingConv.is_human_mode) {
          await saveLumaMessage(supabase,propertyId,conversationId,'user',lastMessage);

          // Update session activity
          if (activeSessionId) {
            await incrementSessionMessageCount(supabase, activeSessionId);
          }

          ctx.logSuccess(200, {
            conversationId,
            sessionId: activeSessionId,
            humanMode: true,
          })
          return NextResponse.json({
            content: null,
            sessionId: activeSessionId,
            conversationId,
            isHumanMode: true,
            waitingForHuman: true,
          }, { headers: responseHeaders });
        }
      } else {
        // Create new conversation
        const { data: newConv, error: newConversationError } = await supabase
          .from('conversations')
          .insert({
            property_id: propertyId,
            lead_id: leadId,
            widget_session_id: activeSessionId,
            channel: 'widget',
          })
          .select('id')
          .single();

        if (newConversationError || !newConv?.id) throw new Error('Could not confirm the new conversation');
        conversationId = newConv.id;
      }
    }

    if (conversationId) {
      trustedHistory = await loadTrustedConversationHistory(supabase, conversationId)
    }

    // Durable request identities handle retries. Conversation text alone cannot
    // establish that a previous answer still uses current community evidence.
    let modeRevision:number|undefined;
    if (conversationId) {
      const saved=await saveLumaMessage(supabase, propertyId, conversationId, 'user', lastMessage);
      modeRevision=saved.modeRevision;
      if(saved.human)return NextResponse.json({content:null,sessionId:activeSessionId,conversationId,isHumanMode:true,waitingForHuman:true},{headers:responseHeaders});
    }

    const trustedMessages = [
      ...trustedHistory.map(message => ({
        role: message.role as 'user' | 'assistant',
        content: message.content as string,
      })),
      { role: 'user' as const, content: lastMessage },
    ]

    const housingQuestion = isHousingSteeringQuestion(lastMessage);
    if (housingQuestion || !isPropertyChatInScope(lastMessage, propertyName)) {
      const reply = housingQuestion ? neutralHousingReply : buildPropertyOnlyResponse(propertyName);
      if (conversationId) {
        const saved = await saveLumaMessage(supabase, propertyId, conversationId, 'assistant', reply, modeRevision);
        if (saved.human||saved.stale) return NextResponse.json({content:null,sessionId:activeSessionId,conversationId,isHumanMode:saved.human,waitingForHuman:saved.human,responseSuperseded:!!saved.stale},{headers:responseHeaders});
      }

      const messageCount = activeSessionId
        ? await incrementSessionMessageCount(supabase, activeSessionId)
        : widgetSession?.message_count ?? null;
      const shouldPromptLeadCapture = !leadId && config.collect_email && (messageCount ?? widgetSession?.message_count ?? 0) >= 3;

      ctx.logSuccess(200, {
        conversationId,
        sessionId: activeSessionId,
        hasLeadId: !!leadId,
        outOfScope: !housingQuestion,
        housingSuitabilityRedirect: housingQuestion,
      })

      return NextResponse.json({
        content: reply,
        sessionId: activeSessionId,
        conversationId,
        shouldPromptLeadCapture,
        leadCapturePrompt: shouldPromptLeadCapture ? config.lead_capture_prompt : null,
        wantsTour: false,
      }, { headers: responseHeaders });
    }

    const communityRequest={configId:config.id,sessionId:activeSessionId!,query:lastMessage};
    const generatedContext = await loadPublicChatContext(supabase,propertyId,communityRequest).catch(error=>{
      const reason = error instanceof Error && error.message.includes('context limit') ? 'approved_context_too_large' : 'public_context_unavailable';
      ctx.logError(503,new Error(reason),{propertyId,operation:'load_public_context'});
      return null;
    });

    if (!generatedContext) {
      const reply = `I'm still getting ${propertyName}'s property information ready. I can have someone from our team follow up with you about that.`;
      if (conversationId) {
        const saved = await saveLumaMessage(supabase, propertyId, conversationId, 'assistant', reply, modeRevision);
        if (saved.human||saved.stale) return NextResponse.json({content:null,sessionId:activeSessionId,conversationId,isHumanMode:saved.human,waitingForHuman:saved.human,responseSuperseded:!!saved.stale},{headers:responseHeaders});
      }

      const messageCount = activeSessionId
        ? await incrementSessionMessageCount(supabase, activeSessionId)
        : widgetSession?.message_count ?? null;
      const shouldPromptLeadCapture = !leadId && config.collect_email && (messageCount ?? widgetSession?.message_count ?? 0) >= 3;

      ctx.logSuccess(200, {
        conversationId,
        sessionId: activeSessionId,
        hasLeadId: !!leadId,
        missingGeneratedContext: true,
      })

      return NextResponse.json({
        content: reply,
        sessionId: activeSessionId,
        conversationId,
        shouldPromptLeadCapture,
        leadCapturePrompt: shouldPromptLeadCapture ? config.lead_capture_prompt : null,
        wantsTour: false,
      }, { headers: responseHeaders });
    }

    if (generatedContext.servingMode === 'degraded') {
      const reply = `${propertyName}'s latest property details are being reviewed. I can have someone from the team follow up with verified information.`;
      if (conversationId) {
        const saved = await saveLumaMessage(supabase, propertyId, conversationId, 'assistant', reply, modeRevision);
        if (saved.human||saved.stale) return NextResponse.json({content:null,sessionId:activeSessionId,conversationId,isHumanMode:saved.human,waitingForHuman:saved.human,responseSuperseded:!!saved.stale},{headers:responseHeaders});
      }
      const messageCount = activeSessionId
        ? await incrementSessionMessageCount(supabase, activeSessionId)
        : widgetSession?.message_count ?? null;
      ctx.logSuccess(200, {conversationId, sessionId: activeSessionId, degradedContext: true});
      return NextResponse.json({
        content: reply, sessionId: activeSessionId, conversationId,
        shouldPromptLeadCapture: !leadId && config.collect_email && (messageCount ?? 0) >= 3,
        leadCapturePrompt: null, wantsTour: false,
      }, {headers: responseHeaders});
    }

    // 6. Detect intent for tour booking. Affirmative or scheduling follow-ups
    // ("I would love to", "is there availability next week?") count when the
    // assistant's previous message brought up a tour.
    const previousAssistantMessage = [...trustedMessages]
      .slice(0, -1)
      .reverse()
      .find((m: { role: string; content: string }) => m.role === 'assistant')?.content ?? null;
    const wantsTour = detectTourIntent(lastMessage, previousAssistantMessage);

    // Detect contact info in the latest message so the model acknowledges it
    // instead of claiming it cannot accept personal details.
    const sharedContactInfo = containsContactInfo(lastMessage);

    // 7. Build system prompt
    const inventoryFreshness = 'inventoryFreshness' in generatedContext ? generatedContext.inventoryFreshness ?? null : null;
    const systemPrompt = lumaAnswerPrompt({config,propertyName,propertyTypeConfig,generatedContext,leadId,wantsTour,sharedContactInfo,inventoryFreshness});

    if (!conversationId || modeRevision === undefined) throw new Error('Conversation authority could not be confirmed.');
    const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY, timeout: 25000, maxRetries: 0 });

    // 10. Generate AI response
    const completion = await budgetedLumaCompletion(openai, supabase, propertyId, {
      model: DEFAULT_TEXT_MODEL,
      messages: (() => {
        const recent = trustedMessages.slice(-10).map((m: { role: string; content: string }) => ({
          role: m.role as 'user' | 'assistant',
          content: m.content,
        }));
        while (recent.reduce((sum, m) => sum + m.content.length, 0) > 6000 && recent.length > 1) {
          recent.shift();
        }
        return [
        { role: 'system', content: systemPrompt.slice(0, 24000) },
          ...recent,
        ];
      })(),
      ...chatOptions(DEFAULT_TEXT_MODEL, 400, 0.7),
    }, 'answer', {conversationId,modeRevision,assistantContext:generatedContext,communityRequest});

    // Deterministic backstop: the model sometimes ignores the prompt's
    // no-markdown rule, and the widget renders plain text.
    const candidateReply = stripMarkdownFormatting(
      completion.choices[0].message.content || "I'm sorry, I couldn't generate a response. Please try again!"
    );

    // Fail closed: age-qualification language is allowed only for verified 55+ or 62+ metadata.
    // Same derivation as the staff answer tester (admin/test-answer).
    const fairHousingContext = resolveAnswerFairHousingContext({
      propertyType: config.properties?.property_type,
      settings: config.properties?.settings,
      contextJson: generatedContext.contextJson,
    });
    const reply = isHousingSteeringAnswer(candidateReply, fairHousingContext) ? neutralHousingReply : candidateReply;

    // 11. Save AI response
    if (conversationId) {
      const saved = await saveLumaMessage(supabase, propertyId, conversationId, 'assistant', reply, modeRevision);
        if (saved.human||saved.stale) return NextResponse.json({content:null,sessionId:activeSessionId,conversationId,isHumanMode:saved.human,waitingForHuman:saved.human,responseSuperseded:!!saved.stale},{headers:responseHeaders});
    }

    // 12. LLM-based extraction of lead info and tour requests
    // Must await in serverless environment or it may not complete
    let extractionRan = false;
    let extractionError = null;
    const priorCount = widgetSession?.message_count || 0;
    // Run extraction when the widget pre-extracted contact info, when the
    // latest message itself contains contact details, or every 3rd message.
    const extractionDue =
      Boolean(leadInfo?.email || leadInfo?.phone) ||
      sharedContactInfo ||
      ((priorCount + 1) % 3 === 0);
    try {
      if (extractionDue) {
        await extractAndProcessConversation(
          openai,
          supabase,
          trustedMessages,
          propertyId,
          activeSessionId ? activeSessionId : null,
          conversationId,
          leadId,
          modeRevision,
          attribution,
        );
        extractionRan = true;
        console.log('[LumaLeasing] Extraction completed successfully');
      }
    } catch (err) {
      extractionError = err instanceof Error ? err.message : String(err);
      console.error('[LumaLeasing] Extraction error:', err);
    }

    // 13. Update session activity
    let updatedMessageCount = widgetSession?.message_count || 0;
    if (activeSessionId) {
      const incremented = await incrementSessionMessageCount(supabase, activeSessionId);
      if (typeof incremented === 'number') {
        updatedMessageCount = incremented;
      } else {
        updatedMessageCount += 1;
      }
    }

    // 14. Check if we should prompt for lead capture
    const shouldPromptLeadCapture = !leadId && 
      config.collect_email && 
      updatedMessageCount >= 3;

    // 15. Offer a schedule-a-tour button when the visitor showed tour intent
    // or the assistant's reply itself suggests touring. The widget renders a
    // pressable CTA instead of auto-opening the booking calendar.
    const tourCta = Boolean(config.tours_enabled) && (wantsTour || detectTourOffer(reply));

    ctx.logSuccess(200, {
      conversationId,
      sessionId: activeSessionId,
      hasLeadId: !!leadId,
      wantsTour,
      tourCta,
      promptedLeadCapture: shouldPromptLeadCapture,
    })
    return NextResponse.json({
      content: reply,
      sessionId: activeSessionId,
      conversationId,
      shouldPromptLeadCapture,
      leadCapturePrompt: shouldPromptLeadCapture ? config.lead_capture_prompt : null,
      wantsTour,
      tourCta,
      // Debug info only in development
      ...(process.env.NODE_ENV !== 'production' ? {
        _debug: {
          extractionRan,
          extractionError,
          hasLeadId: !!leadId,
        }
      } : {})
    }, { headers: responseHeaders });

  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'luma_allowance_exhausted') {
      ctx.logSuccess(429, { reason: 'ai_allowance_exhausted' });
      return NextResponse.json({ error: error.message, code: 'ai_allowance_exhausted' }, { status: 429, headers: responseHeaders });
    }
    ctx.logError(500, error, { operation: 'lumaleasing_chat' })
    return serverError(error, responseHeaders);
  }
}
