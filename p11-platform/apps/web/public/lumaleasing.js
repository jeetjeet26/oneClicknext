/**
 * LumaLeasing Widget Loader
 * Embeddable AI leasing assistant for multifamily properties
 * 
 * Usage:
 * <script>
 *   (function(w,d,s,o,f,js,fjs){
 *     w['LumaLeasing']=o;w[o]=w[o]||function(){(w[o].q=w[o].q||[]).push(arguments)};
 *     js=d.createElement(s);fjs=d.getElementsByTagName(s)[0];
 *     js.id=o;js.src=f;js.async=1;fjs.parentNode.insertBefore(js,fjs);
 *   }(window,document,'script','lumaleasing','https://your-domain.com/lumaleasing.js'));
 *   lumaleasing('init', 'YOUR_API_KEY');
 * </script>
 */

(function() {
  'use strict';

  // Configuration
  const WIDGET_VERSION = '1.0.0';
  
  // Resolve the canonical API origin from the loaded embed script. This keeps
  // external sites from accidentally sending API requests to their own host.
  const loaderScript = document.currentScript;
  const loaderOrigin = loaderScript && loaderScript.src
    ? new URL(loaderScript.src, window.location.href).origin
    : '';

  // API_BASE remains overrideable for local demos and controlled proxies.
  function getApiBase() {
    return (window.LUMALEASING_API_BASE || loaderOrigin || window.location.origin).replace(/\/+$/, '');
  }
  
  // State
  let config = null;
  let isOpen = false;
  let messages = [];
  const previewDraft = loaderScript?.dataset?.appearancePreview;
  let sessionId = previewDraft ? null : getStoredSessionId();
  let conversationId = null;
  let leadCaptured = false;
  let leadPromptShown = false;
  let tourBooked = false;
  let teaserVisible = false;
  let teaserSafetyAttached = false;

  // Preserve navigation for legacy SiteForge content while older WordPress
  // artifacts are awaiting their next canonical render.
  function normalizeLegacySiteForgeLinks() {
    document.querySelectorAll('a[href]').forEach(function(link) {
      try {
        const url = new URL(link.getAttribute('href'), window.location.href);
        if (url.origin === window.location.origin && url.pathname === '/schedule-tour') {
          url.pathname = '/schedule-a-tour/';
          link.setAttribute('href', url.pathname + url.search + url.hash);
        }
      } catch (e) {
        // Ignore malformed third-party links.
      }
    });
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', normalizeLegacySiteForgeLinks, { once: true });
  } else {
    normalizeLegacySiteForgeLinks();
  }

  // Teaser dismissal is remembered for the browser session so the bubble
  // doesn't nag on every page view.
  const TEASER_DISMISSED_KEY = 'lumaleasing_teaser_dismissed';
  function isTeaserDismissed() {
    try { return sessionStorage.getItem(TEASER_DISMISSED_KEY) === '1'; } catch (e) { return false; }
  }
  function markTeaserDismissed() {
    try { sessionStorage.setItem(TEASER_DISMISSED_KEY, '1'); } catch (e) { /* storage unavailable */ }
  }
  function teaserWouldObscureAction() {
    const side = config && config.position === 'bottom-left' ? 'left' : 'right';
    const viewportWidth = window.innerWidth || document.documentElement.clientWidth;
    const viewportHeight = window.innerHeight || document.documentElement.clientHeight;
    const protectedZone = {
      left: side === 'left' ? 0 : Math.max(0, viewportWidth - 340),
      right: side === 'left' ? 340 : viewportWidth,
      top: Math.max(0, viewportHeight - 240),
      bottom: viewportHeight
    };
    return Array.from(document.querySelectorAll(
      'form button[type="submit"], form input[type="submit"], [data-siteforge-conversion-action]'
    )).some(function(action) {
      const rect = action.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 &&
        rect.left < protectedZone.right && rect.right > protectedZone.left &&
        rect.top < protectedZone.bottom && rect.bottom > protectedZone.top;
    });
  }
  function enforceTeaserSafety() {
    if (teaserVisible && teaserWouldObscureAction()) {
      teaserVisible = false;
      renderWidget();
    }
  }

  // Remember whether the chat window is open so it stays open when the
  // visitor navigates between pages during the session.
  const CHAT_OPEN_KEY = 'lumaleasing_chat_open';
  function isChatOpenStored() {
    try { return sessionStorage.getItem(CHAT_OPEN_KEY) === '1'; } catch (e) { return false; }
  }
  function storeChatOpen(open) {
    try {
      if (open) {
        sessionStorage.setItem(CHAT_OPEN_KEY, '1');
      } else {
        sessionStorage.removeItem(CHAT_OPEN_KEY);
      }
    } catch (e) { /* storage unavailable */ }
  }
  let leadInfo = { firstName: '', lastName: '', email: '', phone: '' };
  let pendingQuestion = '';
  let questionError = '';
  let isTyping = false;
  let visitorId = previewDraft ? null : getVisitorId();
  let isHumanMode = false;
  let historyPollTimer = null;
  let serverHistorySignature = '';
  let historyPollInFlight = false;
  let historyRevision = 0;
  let retainedHistory = [];
  let earlierCursor = null;
  let earlierBusy = false;
  let earlierError = '';

  const HISTORY_POLL_INTERVAL_MS = 6000;
  
  // Calendar state
  let widgetMode = 'chat'; // 'chat' | 'calendar' | 'confirmation'
  let calendarData = null;
  let tourAvailabilityLoading = false;
  let selectedDate = null;
  let selectedTime = null;
  let calendarViewDate = null;

  // Get or create visitor ID
  function getVisitorId() {
    const key = 'lumaleasing_visitor_id';
    let id = localStorage.getItem(key);
    if (!id) {
      id = 'v_' + Date.now() + '_' + Math.random().toString(36).slice(2, 11);
      localStorage.setItem(key, id);
    }
    return id;
  }

  function getStoredSessionId() {
    try {
      return localStorage.getItem('lumaleasing_session_id');
    } catch (e) {
      return null;
    }
  }

  function setStoredSessionId(id) {
    sessionId = id || null;
    try {
      if (id) localStorage.setItem('lumaleasing_session_id', id);
      else localStorage.removeItem('lumaleasing_session_id');
    } catch (e) {
      // Ignore storage errors; widget can still function in-memory.
    }
  }

  // Capture queued commands from the bootstrap stub before replacing it below.
  const queuedCommands = (window.lumaleasing && window.lumaleasing.q) || [];

  // Process queued commands
  function processQueue() {
    const queue = queuedCommands || [];
    queue.forEach(function(args) {
      handleCommand.apply(null, args);
    });
  }

  // Handle commands
  function handleCommand(command, arg1, arg2) {
    switch (command) {
      case 'init':
        initWidget(arg1, arg2);
        break;
      case 'open':
        openWidget();
        break;
      case 'close':
        closeWidget();
        break;
      case 'destroy':
        destroyWidget();
        break;
      case 'reset':
        resetChat();
        break;
    }
  }

  // Retain the first tagged visit for this property during this browser tab.
  function campaignAttribution() {
    const key = 'luma_campaign_' + config.apiKey;
    try {
      const consent = window.SiteForgeConsent?.state?.();
      if ((window.SiteForgeConsent || window.oneClickAnalytics?.consentMode === 'required') &&
          consent !== 'granted' && consent !== 'not_required') {
        try { sessionStorage.removeItem(key); } catch { /* Storage unavailable. */ }
        return undefined;
      }
    } catch { return undefined; }
    try {
      const stored = sessionStorage.getItem(key);
      if (stored) return JSON.parse(stored);
    } catch { /* Storage is optional on embedded sites. */ }
    const params = new URL(window.location.href).searchParams;
    const tags = {};
    for (const field of ['source', 'medium', 'campaign', 'term', 'content']) {
      const value = params.get('utm_' + field)?.trim().slice(0, 200);
      if (value) tags[field] = value;
    }
    if (!Object.keys(tags).length) return undefined;
    try { sessionStorage.setItem(key, JSON.stringify(tags)); } catch { /* Keep current page tags. */ }
    return tags;
  }

  document.addEventListener('siteforge:consent-changed', function() { if (config?.apiKey) campaignAttribution(); });

  // Initialize widget
  async function initWidget(apiKey, options) {
    if (!apiKey) {
      console.error('LumaLeasing: API key required');
      return;
    }

    options = options || {};

    try {
      const response = await fetch(getApiBase() + '/api/lumaleasing/config', {
        headers: { 'X-API-Key': apiKey }
      });

      if (!response.ok) {
        throw new Error('Failed to load widget configuration');
      }

      const data = await response.json();
      config = data.config;
      config.apiKey = apiKey;
      campaignAttribution();
      config.position = options.position || 'bottom-right';

      // Add welcome message
      messages = [{
        id: 'welcome',
        role: 'assistant',
        content: config.welcomeMessage,
        timestamp: new Date()
      }];

      // Inject styles
      injectStyles();

      // Render widget
      renderWidget();

      // Restore the transcript for a returning visitor (fire-and-forget so
      // the launcher renders immediately; re-renders once history arrives).
      restoreSession();

      // Reopen the chat window if the visitor navigated here mid-chat.
      if (isChatOpenStored()) {
        openWidget();
      }

      // Global Esc-to-close keyboard handler.
      attachGlobalKeyHandler();
      if (!teaserSafetyAttached) {
        teaserSafetyAttached = true;
        window.addEventListener('scroll', enforceTeaserSafety, { passive: true });
        window.addEventListener('resize', enforceTeaserSafety);
        document.addEventListener('focusin', enforceTeaserSafety);
      }

      // After the configured delay, show a small teaser bubble next to the
      // launcher inviting the visitor to chat, instead of auto-opening the
      // full chat window.
      if (config.autoPopupDelay > 0) {
        setTimeout(function() {
          if (!isOpen && !isTeaserDismissed() && !teaserWouldObscureAction()) {
            teaserVisible = true;
            renderWidget();
          }
        }, config.autoPopupDelay * 1000);
      }

    } catch (error) {
      console.error('LumaLeasing init error:', error);
      injectStyles();
      renderError('Chat is temporarily unavailable. Please refresh or contact us directly.');
    }
  }

  // Render a minimal launcher in error mode so the visitor never sees an empty corner.
  function renderError(message) {
    const existing = document.getElementById('lumaleasing-widget');
    if (existing) existing.remove();

    const container = document.createElement('div');
    container.id = 'lumaleasing-widget';
    container.className = 'll-widget bottom-right';
    container.innerHTML = `
      <div role="status" aria-live="polite" style="
        background: #fff;
        color: #1f2937;
        padding: 12px 16px;
        border-radius: 12px;
        box-shadow: 0 4px 12px rgba(0,0,0,0.15);
        max-width: 280px;
        font-size: 13px;
        line-height: 1.4;
      ">
        ${escapeHtml(message)}
      </div>
    `;
    document.body.appendChild(container);
  }

  let globalKeyHandlerAttached = false;
  function attachGlobalKeyHandler() {
    if (globalKeyHandlerAttached) return;
    globalKeyHandlerAttached = true;
    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && isOpen) {
        closeWidget();
      }
    });
  }

  // Inject CSS styles
  function injectStyles() {
    if (document.getElementById('lumaleasing-styles')) return;

    const styles = document.createElement('style');
    styles.id = 'lumaleasing-styles';
    styles.textContent = `
      .ll-widget * {
        box-sizing: border-box;
        font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Oxygen, Ubuntu, sans-serif;
      }
      .ll-widget {
        position: fixed;
        z-index: 999999;
        display: flex;
        flex-direction: column;
        gap: 12px;
      }
      .ll-widget.bottom-right { right: 16px; bottom: 16px; align-items: flex-end; }
      .ll-widget.bottom-left { left: 16px; bottom: 16px; align-items: flex-start; }

      .ll-teaser {
        position: relative;
        max-width: 300px;
        animation: ll-teaser-in 0.25s ease-out;
      }
      @keyframes ll-teaser-in {
        from { opacity: 0; transform: translateY(8px); }
        to { opacity: 1; transform: translateY(0); }
      }
      .ll-teaser-body {
        display: flex;
        align-items: center;
        gap: 12px;
        background: white;
        border-radius: 16px;
        padding: 14px 18px;
        box-shadow: 0 4px 16px rgba(0,0,0,0.15);
        cursor: pointer;
      }
      .ll-teaser-body:hover {
        box-shadow: 0 6px 20px rgba(0,0,0,0.2);
      }
      /* Tail pointing toward the launcher */
      .ll-widget.bottom-right .ll-teaser-body::after,
      .ll-widget.bottom-left .ll-teaser-body::after {
        content: '';
        position: absolute;
        bottom: -7px;
        width: 14px;
        height: 14px;
        background: white;
        transform: rotate(45deg);
      }
      .ll-widget.bottom-right .ll-teaser-body::after { right: 22px; }
      .ll-widget.bottom-left .ll-teaser-body::after { left: 22px; }
      .ll-teaser-avatar {
        width: 44px;
        height: 44px;
        border-radius: 50%;
        object-fit: cover;
        flex-shrink: 0;
      }
      .ll-teaser-avatar-icon {
        display: flex;
        align-items: center;
        justify-content: center;
      }
      .ll-teaser-avatar-icon svg {
        width: 22px;
        height: 22px;
      }
      .ll-teaser-text {
        font-size: 14px;
        line-height: 1.4;
        color: #1f2937;
      }
      .ll-teaser-close {
        position: absolute;
        top: -8px;
        right: -8px;
        width: 22px;
        height: 22px;
        border: none;
        border-radius: 50%;
        background: #4b5563;
        cursor: pointer;
        display: flex;
        align-items: center;
        justify-content: center;
        box-shadow: 0 1px 4px rgba(0,0,0,0.2);
        z-index: 1;
      }
      .ll-teaser-close svg {
        width: 12px;
        height: 12px;
        fill: white;
      }
      .ll-teaser-close:hover {
        background: #1f2937;
      }
      
      .ll-button {
        width: 56px;
        height: 56px;
        border-radius: 50%;
        border: none;
        cursor: pointer;
        display: flex;
        align-items: center;
        justify-content: center;
        box-shadow: 0 4px 12px rgba(0,0,0,0.15);
        transition: transform 0.2s, box-shadow 0.2s;
      }
      .ll-button:hover {
        transform: scale(1.05);
        box-shadow: 0 6px 16px rgba(0,0,0,0.2);
      }
      .ll-button svg {
        width: 24px;
        height: 24px;
        fill: white;
      }
      .ll-window {
        width: min(380px, calc(100vw - 32px));
        height: 600px;
        max-height: calc(100vh - 100px);
        background: white;
        border-radius: 16px;
        box-shadow: 0 8px 32px rgba(0,0,0,0.15);
        display: flex;
        flex-direction: column;
        overflow: hidden;
      }
      
      .ll-header {
        padding: 16px;
        color: white;
        display: flex;
        align-items: center;
        justify-content: space-between;
      }
      .ll-header-info {
        display: flex;
        align-items: center;
        gap: 12px;
      }
      .ll-avatar {
        width: 40px;
        height: 40px;
        border-radius: 50%;
        background: rgba(255,255,255,0.2);
        display: flex;
        align-items: center;
        justify-content: center;
      }
      .ll-avatar.ll-avatar-logo {
        background: transparent;
        border-radius: 0;
      }
      .ll-avatar svg {
        width: 20px;
        height: 20px;
        fill: white;
      }
      .ll-name {
        font-weight: 600;
        font-size: 16px;
      }
      .ll-status-text {
        font-size: 12px;
        opacity: 0.8;
        display: flex;
        align-items: center;
        gap: 4px;
      }
      .ll-close {
        background: rgba(255,255,255,0.2);
        border: none;
        width: 32px;
        height: 32px;
        border-radius: 50%;
        cursor: pointer;
        display: flex;
        align-items: center;
        justify-content: center;
        transition: background 0.2s;
      }
      .ll-close:hover {
        background: rgba(255,255,255,0.3);
      }
      .ll-close svg {
        width: 20px;
        height: 20px;
        fill: white;
      }
      
      .ll-messages {
        flex: 1;
        overflow-y: auto;
        padding: 16px;
        background: #f9fafb;
      }
      .ll-message {
        display: flex;
        margin-bottom: 12px;
      }
      .ll-message.user {
        justify-content: flex-end;
      }
      .ll-message-avatar {
        width: 32px;
        height: 32px;
        border-radius: 50%;
        display: flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
        margin: 0 8px;
      }
      .ll-message.user .ll-message-avatar {
        background: #e5e7eb;
        order: 1;
      }
      .ll-message.assistant .ll-message-avatar {
        color: white;
      }
      .ll-message-avatar svg {
        width: 16px;
        height: 16px;
      }
      .ll-avatar-photo {
        width: 100%;
        height: 100%;
        border-radius: 50%;
        object-fit: cover;
      }
      .ll-message-bubble {
        max-width: 80%;
        padding: 12px 16px;
        border-radius: 16px;
        font-size: 14px;
        line-height: 1.4;
      }
      .ll-message.user .ll-message-bubble {
        background: white;
        color: #1f2937;
        border-bottom-right-radius: 4px;
        box-shadow: 0 1px 2px rgba(0,0,0,0.05);
      }
      /* Muted, WCAG-compliant assistant bubble. Brand colors stay in the
         header; dark text on light gray keeps replies readable (>12:1). */
      .ll-message.assistant .ll-message-bubble {
        background: #eef1f4;
        color: #1f2937;
        border-bottom-left-radius: 4px;
        box-shadow: 0 1px 2px rgba(0,0,0,0.05);
      }
      .ll-message-time {
        font-size: 10px;
        margin-top: 4px;
        text-align: right;
        opacity: 0.7;
      }
      
      .ll-typing {
        display: flex;
        align-items: center;
        gap: 4px;
        padding: 12px 16px;
        background: white;
        border-radius: 16px;
        border-bottom-left-radius: 4px;
        width: fit-content;
        box-shadow: 0 1px 2px rgba(0,0,0,0.05);
      }
      .ll-typing-dot {
        width: 8px;
        height: 8px;
        background: #9ca3af;
        border-radius: 50%;
        animation: ll-bounce 1.4s infinite;
      }
      .ll-typing-dot:nth-child(2) { animation-delay: 0.15s; }
      .ll-typing-dot:nth-child(3) { animation-delay: 0.3s; }
      @keyframes ll-bounce {
        0%, 60%, 100% { transform: translateY(0); }
        30% { transform: translateY(-4px); }
      }
      
      .ll-input-area {
        padding: 16px;
        background: white;
        border-top: 1px solid #e5e7eb;
      }
      .ll-input-row {
        display: flex;
        gap: 8px;
      }
      .ll-input {
        flex: 1;
        padding: 12px 16px;
        border: 1px solid #e5e7eb;
        border-radius: 24px;
        font-size: 14px;
        outline: none;
        transition: border-color 0.2s;
      }
      .ll-input:focus {
        border-color: #9ca3af;
      }
      .ll-send {
        width: 44px;
        height: 44px;
        border-radius: 50%;
        border: none;
        cursor: pointer;
        display: flex;
        align-items: center;
        justify-content: center;
        transition: opacity 0.2s;
      }
      .ll-send:disabled {
        opacity: 0.5;
        cursor: not-allowed;
      }
      .ll-send svg {
        width: 18px;
        height: 18px;
        fill: white;
      }
      .ll-powered {
        text-align: center;
        font-size: 10px;
        color: #9ca3af;
        margin-top: 8px;
      }
      
      .ll-system {
        display: flex;
        justify-content: center;
        margin-bottom: 12px;
      }
      .ll-system-bubble {
        background: white;
        padding: 8px 16px;
        border-radius: 20px;
        font-size: 12px;
        color: #6b7280;
        box-shadow: 0 1px 2px rgba(0,0,0,0.05);
        display: flex;
        align-items: center;
        gap: 8px;
      }
      .ll-tour-cta {
        border: none;
        background: #1f2937;
        color: white;
        font-size: 12px;
        font-weight: 600;
        padding: 6px 12px;
        border-radius: 16px;
        cursor: pointer;
        white-space: nowrap;
        transition: opacity 0.15s ease;
      }
      .ll-tour-cta:hover {
        opacity: 0.85;
      }
      .ll-message-bubble .ll-link {
        color: inherit;
        font-weight: 600;
        text-decoration: underline;
        word-break: break-all;
      }
      
      /* Calendar Styles */
      .ll-calendar-content {
        flex: 1;
        overflow-y: auto;
        padding: 20px;
        background: #f9fafb;
      }
      .ll-calendar-header {
        text-align: center;
        margin-bottom: 20px;
      }
      .ll-calendar-header h3 {
        margin: 0 0 8px;
        font-size: 20px;
        font-weight: 600;
        color: #111827;
      }
      .ll-calendar-subtitle {
        margin: 0;
        font-size: 14px;
        color: #6b7280;
      }
      .ll-calendar-weekdays {
        display: grid;
        grid-template-columns: repeat(7, 1fr);
        gap: 4px;
        margin-bottom: 8px;
      }
      .ll-calendar-weekday {
        text-align: center;
        font-size: 12px;
        font-weight: 600;
        color: #6b7280;
        padding: 8px 0;
      }
      .ll-calendar-grid {
        display: grid;
        grid-template-columns: repeat(7, 1fr);
        gap: 4px;
      }
      .ll-calendar-day {
        aspect-ratio: 1;
        display: flex;
        align-items: center;
        justify-content: center;
        border-radius: 8px;
        font-size: 14px;
        font-weight: 500;
        transition: all 0.2s;
      }
      .ll-calendar-day-empty {
        background: transparent;
      }
      .ll-calendar-day-past {
        color: #d1d5db;
        background: #fafafa;
      }
      .ll-calendar-day-unavailable {
        color: #9ca3af;
        background: #f3f4f6;
      }
      .ll-calendar-day-available {
        color: #111827;
        background: white;
        cursor: pointer;
        border: 2px solid #e5e7eb;
      }
      .ll-calendar-day-available:hover {
        border-color: currentColor;
        transform: scale(1.05);
        box-shadow: 0 2px 8px rgba(0,0,0,0.1);
      }
      .ll-calendar-day-today {
        border-color: #6366f1;
        font-weight: 600;
      }
      .ll-time-slots {
        display: grid;
        grid-template-columns: repeat(2, 1fr);
        gap: 8px;
        margin-bottom: 20px;
      }
      .ll-time-slot {
        padding: 12px 16px;
        background: white;
        border: 2px solid #e5e7eb;
        border-radius: 8px;
        font-size: 14px;
        font-weight: 500;
        cursor: pointer;
        transition: all 0.2s;
      }
      .ll-time-slot:hover {
        border-color: currentColor;
        transform: translateY(-2px);
        box-shadow: 0 4px 12px rgba(0,0,0,0.1);
      }
      .ll-calendar-footer {
        margin-top: 16px;
        display: flex;
        justify-content: center;
      }
      .ll-button-secondary {
        padding: 10px 20px;
        background: white;
        border: 2px solid #e5e7eb;
        border-radius: 8px;
        font-size: 14px;
        font-weight: 500;
        cursor: pointer;
        transition: all 0.2s;
      }
      .ll-button-secondary:hover {
        border-color: #9ca3af;
        background: #f9fafb;
      }
      .ll-button-primary {
        padding: 12px 24px;
        background: #6366f1;
        border: none;
        border-radius: 8px;
        color: white;
        font-size: 14px;
        font-weight: 600;
        cursor: pointer;
        transition: all 0.2s;
      }
      .ll-button-primary:hover {
        opacity: 0.9;
        transform: translateY(-1px);
      }
      .ll-button-primary:disabled {
        opacity: 0.5;
        cursor: not-allowed;
        transform: none;
      }
      .ll-confirmation-summary {
        text-align: center;
        padding: 24px;
        background: white;
        border-radius: 12px;
        margin-bottom: 24px;
      }
      .ll-confirmation-icon {
        width: 64px;
        height: 64px;
        margin: 0 auto 16px;
        border-radius: 50%;
        display: flex;
        align-items: center;
        justify-content: center;
        font-size: 32px;
      }
      .ll-confirmation-summary h3 {
        margin: 0 0 8px;
        font-size: 18px;
        font-weight: 600;
        color: #111827;
      }
      .ll-confirmation-time {
        margin: 0;
        font-size: 16px;
        color: #6b7280;
      }
      .ll-booking-form {
        background: white;
        padding: 20px;
        border-radius: 12px;
      }
      .ll-form-group {
        margin-bottom: 16px;
      }
      .ll-form-group label {
        display: block;
        margin-bottom: 6px;
        font-size: 13px;
        font-weight: 500;
        color: #374151;
      }
      .ll-form-group input,
      .ll-form-group textarea {
        width: 100%;
        padding: 10px 12px;
        border: 1px solid #d1d5db;
        border-radius: 6px;
        font-size: 14px;
        font-family: inherit;
        transition: border-color 0.2s;
      }
      .ll-form-group input:focus,
      .ll-form-group textarea:focus {
        outline: none;
        border-color: #6366f1;
      }
      .ll-form-actions {
        display: flex;
        gap: 12px;
        margin-top: 20px;
      }
      .ll-form-actions button {
        flex: 1;
      }
      .ll-error-message {
        text-align: center;
        padding: 40px 20px;
      }
      .ll-error-message p {
        margin: 16px 0 24px;
        color: #6b7280;
        line-height: 1.5;
      }
    `;
    document.head.appendChild(styles);
  }

  // Render widget
  function renderWidget() {
    if (!config) return;

    // Remove existing widget
    const existing = document.getElementById('lumaleasing-widget');
    if (existing) existing.remove();

    // Create container
    const container = document.createElement('div');
    container.id = 'lumaleasing-widget';
    container.className = 'll-widget ' + config.position;

    if (isOpen) {
      if (widgetMode === 'calendar' && calendarData) {
        container.innerHTML = renderCalendar();
      } else if (widgetMode === 'confirmation') {
        container.innerHTML = renderConfirmation();
      } else {
        container.innerHTML = renderWindow();
      }
    } else {
      container.innerHTML = renderButton();
    }

    document.body.appendChild(container);

    // Attach event listeners
    attachEventListeners();
  }

  // Render the teaser bubble shown next to the launcher after the configured
  // delay. Clicking it opens the chat; the X dismisses it for the session.
  function renderTeaser() {
    const teaserPhoto = config.agentAvatarUrl || config.logoUrl;
    const avatar = teaserPhoto
      ? `<img src="${teaserPhoto}" alt="" class="ll-teaser-avatar">`
      : `<div class="ll-teaser-avatar ll-teaser-avatar-icon" style="background: ${config.primaryColor}">
           <svg viewBox="0 0 24 24" fill="white" aria-hidden="true" focusable="false"><path d="M12 2a2 2 0 012 2c0 .74-.4 1.39-1 1.73V7h1a7 7 0 017 7h1a1 1 0 011 1v3a1 1 0 01-1 1h-1v1a2 2 0 01-2 2H5a2 2 0 01-2-2v-1H2a1 1 0 01-1-1v-3a1 1 0 011-1h1a7 7 0 017-7h1V5.73c-.6-.34-1-.99-1-1.73a2 2 0 012-2M7.5 13A2.5 2.5 0 005 15.5 2.5 2.5 0 007.5 18a2.5 2.5 0 002.5-2.5A2.5 2.5 0 007.5 13m9 0a2.5 2.5 0 00-2.5 2.5 2.5 2.5 0 002.5 2.5 2.5 2.5 0 002.5-2.5 2.5 2.5 0 00-2.5-2.5z"/></svg>
         </div>`;
    const teaserText = config.welcomeMessage || 'Hi there, have a question? Chat with us here.';
    return `
      <div class="ll-teaser">
        <button class="ll-teaser-close" onclick="lumaleasing_dismissTeaser(event)" aria-label="Dismiss chat invitation">
          <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg>
        </button>
        <div
          class="ll-teaser-body"
          role="button"
          tabindex="0"
          aria-label="Open ${escapeHtml(config.widgetName || 'leasing')} chat"
          onclick="lumaleasing('open')"
          onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();lumaleasing('open');}"
        >
          ${avatar}
          <div class="ll-teaser-text">${escapeHtml(teaserText)}</div>
        </div>
      </div>
    `;
  }

  // Render button
  function renderButton() {
    const label = `Open ${config.widgetName || 'leasing'} chat`;
    return `
      ${teaserVisible ? renderTeaser() : ''}
      <button
        class="ll-button"
        style="background: ${config.primaryColor}"
        onclick="lumaleasing('open')"
        aria-label="${escapeHtml(label)}"
        aria-haspopup="dialog"
      >
        <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 3c5.5 0 10 3.58 10 8s-4.5 8-10 8c-1.24 0-2.43-.18-3.53-.5C5.55 21 2 21 2 21c2.33-2.33 2.7-3.9 2.75-4.5C3.05 15.07 2 13.13 2 11c0-4.42 4.5-8 10-8z"/></svg>
      </button>
    `;
  }

  // Render chat window
  function renderWindow() {
    const gradient = `linear-gradient(135deg, ${config.primaryColor}, ${config.secondaryColor})`;
    
    let messagesHtml = messages.map(function(msg) {
      if (msg.role === 'system') {
        const ctaButton = msg.tourCta
          ? `<button class="ll-tour-cta" onclick="lumaleasing_scheduleTour()">📅 Schedule a tour</button>`
          : '';
        return `
          <div class="ll-system">
            <div class="ll-system-bubble">${escapeHtml(msg.content)}${ctaButton}</div>
          </div>
        `;
      }
      
      const time = new Date(msg.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      // Assistant avatar: real photo when configured, otherwise bot icon on
      // the brand color.
      const usePhoto = msg.role === 'assistant' && config.agentAvatarUrl;
      const avatarBg = msg.role === 'assistant' && !usePhoto ? `background: ${config.primaryColor}` : '';
      const icon = usePhoto
        ? `<img src="${config.agentAvatarUrl}" alt="" class="ll-avatar-photo">`
        : msg.role === 'assistant'
          ? '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2a2 2 0 012 2c0 .74-.4 1.39-1 1.73V7h1a7 7 0 017 7h1a1 1 0 011 1v3a1 1 0 01-1 1h-1v1a2 2 0 01-2 2H5a2 2 0 01-2-2v-1H2a1 1 0 01-1-1v-3a1 1 0 011-1h1a7 7 0 017-7h1V5.73c-.6-.34-1-.99-1-1.73a2 2 0 012-2M7.5 13A2.5 2.5 0 005 15.5 2.5 2.5 0 007.5 18a2.5 2.5 0 002.5-2.5A2.5 2.5 0 007.5 13m9 0a2.5 2.5 0 00-2.5 2.5 2.5 2.5 0 002.5 2.5 2.5 2.5 0 002.5-2.5 2.5 2.5 0 00-2.5-2.5z"/></svg>'
          : '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 4a4 4 0 014 4 4 4 0 01-4 4 4 4 0 01-4-4 4 4 0 014-4m0 10c4.42 0 8 1.79 8 4v2H4v-2c0-2.21 3.58-4 8-4z"/></svg>';
      
      return `
        <div class="ll-message ${msg.role}">
          <div class="ll-message-avatar" style="${avatarBg}">${icon}</div>
          <div class="ll-message-bubble">
            ${renderMessageContent(msg.content)}
            <div class="ll-message-time">${time}</div>
          </div>
        </div>
      `;
    }).join('');

    if (pendingQuestion) {
      messagesHtml += '<div class="ll-message user"><div class="ll-message-bubble">' + escapeHtml(pendingQuestion) + '<br><small>Waiting for email</small></div></div>';
      messagesHtml += '<div class="ll-system"><div class="ll-system-bubble">' + escapeHtml(config.leadCapturePrompt || 'Enter your email to send this question.') + ' Email required.</div></div>';
      if (questionError) messagesHtml += '<p role="alert">' + escapeHtml(questionError) + '</p>';
    }
    if (isTyping) {
      messagesHtml += `
        <div class="ll-message assistant">
          <div class="ll-message-avatar" style="${config.agentAvatarUrl ? '' : `background: ${config.primaryColor}`}">
            ${config.agentAvatarUrl
              ? `<img src="${config.agentAvatarUrl}" alt="" class="ll-avatar-photo">`
              : '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2a2 2 0 012 2c0 .74-.4 1.39-1 1.73V7h1a7 7 0 017 7h1a1 1 0 011 1v3a1 1 0 01-1 1h-1v1a2 2 0 01-2 2H5a2 2 0 01-2-2v-1H2a1 1 0 01-1-1v-3a1 1 0 011-1h1a7 7 0 017-7h1V5.73c-.6-.34-1-.99-1-1.73a2 2 0 012-2M7.5 13A2.5 2.5 0 005 15.5 2.5 2.5 0 007.5 18a2.5 2.5 0 002.5-2.5A2.5 2.5 0 007.5 13m9 0a2.5 2.5 0 00-2.5 2.5 2.5 2.5 0 002.5 2.5 2.5 2.5 0 002.5-2.5 2.5 2.5 0 00-2.5-2.5z"/></svg>'}
          </div>
          <div class="ll-typing">
            <div class="ll-typing-dot"></div>
            <div class="ll-typing-dot"></div>
            <div class="ll-typing-dot"></div>
          </div>
        </div>
      `;
    }

    return `
      <div
        class="ll-window"
        role="dialog"
        aria-modal="false"
        aria-labelledby="ll-dialog-title"
      >
        <div class="ll-header" style="background: ${gradient}">
          <div class="ll-header-info">
            <div class="ll-avatar${config.logoUrl ? ' ll-avatar-logo' : ''}">
              ${config.logoUrl
                ? `<img src="${config.logoUrl}" alt="" style="width:100%;height:100%;object-fit:contain">`
                : '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 2L2 7l10 5 10-5-10-5zM2 17l10 5 10-5M2 12l10 5 10-5"/></svg>'}
            </div>
            <div>
              <div class="ll-name" id="ll-dialog-title">${escapeHtml(config.widgetName)}</div>
            </div>
          </div>
          <button type="button" id="ll-close-chat" class="ll-close" aria-label="${previewDraft?'Restart simulation':'Close chat'}">
            <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg>
          </button>
        </div>
        <div
          class="ll-messages"
          id="ll-messages"
          role="log"
          aria-live="polite"
          aria-relevant="additions"
        >${earlierCursor ? '<button type="button" id="ll-earlier" style="margin:8px;padding:8px" '+(earlierBusy?'disabled':'')+'>'+(earlierBusy?'Loading earlier messages…':'Load earlier messages')+'</button>' : ''}${earlierError ? '<p role="alert">'+escapeHtml(earlierError)+'</p>' : ''}${messagesHtml}</div>
        <div class="ll-input-area">
          <div class="ll-input-row">
            <input type="text" class="ll-input" id="ll-input" aria-label="${pendingQuestion ? 'Email required to send question' : 'Message to the leasing assistant'}" placeholder="${pendingQuestion ? 'Email address (required)' : 'Type a message...'}" ${pendingQuestion ? 'inputmode="email" autocomplete="email"' : ''} ${isTyping ? 'disabled' : ''}>
            <button class="ll-send" id="ll-send" aria-label="Send message" style="background: ${config.primaryColor}" ${isTyping ? 'disabled' : ''}>
              <svg viewBox="0 0 24 24"><path d="M2.01 21L23 12 2.01 3 2 10l15 2-15 2z"/></svg>
            </button>
          </div>
          ${pendingQuestion ? '<button type="button" id="ll-edit-question" style="padding:8px">Edit question</button>' : ''}
          <div class="ll-powered">Powered by P11 Concierge</div>
        </div>
      </div>
    `;
  }

  // Escape HTML
  function escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML.replace(/"/g, '&quot;');
  }

  // Escape HTML, then turn bare URLs into safe clickable links so the
  // assistant can share pages like floor plans and availability.
  function renderMessageContent(text) {
    const escaped = escapeHtml(text || '');
    return escaped.replace(/https?:\/\/[^\s<]+/g, function (url) {
      // Keep trailing punctuation out of the link target.
      const cleaned = url.replace(/[.,!?;:)'"]+$/, '');
      const trailing = url.slice(cleaned.length);
      return '<a href="' + cleaned + '" class="ll-link">' + cleaned + '</a>' + trailing;
    });
  }

  // Render calendar picker
  function renderCalendar() {
    const gradient = `linear-gradient(135deg, ${config.primaryColor}, ${config.secondaryColor})`;
    
    if (!calendarData || !calendarData.availableDates || calendarData.availableDates.length === 0) {
      return renderCalendarError('No available dates found. Please call us to schedule your tour.');
    }

    // If no date selected, show month view
    if (!selectedDate) {
      return renderMonthView();
    }

    // If date selected, show time picker
    return renderTimePicker();
  }

  // Render calendar error
  function renderCalendarError(errorMsg) {
    const gradient = `linear-gradient(135deg, ${config.primaryColor}, ${config.secondaryColor})`;
    return `
      <div class="ll-window">
        <div class="ll-header" style="background: ${gradient}">
          <div class="ll-header-info">
            <div class="ll-name">Schedule a Tour</div>
          </div>
          <button class="ll-close" onclick="lumaleasing('close')">
            <svg viewBox="0 0 24 24"><path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg>
          </button>
        </div>
        <div class="ll-calendar-content">
          <div class="ll-error-message">
            <svg viewBox="0 0 24 24" style="width:48px;height:48px;fill:#f59e0b;"><path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 15h-2v-2h2v2zm0-4h-2V7h2v6z"/></svg>
            <p>${escapeHtml(errorMsg)}</p>
            <button class="ll-button-primary" onclick="window.lumaleasing_backToChat()" style="background: ${config.primaryColor}">
              Back to Chat
            </button>
          </div>
        </div>
      </div>
    `;
  }

  // Render month view
  function renderMonthView() {
    const gradient = `linear-gradient(135deg, ${config.primaryColor}, ${config.secondaryColor})`;
    const todayParts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {timeZone: calendarData.timezone, year: 'numeric', month: '2-digit', day: '2-digit'}).formatToParts(new Date()).map(function(part) {return [part.type, part.value];}));
    const todayLabel = todayParts.year + '-' + todayParts.month + '-' + todayParts.day;
    const today = new Date(todayLabel + 'T12:00:00');
    const viewDate = calendarViewDate || today;
    const currentMonth = viewDate.getMonth();
    const currentYear = viewDate.getFullYear();

    // Build calendar grid
    const firstDay = new Date(currentYear, currentMonth, 1);
    const lastDay = new Date(currentYear, currentMonth + 1, 0);
    const daysInMonth = lastDay.getDate();
    const startDayOfWeek = firstDay.getDay();

    let calendarGrid = '';
    let dayCounter = 1;

    // Add week day headers
    const weekDays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    calendarGrid += '<div class="ll-calendar-weekdays">';
    weekDays.forEach(day => {
      calendarGrid += `<div class="ll-calendar-weekday">${day}</div>`;
    });
    calendarGrid += '</div>';

    calendarGrid += '<div class="ll-calendar-grid">';

    // Add empty cells for days before month starts
    for (let i = 0; i < startDayOfWeek; i++) {
      calendarGrid += '<div class="ll-calendar-day ll-calendar-day-empty"></div>';
    }

    // Add days of month
    for (let day = 1; day <= daysInMonth; day++) {
      const dateStr = currentYear + '-' + String(currentMonth + 1).padStart(2, '0') + '-' + String(day).padStart(2, '0');
      const isAvailable = calendarData.availableDates.includes(dateStr);
      const isPast = dateStr < todayLabel;
      const isToday = dateStr === todayLabel;

      let dayClass = 'll-calendar-day';
      if (isPast) dayClass += ' ll-calendar-day-past';
      else if (isAvailable) dayClass += ' ll-calendar-day-available';
      else dayClass += ' ll-calendar-day-unavailable';
      if (isToday) dayClass += ' ll-calendar-day-today';

      const clickHandler = isAvailable ? `window.lumaleasing_selectDate('${dateStr}')` : '';

      calendarGrid += `
        <div class="${dayClass}" ${clickHandler ? `role="button" tabindex="0" aria-label="${dateStr}" onclick="${clickHandler}" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();${clickHandler}}"` : ''}>
          ${day}
        </div>
      `;
    }

    calendarGrid += '</div>';

    return `
      <div class="ll-window">
        <div class="ll-header" style="background: ${gradient}">
          <div class="ll-header-info">
            <div class="ll-name">Schedule a Tour</div>
            <div class="ll-status-text">Select a date</div>
          </div>
          <button class="ll-close" onclick="window.lumaleasing_backToChat()">
            <svg viewBox="0 0 24 24"><path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg>
          </button>
        </div>
        <div class="ll-calendar-content">
          <div class="ll-calendar-header">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
              <button class="ll-button-secondary" onclick="window.lumaleasing_prevMonth()" style="padding:6px 10px;">←</button>
              <h3 style="margin:0;">${new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric' }).format(viewDate)}</h3>
              <button class="ll-button-secondary" onclick="window.lumaleasing_nextMonth()" style="padding:6px 10px;">→</button>
            </div>
            <p class="ll-calendar-subtitle">Select a day to see available times</p>
          </div>
          ${calendarGrid}
          <div class="ll-calendar-footer">
            <button class="ll-button-secondary" onclick="window.lumaleasing_backToChat()">
              ← Back to Chat
            </button>
          </div>
        </div>
      </div>
    `;
  }

  // Render time picker for selected date
  function renderTimePicker() {
    const gradient = `linear-gradient(135deg, ${config.primaryColor}, ${config.secondaryColor})`;
    const slots = calendarData.slotsByDate[selectedDate] || [];
    const availableSlots = slots.filter(s => s.available);

    if (availableSlots.length === 0) {
      return renderCalendarError('No available times for this date. Please select another date.');
    }

    // Format date nicely
    const dateObj = new Date(selectedDate + 'T00:00:00');
    const formattedDate = dateObj.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });

    let timeSlotsHtml = '';
    availableSlots.forEach(slot => {
      const [hours, minutes] = slot.time.split(':');
      const hour = parseInt(hours);
      const ampm = hour >= 12 ? 'PM' : 'AM';
      const hour12 = hour % 12 || 12;
      const displayTime = `${hour12}:${minutes} ${ampm}`;

      timeSlotsHtml += `
        <button class="ll-time-slot" onclick="window.lumaleasing_selectTime('${slot.time}')" style="border-color: ${config.primaryColor}">
          ${displayTime}
        </button>
      `;
    });

    return `
      <div class="ll-window">
        <div class="ll-header" style="background: ${gradient}">
          <div class="ll-header-info">
            <div class="ll-name">Schedule a Tour</div>
            <div class="ll-status-text">Select a time</div>
          </div>
          <button class="ll-close" onclick="window.lumaleasing_backToChat()">
            <svg viewBox="0 0 24 24"><path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg>
          </button>
        </div>
        <div class="ll-calendar-content">
          <div class="ll-calendar-header">
            <h3>${formattedDate}</h3>
            <p class="ll-calendar-subtitle">Times shown in ${escapeHtml(calendarData.timezone)}</p>
          </div>
          <div class="ll-time-slots">
            ${timeSlotsHtml}
          </div>
          <div class="ll-calendar-footer">
            <button class="ll-button-secondary" onclick="window.lumaleasing_backToDatePicker()">
              ← Pick Different Date
            </button>
          </div>
        </div>
      </div>
    `;
  }

  // Render confirmation form
  function renderConfirmation() {
    const gradient = `linear-gradient(135deg, ${config.primaryColor}, ${config.secondaryColor})`;
    
    // Format selected date/time
    const dateObj = new Date(selectedDate + 'T00:00:00');
    const formattedDate = dateObj.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
    
    const [hours, minutes] = selectedTime.split(':');
    const hour = parseInt(hours);
    const ampm = hour >= 12 ? 'PM' : 'AM';
    const hour12 = hour % 12 || 12;
    const displayTime = `${hour12}:${minutes} ${ampm}`;

    return `
      <div class="ll-window">
        <div class="ll-header" style="background: ${gradient}">
          <div class="ll-header-info">
            <div class="ll-name">Confirm Your Tour</div>
          </div>
          <button class="ll-close" onclick="window.lumaleasing_backToChat()">
            <svg viewBox="0 0 24 24"><path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg>
          </button>
        </div>
        <div class="ll-calendar-content">
          <div class="ll-confirmation-summary">
            <div class="ll-confirmation-icon" style="background: ${config.primaryColor}20; color: ${config.primaryColor}">
              📅
            </div>
            <h3>${formattedDate}</h3>
            <p class="ll-confirmation-time">${displayTime} · ${escapeHtml(calendarData.timezone)}</p>
          </div>
          <form id="ll-booking-form" class="ll-booking-form" onsubmit="return false;">
            <div class="ll-form-group">
              <label for="ll-first-name">First Name *</label>
              <input type="text" id="ll-first-name" required value="${escapeHtml(leadInfo.first_name || leadInfo.firstName || '')}" />
            </div>
            <div class="ll-form-group">
              <label for="ll-last-name">Last Name *</label>
              <input type="text" id="ll-last-name" required value="${escapeHtml(leadInfo.last_name || leadInfo.lastName || '')}" />
            </div>
            <div class="ll-form-group">
              <label for="ll-email">Email *</label>
              <input type="email" id="ll-email" required value="${escapeHtml(leadInfo.email || '')}" />
            </div>
            <div class="ll-form-group">
              <label for="ll-phone">Phone (optional)</label>
              <input type="tel" id="ll-phone" value="${escapeHtml(leadInfo.phone || '')}" />
            </div>
            <div class="ll-form-group">
              <label><input type="checkbox" id="ll-sms-marketing" /> I agree to receive automated marketing texts from this property at the number above. Consent is optional. Message frequency varies. Message and data rates may apply. Reply STOP to opt out.</label>
            </div>
            <div class="ll-form-group">
              <label for="ll-special-requests">Special requests (optional)</label>
              <textarea id="ll-special-requests" rows="3" placeholder="Any specific things you'd like to see?"></textarea>
            </div>
            <div class="ll-form-actions">
              <button type="button" class="ll-button-secondary" onclick="window.lumaleasing_backToTimePicker()">
                ← Back
              </button>
              <button type="button" class="ll-button-primary" onclick="window.lumaleasing_confirmBooking()" style="background: ${config.primaryColor}">
                Confirm Tour
              </button>
            </div>
          </form>
        </div>
      </div>
    `;
  }

  // Attach event listeners
  function attachEventListeners() {
    const input = document.getElementById('ll-input');
    const close = document.getElementById('ll-close-chat');
    if (close) close.addEventListener('click', () => window.lumaleasing('close'));
    const edit = document.getElementById('ll-edit-question');
    if (edit) edit.addEventListener('click', function() {
      const original = pendingQuestion;
      pendingQuestion = ''; questionError = '';
      renderWidget();
      const composer = document.getElementById('ll-input');
      if (composer) { composer.value = original; composer.focus(); }
    });
    const earlier = document.getElementById('ll-earlier');
    if(earlier)earlier.addEventListener('click',loadEarlierMessages);
    const send = document.getElementById('ll-send');
    const messagesContainer = document.getElementById('ll-messages');

    if (input) {
      input.addEventListener('keydown', function(e) {
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          sendMessage();
        }
      });
    }

    if (send) {
      send.addEventListener('click', sendMessage);
    }

    if (messagesContainer) {
      messagesContainer.scrollTop = messagesContainer.scrollHeight;
    }
  }

  // Extract contact info from text
  function extractContactInfo(text) {
    const info = {};
    
    // Email pattern
    const emailMatch = text.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
    if (emailMatch) info.email = emailMatch[0];
    
    // Phone pattern (various formats)
    const phoneMatch = text.match(/(?:\+?1[-.\s]?)?(?:\(?\d{3}\)?[-.\s]?)?\d{3}[-.\s]?\d{4}/);
    if (phoneMatch) info.phone = phoneMatch[0].replace(/[^\d+]/g, '');
    
    // Name pattern - look for "I'm [Name]" or "my name is [Name]" or just capitalized words before email
    const namePatterns = [
      /(?:i'm|im|i am|my name is|this is|call me)\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)/i,
      /^([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)\s+[a-zA-Z0-9._%+-]+@/,
      /^([A-Z][a-z]+\s+[A-Z][a-z]+)/
    ];
    
    for (const pattern of namePatterns) {
      const nameMatch = text.match(pattern);
      if (nameMatch) {
        const nameParts = nameMatch[1].trim().split(/\s+/);
        info.first_name = nameParts[0];
        if (nameParts.length > 1) info.last_name = nameParts.slice(1).join(' ');
        break;
      }
    }
    
    return Object.keys(info).length > 0 ? info : null;
  }

  async function requestIdentity(kind, body) {
    const key = 'luma_request_' + config.apiKey + '_' + kind;
    const encoded = new TextEncoder().encode(JSON.stringify(body));
    const digest = await crypto.subtle.digest('SHA-256', encoded);
    const signature = Array.from(new Uint8Array(digest)).map(function(byte) {return byte.toString(16).padStart(2,'0');}).join('');
    try {
      const prior = JSON.parse(sessionStorage.getItem(key) || 'null');
      if (prior && prior.signature === signature && Date.now()-prior.createdAt < 172800000) return prior.id;
      const id = crypto.randomUUID();
      sessionStorage.setItem(key, JSON.stringify({id:id,signature:signature,createdAt:Date.now()}));
      return id;
    } catch { return crypto.randomUUID(); }
  }
  function finishRequest(kind) {
    try { sessionStorage.removeItem('luma_request_' + config.apiKey + '_' + kind); } catch { /* storage unavailable */ }
  }

  // Start the tour scheduling flow: confirm in chat, fetch availability, and
  // switch to calendar mode (or surface an error message in chat). Triggered
  // by the visitor pressing the "Schedule a tour" button.
  async function startTourScheduling() {
    if (tourAvailabilityLoading) return;
    tourAvailabilityLoading = true;
    const revision = historyRevision;
    // Remove any pending tour CTA bubbles; the flow is starting.
    messages = messages.filter(function (m) { return !m.tourCta; });

    messages.push({
      id: Date.now().toString(),
      role: 'assistant',
      content: 'Great! I can help you schedule a tour. Let me show you our available times...',
      timestamp: new Date()
    });
    renderWidget();

    const availability = await fetchTourAvailability();
    tourAvailabilityLoading = false;
    if (revision !== historyRevision) return;

    if (availability.error) {
      messages.push({
        id: (Date.now() + 1).toString(),
        role: 'system',
        content: availability.error,
        tourCta: true,
        timestamp: new Date()
      });
      renderWidget();
      return;
    }

    calendarData = availability;
    widgetMode = 'calendar';
    selectedDate = null;
    selectedTime = null;
    calendarViewDate = availability.availableDates.length ? new Date(availability.availableDates[0] + 'T12:00:00') : new Date();
    renderWidget();
  }

  // Fetch tour availability from Google Calendar
  async function fetchTourAvailability() {
    try {
      const response = await fetch(getApiBase() + '/api/lumaleasing/tours/availability', {
        headers: {
          'X-API-Key': config.apiKey,
        }
      });

      if (!response.ok) {
        const error = await response.json();
        if (error.fallback) {
          // Calendar not connected, show message
          return { error: error.message, fallback: true };
        }
        throw new Error('Failed to fetch availability');
      }

      const availability = await response.json();
      if (!availability || availability.success !== true || typeof availability.timezone !== 'string' ||
          !Array.isArray(availability.availableDates) || !availability.slotsByDate) throw new Error('Incomplete availability response');
      new Intl.DateTimeFormat('en-US', {timeZone: availability.timezone}).format(new Date());
      if (availability.availableDates.length > 31 || new Set(availability.availableDates).size !== availability.availableDates.length) throw new Error('Invalid availability range');
      availability.availableDates.forEach(function(date) {
        if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || new Date(date + 'T00:00:00Z').toISOString().slice(0, 10) !== date) throw new Error('Invalid availability date');
        const slots = availability.slotsByDate[date];
        if (!Array.isArray(slots) || !slots.length || slots.length > 288 || slots.some(function(slot) {return !slot || !/^([01]\d|2[0-3]):[0-5]\d$/.test(slot.time) || typeof slot.available !== 'boolean';})) throw new Error('Invalid availability slots');
      });
      return availability;
    } catch (error) {
      console.error('LumaLeasing: Failed to fetch tour availability', error);
      return { error: 'Unable to load calendar. Please try again or call us.', fallback: true };
    }
  }

  // Book a tour
  async function bookTour(date, time, contactInfo, smsMarketingOptIn) {
    try {
      const attribution = campaignAttribution();
      const response = await fetch(getApiBase() + '/api/lumaleasing/tours', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-API-Key': config.apiKey,
          'X-Visitor-ID': visitorId
        },
        body: JSON.stringify({
          requestId: await requestIdentity('tours', {date,time,contactInfo,sessionId,conversationId,attribution,smsMarketingOptIn}),
          attribution,
          smsMarketingOptIn,
          slotId: null, // Using direct date/time, not slot ID
          leadInfo: contactInfo,
          specialRequests: contactInfo.specialRequests,
          sessionId: sessionId,
          conversationId: conversationId,
          tourDate: date,
          tourTime: time,
        })
      });

      if (!response.ok) {
        let serverMessage = '';
        try {
          const errorData = await response.json();
          serverMessage = errorData.message || errorData.error || '';
        } catch (parseError) {
          // Non-JSON error response; fall through to generic message.
        }
        throw new Error(serverMessage || 'Booking failed');
      }

      const data = await response.json();
      leadCaptured = true;
      tourBooked = true;
      finishRequest('tours');
      leadInfo = { ...leadInfo, ...contactInfo };

      // Return to chat mode with success message
      widgetMode = 'chat';
      messages.push({
        id: (Date.now() + 1).toString(),
        role: 'assistant',
        content: data.message || 'Your tour is reserved. Calendar and email confirmation are pending.',
        timestamp: new Date()
      });
      
      renderWidget();
      
      return data;
    } catch (error) {
      console.error('LumaLeasing: Tour booking failed', error);
      throw error;
    }
  }

  // ─── Session restore & human-mode polling ────────────────────────────────

  async function fetchSessionHistory(beforeId) {
    const requestedSessionId = sessionId;
    const requestedRevision = historyRevision;
    const response = await fetch(
      getApiBase() + '/api/lumaleasing/session/history?sessionId=' + encodeURIComponent(requestedSessionId) + (beforeId?'&beforeId='+encodeURIComponent(beforeId):''),
      {
        headers: {
          'X-API-Key': config.apiKey,
          'X-Visitor-ID': visitorId
        }
      }
    );

    if (!response.ok) {
      return { ok: false, status: response.status, sessionId: requestedSessionId, revision: requestedRevision };
    }

    const data = await response.json();
    return { ok: true, data: data, sessionId: requestedSessionId, revision: requestedRevision };
  }

  function historySignature(data) {
    return JSON.stringify([data.conversationId, data.isHumanMode, data.leadCaptured, data.messages]);
  }

  function clearExpiredSession() {
    historyRevision += 1;
    stopHistoryPolling();
    setStoredSessionId(null);
    conversationId = null;
    isHumanMode = false;
    leadCaptured = false;
    leadPromptShown = false;
    tourBooked = false;
    leadInfo = { firstName: '', lastName: '', email: '', phone: '' };
    pendingQuestion = ''; questionError = '';
    serverHistorySignature = '';
    retainedHistory=[];earlierCursor=null;earlierError='';earlierBusy=false;
    widgetMode = 'chat';
    calendarData = null;
    selectedDate = null;
    selectedTime = null;
    messages = messages.filter(function (message) { return message.id === 'welcome'; });
  }

  // Rebuild the visible transcript from the server copy (source of truth).
  function applyServerHistory(data, earlier) {
    const sameConversation=conversationId===data.conversationId;
    conversationId = data.conversationId || null;
    isHumanMode = !!data.isHumanMode;
    leadCaptured = !!data.leadCaptured;

    const incoming = Array.isArray(data.messages) ? data.messages : [];
    const overlap=retainedHistory.some(function(old){return incoming.some(function(row){return row.id===old.id;});});
    if(!sameConversation||(!earlier&&!overlap)){retainedHistory=[];earlierCursor=data.nextBeforeId||null;}
    if(earlier)earlierCursor=data.nextBeforeId||null;
    const byId=new Map(retainedHistory.map(function(row){return[row.id,row];}));
    incoming.forEach(function(row){byId.set(row.id,row);});
    retainedHistory=Array.from(byId.values()).sort(function(a,b){const at=a.createdAt?new Date(a.createdAt).getTime():-Infinity,bt=b.createdAt?new Date(b.createdAt).getTime():-Infinity;return(at===bt?0:at<bt?-1:1)||a.id.localeCompare(b.id);});
    const serverMessages=retainedHistory;
    if(!earlier)serverHistorySignature=historySignature(data);
    earlierError='';

    {
      const welcome = messages.find(function (m) { return m.id === 'welcome'; });
      messages = (welcome ? [welcome] : []).concat(serverMessages.map(function (m) {
        return {
          id: m.id,
          role: m.role || 'assistant',
          content: m.content,
          timestamp: new Date(m.createdAt || Date.now())
        };
      }));

      // If the visitor is waiting on a human agent, keep the waiting notice.
      const lastMessage = serverMessages[serverMessages.length - 1];
      if (isHumanMode && lastMessage && lastMessage.role === 'user') {
        messages.push({
          id: 'waiting-for-human',
          role: 'system',
          content: 'Your message is saved for the team. You can leave contact details for a follow-up.',
          timestamp: new Date()
        });
      }

      // Preserve any draft the visitor is typing across the re-render.
      const inputEl = document.getElementById('ll-input');
      const draft = inputEl ? inputEl.value : '';
      renderWidget();
      const restoredInput = document.getElementById('ll-input');
      if (restoredInput && draft) restoredInput.value = draft;
    }

    if (isHumanMode) startHistoryPolling();
    else stopHistoryPolling();
  }

  async function loadEarlierMessages(){
    if(!earlierCursor||earlierBusy||isTyping||historyPollInFlight)return;
    const cursor=earlierCursor,requestedConversation=conversationId,revision=historyRevision;
    const input=document.getElementById('ll-input'),draft=input?input.value:'';
    const container=document.getElementById('ll-messages'),height=container?container.scrollHeight:0,top=container?container.scrollTop:0;
    earlierBusy=true;earlierError='';renderWidget();
    if(document.getElementById('ll-input'))document.getElementById('ll-input').value=draft;
    try{
      const result=await fetchSessionHistory(cursor);
      if(!config||result.sessionId!==sessionId||revision!==historyRevision||conversationId!==requestedConversation)return;
      if(!result.ok)throw new Error(result.status===409?'Conversation changed. Reload the page to retrieve its current history.':'Earlier messages could not be loaded. Try again.');
      if(result.data.conversationId!==requestedConversation)throw new Error('Conversation changed. Reload the page to retrieve its current history.');
      applyServerHistory(result.data,true);
    }catch(error){if(revision===historyRevision)earlierError=error.message||'Earlier messages could not be loaded. Try again.';}
    finally{earlierBusy=false;if(config&&revision===historyRevision){const current=document.getElementById('ll-input'),currentDraft=current?current.value:draft;renderWidget();if(document.getElementById('ll-input'))document.getElementById('ll-input').value=currentDraft;const restored=document.getElementById('ll-messages');if(restored)restored.scrollTop=top+restored.scrollHeight-height;}}
  }

  // Restore a returning visitor's transcript from the server on page load.
  async function restoreSession() {
    if (!sessionId || !config) return;

    try {
      const result = await fetchSessionHistory();
      if (!config || result.sessionId !== sessionId || result.revision !== historyRevision) return;
      if (!result.ok) {
        if (result.status === 404 || result.status === 410) clearExpiredSession();
        // Rate limits, unavailable storage and revoked keys do not erase history.
        return;
      }
      applyServerHistory(result.data);
    } catch (error) {
      // Network hiccup: keep the stored session; the server still threads
      // the conversation by sessionId on the next message.
    }
  }

  // While a human agent has taken over, poll for their replies.
  function startHistoryPolling() {
    if (historyPollTimer) return;
    historyPollTimer = setInterval(pollHistory, HISTORY_POLL_INTERVAL_MS);
  }

  function stopHistoryPolling() {
    if (historyPollTimer) {
      clearInterval(historyPollTimer);
      historyPollTimer = null;
    }
  }

  async function pollHistory() {
    if (!sessionId || !config || !isOpen || isTyping || historyPollInFlight || earlierBusy) return;
    historyPollInFlight = true;

    try {
      const result = await fetchSessionHistory();
      if (!config || result.sessionId !== sessionId || result.revision !== historyRevision) return;
      if (!result.ok) {
        if (result.status === 404 || result.status === 410) {
          clearExpiredSession();
          renderWidget();
        } else if (result.status === 401 || result.status === 403) {
          stopHistoryPolling();
        }
        return;
      }

      if (historySignature(result.data) !== serverHistorySignature) {
        applyServerHistory(result.data);
      } else if (!result.data.isHumanMode) {
        isHumanMode = false;
        stopHistoryPolling();
      }
    } catch (error) {
      // Transient failure — keep polling.
    } finally {
      historyPollInFlight = false;
    }
  }

  // Send message
  async function sendMessage() {
    const input = document.getElementById('ll-input');
    if (!input || !input.value.trim() || isTyping) return;

    historyRevision += 1;
    const entered = input.value.trim();
    const text = pendingQuestion || entered;
    input.value = '';
    const supplied = extractContactInfo(entered);
    if ((pendingQuestion || (config.requireEmailBeforeChat && !leadCaptured && !leadInfo.email)) && !supplied?.email) {
      questionError = pendingQuestion ? 'Enter a valid email or edit your question.' : '';
      pendingQuestion = text;
      renderWidget();
      const emailInput = document.getElementById('ll-input');
      if (emailInput) {
        if (questionError) emailInput.value = entered;
        emailInput.focus();
      }
      return;
    }
    const extractedInfo = pendingQuestion
      ? { ...(extractContactInfo(text) || {}), email: supplied.email }
      : supplied;
    pendingQuestion = ''; questionError = '';
    if (extractedInfo && !leadCaptured) Object.assign(leadInfo, extractedInfo);

    // Add user message
    messages.push({
      id: Date.now().toString(),
      role: 'user',
      content: text,
      timestamp: new Date()
    });

    if (previewDraft) {
      messages.push({
        role:'assistant', timestamp:new Date(),
        content: /tour|visit|appointment/i.test(text)
          ? 'Sample reply · Which day works for your visit? No appointment will be booked.'
          : 'Sample reply · Thanks for your question! Would you like to schedule a tour?'
      });
      renderWidget();
      document.getElementById('ll-input')?.focus();
      return;
    }
    isTyping = true;
    renderWidget();

    try {
      let result = await postChat({
        messages: [{ role: 'user', content: text }],
        sessionId: sessionId,
        leadInfo: leadCaptured ? leadInfo : (extractedInfo || undefined)
      });

      // Only restart after the server confirms this session is unusable.
      // Validation, rate-limit and storage failures must not fork conversations.
      if (!result.ok && (result.status === 404 || result.status === 410) &&
          result.data && ['invalid_widget_session', 'session_expired'].includes(result.data.code)) {
        clearExpiredSession();
        messages.push({ id: Date.now().toString(), role: 'user', content: text, timestamp: new Date() });
        result = await postChat({ messages: [{ role: 'user', content: text }], leadInfo:extractedInfo || undefined });
      }

      const data = result.data;
      if (!result.ok) {
        throw new Error((data && data.error) || 'Chat request failed');
      }

      finishRequest('chat');
      if (data.sessionId) setStoredSessionId(data.sessionId);
      if (data.conversationId) conversationId = data.conversationId;

      if (data.content) {
        messages.push({
          id: (Date.now() + 1).toString(),
          role: 'assistant',
          content: data.content,
          timestamp: new Date()
        });
      }

      if (data.isHumanMode && data.waitingForHuman) {
        messages.push({
          id: (Date.now() + 2).toString(),
          role: 'system',
          content: 'Your message is saved for the team. You can leave contact details for a follow-up.',
          timestamp: new Date()
        });
        isHumanMode = true;
        startHistoryPolling();
      }

      // Offer a pressable "Schedule a tour" button when the server detects
      // tour interest (visitor intent or the assistant suggesting a tour).
      // Keep at most one button, always beneath the latest message.
      if (data.tourCta && !tourBooked && widgetMode === 'chat') {
        messages = messages.filter(function (m) { return !m.tourCta; });
        messages.push({
          id: (Date.now() + 4).toString(),
          role: 'system',
          tourCta: true,
          content: 'Want to see it in person?',
          timestamp: new Date()
        });
      }

      // Only nudge for contact info once per widget session so visitors are
      // not re-asked after every message.
      if (data.shouldPromptLeadCapture && data.leadCapturePrompt && !leadCaptured && !leadPromptShown) {
        leadPromptShown = true;
        messages.push({
          id: (Date.now() + 3).toString(),
          role: 'assistant',
          content: data.leadCapturePrompt,
          timestamp: new Date()
        });
      }

    } catch (error) {
      console.error('LumaLeasing send error:', error);
      messages.push({
        id: (Date.now() + 1).toString(),
        role: 'assistant',
        content: "I'm having trouble connecting. Please try again!",
        timestamp: new Date()
      });
    } finally {
      isTyping = false;
      renderWidget();
    }
  }

  // POST one chat request. Extracted so sendMessage can retry cleanly.
  async function postChat(body) {
    body.attribution = campaignAttribution();
    body.requestId = await requestIdentity('chat', body);
    const response = await fetch(getApiBase() + '/api/lumaleasing/chat', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-API-Key': config.apiKey,
        'X-Visitor-ID': visitorId
      },
      body: JSON.stringify(body)
    });
    const data = await response.json().catch(function () { return {}; });
    return { ok: response.ok, status: response.status, data: data };
  }

  // Open widget
  function openWidget() {
    if (!config) {
      console.warn('LumaLeasing: Widget not initialized. Check API key and network.');
      return;
    }
    isOpen = true;
    storeChatOpen(true);
    // Once the visitor engages, retire the teaser for this session.
    teaserVisible = false;
    markTeaserDismissed();
    renderWidget();
    // Resume agent-reply polling if a human takeover is in progress.
    if (isHumanMode) startHistoryPolling();
  }

  // Close widget
  function closeWidget() {
    isOpen = false;
    storeChatOpen(false);
    renderWidget();
  }

  // Reset the conversation: drop the stored server session and start fresh.
  // Programmatic only (no UI) — run `lumaleasing('reset')` from the console
  // or host page to un-wedge a stuck session without clearing site storage.
  function resetChat() {
    ['chat','lead','tours'].forEach(finishRequest);
    clearExpiredSession();

    if (!config) return;

    messages = [{
      id: 'welcome',
      role: 'assistant',
      content: config.welcomeMessage,
      timestamp: new Date()
    }];
    renderWidget();
  }

  // Destroy widget
  function destroyWidget() {
    historyRevision += 1;
    stopHistoryPolling();
    const widget = document.getElementById('lumaleasing-widget');
    if (widget) widget.remove();
    const styles = document.getElementById('lumaleasing-styles');
    if (styles) styles.remove();
    config = null;
    retainedHistory=[];earlierCursor=null;earlierError='';earlierBusy=false;
    messages = [];
  }

  // Teaser dismiss handler (exposed globally for onclick handlers)
  window.lumaleasing_dismissTeaser = function(event) {
    if (event) event.stopPropagation();
    teaserVisible = false;
    markTeaserDismissed();
    renderWidget();
  };

  // Calendar widget handlers (exposed globally for onclick handlers)
  window.lumaleasing_scheduleTour = function() {
    startTourScheduling();
  };

  window.lumaleasing_selectDate = function(dateStr) {
    selectedDate = dateStr;
    selectedTime = null;
    renderWidget();
  };

  window.lumaleasing_backToDatePicker = function() {
    selectedDate = null;
    selectedTime = null;
    renderWidget();
  };

  window.lumaleasing_prevMonth = function() {
    const base = calendarViewDate || new Date();
    calendarViewDate = new Date(base.getFullYear(), base.getMonth() - 1, 1);
    renderWidget();
  };

  window.lumaleasing_nextMonth = function() {
    const base = calendarViewDate || new Date();
    calendarViewDate = new Date(base.getFullYear(), base.getMonth() + 1, 1);
    renderWidget();
  };

  window.lumaleasing_selectTime = function(timeStr) {
    selectedTime = timeStr;
    widgetMode = 'confirmation';
    renderWidget();
  };

  window.lumaleasing_backToTimePicker = function() {
    widgetMode = 'calendar';
    renderWidget();
  };

  window.lumaleasing_backToChat = function() {
    widgetMode = 'chat';
    selectedDate = null;
    selectedTime = null;
    calendarData = null;
    calendarViewDate = null;
    renderWidget();
  };

  window.lumaleasing_confirmBooking = async function() {
    const firstName = document.getElementById('ll-first-name')?.value;
    const lastName = document.getElementById('ll-last-name')?.value;
    const email = document.getElementById('ll-email')?.value;
    const phone = document.getElementById('ll-phone')?.value;
    const marketingOptIn = document.getElementById('ll-sms-marketing')?.checked || undefined;
    if (marketingOptIn && !phone?.trim()) {
      alert('Enter a mobile number or clear the optional text consent.');
      return;
    }
    const specialRequests = document.getElementById('ll-special-requests')?.value;

    if (!firstName || !lastName || !email) {
      alert('Please fill in all required fields');
      return;
    }

    let button = null;
    try {
      button = document.querySelector('.ll-button-primary');
      if (button) {
        button.disabled = true;
        button.textContent = 'Booking...';
      }

      await bookTour(selectedDate, selectedTime, {
        first_name: firstName,
        last_name: lastName,
        email: email,
        phone: phone,
        specialRequests: specialRequests
      }, marketingOptIn);

      // Success handled in bookTour function (returns to chat with message)
    } catch (error) {
      const detail = error && error.message && error.message !== 'Booking failed'
        ? ' (' + error.message + ')'
        : '';
      alert('Failed to book tour. Please try again or call us.' + detail);
      if (button) {
        button.disabled = false;
        button.textContent = 'Confirm Tour';
      }
    }
  };

  // The sandboxed console preview shares the production renderer but has no session or API key.
  if (previewDraft) {
    const draft = JSON.parse(decodeURIComponent(previewDraft));
    const color = value => /^#[a-f0-9]{6}$/i.test(value) ? value : '#333333';
    const imageUrl = value => {
      try {
        const url = new URL(value);
        return /^https?:$/.test(url.protocol) ? url.href.replace(/"/g, '%22') : null;
      } catch { return null; }
    };
    config = {
      widgetName: draft.widgetName || 'Leasing assistant',
      position: 'bottom-right', requireEmailBeforeChat: !!draft.requireEmailBeforeChat, leadCapturePrompt:draft.leadCapturePrompt,
      primaryColor: color(draft.primaryColor), secondaryColor: color(draft.secondaryColor),
      logoUrl: imageUrl(draft.logoUrl), agentAvatarUrl: imageUrl(draft.agentAvatarUrl)
    };
    messages = [{role: 'assistant', content: draft.welcomeMessage || '', timestamp: new Date()}];
    injectStyles();
    if (draft.simulate) {
      isOpen = true;
      window.lumaleasing = function(command) {
        if (command === 'close') {
          messages = messages.slice(0, 1); pendingQuestion = ''; questionError = ''; leadInfo = {};
          renderWidget();
        }
      };
      renderWidget();
      return;
    }
    const preview = document.createElement('div');
    preview.className = 'll-widget bottom-right';
    preview.inert = true;
    preview.innerHTML = renderWindow();
    document.body.appendChild(preview);
    return;
  }

  // Replace queue with handler
  window.lumaleasing = function() {
    handleCommand.apply(null, arguments);
  };

  // Process any queued commands
  processQueue();

})();

