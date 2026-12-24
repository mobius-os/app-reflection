// Reflection: each run's report (with its chat), the friction backlog and the
// weekly proposals chat where the owner approves fixes, and when and with
// which agent it runs.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { marked } from 'marked'
import DOMPurify from 'dompurify'
import { ArrowLeft, Chat, ChevronRight, Lightbulb, Play, Reload } from '@openai/apps-sdk-ui/components/Icon'
import { backlogSections, createOlderReports, frictionRows, isProposalsChat, isRunChat, reportHeadline } from './friction.js'
import { DAYS, scheduleSlot, slotLabel, weeklyCron } from './schedule.js'

// Shapes follow the shared app-component catalog (mobius-ui:* labels).
const CSS = `
  .ma-root { box-sizing: border-box; position: relative; height: 100dvh; min-height: 0;
    display: flex; flex-direction: column; overflow: hidden;
    background: var(--bg); color: var(--text); font-family: var(--font); -webkit-font-smoothing: antialiased; }
  /* One centered 760px column, header included, like Skills and Integrations. */
  .ma-header { flex: 0 0 auto; background: var(--bg); }
  .ma-header-inner { position: relative; max-width: 760px; margin-inline: auto; display: flex; align-items: center; gap: 12px; min-height: 48px;
    padding: max(12px, env(safe-area-inset-top)) 16px 12px; }
  /* Hairline divider inset to the content column's 16px edge. With tabs below, theirs is the only one. */
  .ma-header:not(.has-tabs) .ma-header-inner::after { content: ""; position: absolute; left: 16px; right: 16px; bottom: 0; border-bottom: 1px solid var(--border); }
  .ma-brand { display: flex; align-items: center; gap: 11px; min-width: 0; }
  .ma-mark { flex: 0 0 auto; width: 34px; height: 34px; border-radius: 8px; object-fit: cover; }
  .ma-brand-text { min-width: 0; line-height: 1.15; }
  .ma-title { margin: 0; font-size: 18px; font-weight: 700; }
  .ma-subtitle { display: block; margin-top: 1px; font-size: 12px; color: var(--muted);
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-variant-numeric: tabular-nums; }
  .rf-page { flex: 1; min-height: 0; display: flex; flex-direction: column; }
  .rf-tabs { width: min(100%, 760px); box-sizing: border-box; margin-inline: auto; padding: 0 16px; }
  .rf-scroll { flex: 1; min-height: 0; overflow-y: auto; overscroll-behavior: contain; scrollbar-width: none; }
  .rf-scroll::-webkit-scrollbar { display: none; }
  .rf-content { max-width: 760px; margin-inline: auto; padding: 20px 16px 48px; }
  .rf-intro { margin: 0 0 18px; }
  .rf-intro h2 { margin: 0 0 5px; font-size: 20px; font-weight: 680; letter-spacing: -.02em; }
  .rf-intro p { margin: 0; color: var(--muted); font-size: 13px; line-height: 1.5; }
  /* Text tabs like News: the selected one is underlined on the hairline at a constant weight. */
  .ma-tabs { position: relative; display: flex; gap: 6px; margin-inline: -8px; }
  .ma-tabs::after { content: ""; position: absolute; left: 8px; right: 8px; bottom: 0; border-bottom: 1px solid var(--border); }
  .ma-tab { position: relative; min-height: 44px; padding: 0 8px; border: 0; background: transparent; color: var(--muted);
    font: 600 14px var(--font); cursor: pointer; transition: color .15s; touch-action: manipulation; }
  .ma-tab::after { content: ""; position: absolute; left: 8px; right: 8px; bottom: 0; z-index: 1; height: 2px; border-radius: 2px 2px 0 0; }
  @media (hover: hover) { .ma-tab:hover { color: var(--text); } }
  .ma-tab.is-active { color: var(--text); }
  .ma-tab.is-active::after { background: var(--text); }
  .ma-card { box-sizing: border-box; display: flex; align-items: center; gap: 14px; width: 100%; min-height: 44px; padding: 15px 16px;
    text-align: left; background: var(--surface); color: var(--text); border: 1px solid var(--border); border-radius: 12px;
    font-family: var(--font); transition: border-color .16s ease, transform .12s ease; }
  button.ma-card { cursor: pointer; border-width: 0 0 1px; border-radius: 0;
    background: transparent; padding-inline: 3px; }
  @media (hover: hover) { button.ma-card:hover { background: var(--hover-wash, var(--surface)); } }
  .rf-report-list { gap: 0; border-top: 1px solid var(--border); }
  .ma-card-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 6px; }
  .ma-card-title { font-size: 15px; font-weight: 700; letter-spacing: -0.01em; line-height: 1.35; }
  .ma-card-sub { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; font-size: 12px; font-weight: 500; color: var(--muted); }
  .ma-card-chevron { flex: 0 0 auto; font-size: 20px; color: var(--muted); opacity: .7; }
  .rf-item { flex-direction: column; align-items: stretch; gap: 8px; }
  .rf-text { margin: 0; font-size: 14px; line-height: 1.55; white-space: pre-wrap; overflow-wrap: anywhere; }
  .rf-note { margin: 0; font-size: 13px; line-height: 1.5; color: var(--muted); }
  .rf-tag { padding: 2px 9px; border-radius: 999px; font-weight: 650; border: 1px solid var(--border); }
  .rf-tag.is-accent { color: var(--text); border-color: var(--accent); }
  .rf-actions { display: flex; flex-wrap: wrap; gap: 4px; margin: 0 -10px -8px; }
  .rf-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 10px; }
  .rf-section { margin: 0 0 26px; }
  .rf-section h3 { margin: 0 0 10px; display: flex; align-items: baseline; gap: 8px;
    font-size: 15px; font-weight: 680; color: var(--text); }
  .rf-count { font-size: 12px; font-weight: 500; color: var(--muted); font-variant-numeric: tabular-nums; }
  .rf-more { margin-top: 9px; }
  .rf-section .rf-list { border-top: 1px solid var(--border); gap: 0; }
  .rf-section .rf-item { border: 0; border-bottom: 1px solid var(--border); border-radius: 0;
    background: transparent; padding-inline: 2px; }
  .rf-section .rf-actions { margin: 0 0 -7px -10px; }
  .rf-quiet { margin: 0; padding: 4px 2px; font-size: 14px; color: var(--muted); }
  .rf-proposals { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; margin: 0 0 12px; }
  .rf-report-error { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; }
  .ma-empty { display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; gap: 8px;
    min-height: 50dvh; max-width: 440px; margin: 0 auto; padding: 32px 24px; color: var(--muted); }
  .ma-empty-mark { width: 64px; height: 64px; margin-bottom: 10px; border-radius: 18px; display: flex; align-items: center; justify-content: center;
    color: var(--text); background: var(--surface-2, var(--surface)); font-size: 30px; }
  .ma-empty-title { font-size: 17px; font-weight: 700; color: var(--text); letter-spacing: -0.01em; }
  .ma-empty-text { margin: 0; font-size: 14px; line-height: 1.6; }
  /* Text actions match the question block's Submit: 36px drawn, with a 44px touch area. */
  .ma-btn { position: relative; display: inline-flex; align-items: center; justify-content: center; gap: 6px;
    min-height: var(--card-action-height, 36px);
    padding: 0 var(--card-action-pad, 16px); border-radius: var(--card-action-radius, 9px);
    border: 1px solid var(--border); background: transparent; color: var(--text);
    font: 600 var(--card-action-font, 14px)/1.2 var(--font); cursor: pointer;
    transition: background .15s, opacity .15s; touch-action: manipulation; }
  .ma-btn svg { font-size: 16px; }
  .ma-btn:not(:disabled):active { opacity: .8; }
  .ma-btn:disabled { color: var(--muted); opacity: .6; cursor: default; }
  /* The screen's one main action: neutral fill, bold label, faint edge (still distinct on --surface-2). */
  .ma-btn-primary { background: var(--btn-fill, var(--surface-2)); border-color: var(--btn-edge, color-mix(in srgb, var(--text) 12%, transparent)); }
  .ma-btn-ghost { padding-inline: 12px; background: transparent;
    border-color: transparent; color: var(--muted); font-weight: 500; }
  @media (hover: hover) {
    .ma-btn:not(:disabled):hover { background: var(--hover-wash, color-mix(in srgb, var(--text) 6%, transparent)); }
    .ma-btn.ma-btn-primary:not(:disabled):hover { background: var(--btn-fill-hover, color-mix(in srgb, var(--surface-2) 88%, var(--text))); }
    .ma-btn.ma-btn-ghost:not(:disabled):hover { color: var(--text); }
  }
  @media (any-pointer: coarse) { .ma-btn::after { content: ""; position: absolute; inset: -5px 0; } }
  @media (prefers-reduced-motion: reduce) { .ma-btn { transition: none; } }
  .ma-btn:focus-visible, .ma-card:focus-visible, .ma-input:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .ma-tab:focus-visible { outline: 2px solid var(--accent); outline-offset: -4px; border-radius: 8px; }
  /* A picker is as wide as its content; its label row carries the 44px touch height. */
  .ma-input { box-sizing: border-box; width: auto; max-width: 100%; height: 36px; padding: 0 10px; border-radius: 9px; border: 1px solid var(--border);
    background: var(--surface); color: var(--text); font: 14px var(--font); }
  @media (any-pointer: coarse) { .ma-input { font-size: 16px; } } /* stops iOS zooming in on focus */
  .ma-input:focus { border-color: var(--focus-edge, color-mix(in srgb, var(--text) 40%, var(--border))); }
  .rf-back { margin: 0 0 8px -10px; }
  .rf-report { font-size: 15px; line-height: 1.6; overflow-wrap: anywhere; }
  .rf-report h1 { font-size: 20px; letter-spacing: -0.01em; margin: 4px 0 12px; }
  .rf-report h2 { font-size: 16px; margin: 22px 0 8px; }
  .rf-report p, .rf-report ul, .rf-report ol { margin: 0 0 12px; }
  .rf-report li { margin: 4px 0; }
  .rf-report code { font-size: 13px; }
  .rf-chat { margin-top: 22px; height: 70vh; min-height: 420px; border-radius: 12px; overflow: hidden; border: 1px solid var(--border); }
  .rf-form { display: flex; flex-direction: column; gap: 20px; }
  .rf-form-section { border-top: 1px solid var(--border); padding-top: 15px; }
  .rf-form-section h3 { margin: 0 0 6px; font-size: 15px; font-weight: 680; }
  .rf-form-section > p { margin: 0 0 12px; }
  .rf-label { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 44px; font-size: 14px; font-weight: 600; }
  .rf-label > .ma-input { flex: 0 1 auto; min-width: 0; }
  .rf-hint { font-size: 13px; font-weight: 400; color: var(--muted); line-height: 1.5; }
  .rf-row { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
  .rf-status { font-size: 13px; color: var(--muted); }
  .rf-loading { padding: 40px 4px; text-align: center; color: var(--muted); font-size: 14px; }
`

const OUTCOME_LABELS = {
  asked: 'Proposed',
  resolved: 'Resolved since',
  joined: 'Same cause as another',
  explained: 'Explained',
}
// A proposal's latest recorded stage, shown in place of "Proposed".
const STAGE_LABELS = {
  revised: 'Proposal revised',
  approved: 'Approved',
  declined: 'Declined',
  implemented: 'Implemented',
  activated: 'Live',
  verified: 'Verified',
  resolved: 'Resolved since',
  lapsed: 'Lapsed',
}
const PROVIDERS = { claude: 'Claude', codex: 'Codex' }
const TABS = [['reports', 'Reports'], ['backlog', 'Backlog'], ['settings', 'Settings']]

function when(iso) {
  const at = new Date(iso)
  if (Number.isNaN(at.getTime())) return ''
  return at.toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
}

function api(token, path, options = {}) {
  return fetch(path, {
    ...options,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...options.headers },
  })
}

// Previews a chat read-only beside Reflection, so the owner can see where a
// friction happened and stay here; the preview's Open chat leads to the full
// chat, and a shell without the preview opens the full chat instead. App
// frames have an opaque origin, so `*` is required for this one hop; the shell
// accepts it only from this frame.
function openChat(chatId) {
  window.parent.postMessage({ type: 'moebius:open-chat', chatId, preview: true }, '*')
}

// The proposals chat opens in full: its card can be answered only there.
function openFullChat(chatId) {
  window.parent.postMessage({ type: 'moebius:open-chat', chatId }, '*')
}

// The live file; the runtime's cached copy only when offline. (Its cached read
// answers with the last-seen copy first, which hides new friction and reports.)
// Null means the file does not exist; a read that could not answer throws, so
// callers that remember results never mistake an outage for "no file".
async function readTextOrThrow(appId, token, path) {
  try {
    const r = await api(token, `/api/storage/apps/${appId}/${path}`, { cache: 'no-store' })
    if (r.status === 404) return null
    if (r.ok) return await r.text()
  } catch {}
  const cached = await window.mobius?.storage?.getText?.(path).catch(() => null)
  if (typeof cached === 'string') return cached
  throw new Error(`Could not read ${path}.`)
}

// For views that are refreshed often anyway: an unavailable file reads as absent.
function readText(appId, token, path) {
  return readTextOrThrow(appId, token, path).catch(() => null)
}

// Reports are read for the newest runs only; older ones load when opened.
// A refresh (every visibility change, and every 15 s while a run works) would
// otherwise read one file per run ever made.
const RECENT_REPORTS = 10

// Names of the saved reports, so older runs can say whether they have one
// without reading it. Null when the listing is unavailable.
async function reportNames(appId, token) {
  const names = new Set()
  let cursor = ''
  for (let page = 0; page < 20; page += 1) {
    const query = `limit=500${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`
    let body
    try {
      const r = await api(token, `/api/storage/apps-list/${appId}/reports/?${query}`, { cache: 'no-store' })
      if (r.status === 404) return names
      if (!r.ok) return null
      body = await r.json()
    } catch {
      return null
    }
    for (const entry of body?.entries || []) {
      if (entry?.type === 'file' && typeof entry?.name === 'string') names.add(entry.name)
    }
    cursor = body?.next_cursor || ''
    if (!cursor) return names
  }
  return null
}

// Runs (the chats the weekly job opened) with their reports, the friction log
// joined with outcomes, and the next run time. All reload together; while a
// run is working the view refreshes so its status and report appear.
// A run's `report` is its text, null when it has none, or undefined while not
// yet read; `hasReport` is known from the listing even before the read.
function useData(appId, token) {
  const [data, setData] = useState(null)
  const [failed, setFailed] = useState(false)
  const [olderReports] = useState(createOlderReports)
  const load = useCallback(async () => {
    const refresh = olderReports.start()
    try {
      const [chatsResponse, friction, outcomes, schedules, saved] = await Promise.all([
        api(token, '/api/app-chats'),
        readText(appId, token, 'friction.jsonl'),
        readText(appId, token, 'outcomes.jsonl'),
        api(token, '/api/apps/schedules').then((r) => (r.ok ? r.json() : [])).catch(() => []),
        reportNames(appId, token),
      ])
      if (!chatsResponse.ok) throw new Error(String(chatsResponse.status))
      const chats = await chatsResponse.json()
      const ordered = chats.filter(isRunChat)
        .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
      const recent = await Promise.all(ordered.slice(0, RECENT_REPORTS)
        .map((chat) => readText(appId, token, `reports/${chat.id}.md`)))
      if (!olderReports.applyRefresh(refresh)) return
      // Older runs are built after every await, so an on-demand read that
      // settled meanwhile is included rather than overwritten.
      const runs = ordered.map((chat, index) => (index < RECENT_REPORTS
        ? { ...chat, report: recent[index], hasReport: Boolean(recent[index]) }
        : { ...chat, ...olderReports.fields(chat.id, saved ? saved.has(`${chat.id}.md`) : null, refresh) }))
      const schedule = schedules.find((s) => s.id === Number(appId)) || null
      const proposalsChat = chats.find(isProposalsChat) || null
      setData({ runs, friction, outcomes, schedule, proposalsChat })
      setFailed(false)
    } catch {
      setFailed(true)
    }
  }, [appId, token, olderReports])
  const loadReport = useCallback(async (runId) => {
    const update = (patch) => setData((current) => current && {
      ...current,
      runs: current.runs.map((run) => (run.id === runId ? { ...run, ...patch } : run)),
    })
    update({ reportError: false })
    update(await olderReports.read(runId, () => readTextOrThrow(appId, token, `reports/${runId}.md`)))
  }, [appId, token, olderReports])
  useEffect(() => { load() }, [load])
  useEffect(() => {
    const onVisible = () => { if (document.visibilityState === 'visible') load() }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [load])
  const running = data?.runs.some((run) => run.running)
  useEffect(() => {
    if (!running) return undefined
    const timer = setInterval(load, 15000)
    return () => clearInterval(timer)
  }, [running, load])
  // Joined here so that a report read on demand updates the backlog too.
  const view = useMemo(() => data && {
    ...data, rows: frictionRows(data.friction, data.outcomes, data.runs),
  }, [data])
  return [view, failed, load, loadReport]
}

function statusLine({ runs, rows, schedule }) {
  const runTime = slotLabel(scheduleSlot(schedule))
  const parts = []
  if (runs.some((run) => run.running)) parts.push('Working now')
  const waiting = rows.filter((row) => !row.outcome).length
  if (waiting) parts.push(`${waiting} waiting`)
  if (runTime) parts.push(`Next run ${runTime}`)
  if (!parts.length) return 'All caught up'
  return parts.map((part, i) => <span key={i}>{i ? ' · ' : ''}{part}</span>)
}

function Header({ appId, status, hasTabs }) {
  return (
    <header className={`ma-header${hasTabs ? ' has-tabs' : ''}`}>
      <div className="ma-header-inner">
        <div className="ma-brand">
          <img className="ma-mark" src={`/api/apps/${appId}/icon?size=64`} alt="" aria-hidden="true" />
          <div className="ma-brand-text">
            <h1 className="ma-title">Reflection</h1>
            {status && <span className="ma-subtitle">{status}</span>}
          </div>
        </div>
      </div>
    </header>
  )
}

function Empty({ title, children }) {
  return (
    <div className="ma-empty">
      <div className="ma-empty-mark" aria-hidden="true"><Lightbulb /></div>
      <div className="ma-empty-title">{title}</div>
      <p className="ma-empty-text">{children}</p>
    </div>
  )
}

function RunChat({ chatId }) {
  const mount = useRef(null)
  useEffect(() => {
    let handle = null
    let gone = false
    Promise.resolve(window.mobius?.chat?.({ mount: mount.current, chatId, picker: false }))
      .then((h) => { if (gone) h?.destroy?.(); else handle = h })
      .catch(() => {})
    return () => { gone = true; handle?.destroy?.() }
  }, [chatId])
  return <div ref={mount} className="rf-chat" aria-label="Reflection chat" />
}

function Report({ run, onBack, backLabel, loadReport }) {
  const pending = run.report === undefined
  useEffect(() => { if (pending) loadReport(run.id) }, [pending, run.id, loadReport])
  const html = run.report ? DOMPurify.sanitize(marked.parse(run.report)) : ''
  return (
    <article>
      <button type="button" className="ma-btn ma-btn-ghost rf-back" onClick={onBack}><ArrowLeft /> {backLabel}</button>
      {html
        ? <div className="rf-report" dangerouslySetInnerHTML={{ __html: html }} />
        : pending && run.reportError
          ? (
            <div className="rf-report-error" role="alert">
              <p className="rf-quiet">This report could not be loaded.</p>
              <button type="button" className="ma-btn" onClick={() => loadReport(run.id)}>Try again</button>
            </div>
          )
          : pending
          ? <p className="rf-quiet" role="status">Loading report…</p>
          : <p className="rf-quiet">{run.running ? 'This run is still working. Its report will appear here.' : 'This run ended without a report.'}</p>}
      <RunChat chatId={run.id} />
    </article>
  )
}

function runTag(run, proposals) {
  if (run.needs_owner ?? run.awaiting_owner) return <span className="rf-tag is-accent">Needs your answer</span>
  if (run.running) return <span className="rf-tag">Working</span>
  if (!run.report && !run.hasReport) return <span className="rf-tag">No report</span>
  if (proposals.has(run.id)) return <span className="rf-tag is-accent">Fix proposed</span>
  return null
}

function Reports({ runs, rows, onOpen }) {
  const proposals = new Set(rows.filter((row) => row.outcome?.outcome === 'asked').map((row) => row.outcome.run))
  if (!runs.length) {
    return (
      <Empty title="No reports yet">
        When agents have logged friction, Reflection looks into it at the weekly
        run and reports here. It then brings the fixes it proposes
        to you in a chat, and makes only the ones you approve.
      </Empty>
    )
  }
  return (
    <ul className="rf-list rf-report-list" aria-label="Reports">
      {runs.map((run) => (
        <li key={run.id}>
          <button type="button" className="ma-card" data-rf-focus={run.id} onClick={() => onOpen(run)}>
            <div className="ma-card-main">
              <div className="ma-card-title">{reportHeadline(run.report) || run.title}</div>
              <div className="ma-card-sub">{runTag(run, proposals)}<span>{when(run.created_at)}</span></div>
            </div>
            <ChevronRight className="ma-card-chevron" aria-hidden="true" />
          </button>
        </li>
      ))}
    </ul>
  )
}

function FrictionItem({ row, run, onOpen }) {
  const chatId = row.call?.chat_id
  return (
    <li className="ma-card rf-item">
      <p className="rf-text">{row.friction}</p>
      <div className="ma-card-sub">
        {row.outcome && <span className="rf-tag is-accent">{STAGE_LABELS[row.stage] || OUTCOME_LABELS[row.outcome.outcome] || row.outcome.outcome}</span>}
        <span>{[when(row.at), PROVIDERS[row.call?.provider]].filter(Boolean).join(' · ')}</span>
      </div>
      {row.outcome?.note && <p className="rf-note">{row.outcome.note}</p>}
      {(chatId || run) && (
        <div className="rf-actions">
          {chatId && <button type="button" className="ma-btn ma-btn-ghost" onClick={() => openChat(chatId)}><Chat /> Where it happened</button>}
          {run && <button type="button" className="ma-btn ma-btn-ghost" data-rf-focus={row.id} onClick={() => onOpen(run)}><ChevronRight /> Report</button>}
        </div>
      )}
    </li>
  )
}

// Where proposals reach the owner: the weekly digest's chat, once it exists.
function ProposalsChatLink({ chat }) {
  if (!chat) return <p className="rf-quiet">Reflection brings these to you once a week in a Reflection proposals chat.</p>
  return (
    <div className="rf-proposals">
      <button type="button" className="ma-btn" onClick={() => openFullChat(chat.id)}><Chat /> Open proposals chat</button>
      {(chat.needs_owner ?? chat.awaiting_owner) && <span className="rf-tag is-accent">Needs your answer</span>}
    </div>
  )
}

// Limit the initial DOM without cutting off any of the log. Each lane keeps
// its own count and visible range so a long waiting queue cannot bury proposals.
const BACKLOG_PAGE_SIZE = 8

function Backlog({ runs, rows, runTime, proposalsChat, onOpen, shown, onShowMore }) {
  if (!rows.length) {
    return (
      <Empty title="No friction logged yet">
        Agents log friction here as it happens: a missing tool, a misleading
        error, an unclear instruction.
      </Empty>
    )
  }
  const { pending, decision, done, working } = backlogSections(rows, runs)
  const byId = new Map(runs.map((run) => [run.id, run]))
  const section = (key, title, list, empty, lead = null) => {
    const limit = shown[key] ?? BACKLOG_PAGE_SIZE
    const more = Math.min(BACKLOG_PAGE_SIZE, list.length - limit)
    return (
      <section className="rf-section" aria-label={title}>
        <h3>{title} <span className="rf-count">{list.length}</span></h3>
        {lead}
        {list.length
          ? <ul className="rf-list">{list.slice(0, limit).map((row) => (
            <FrictionItem key={row.id || row.at} row={row} run={byId.get(row.outcome?.run)} onOpen={onOpen} />
          ))}</ul>
          : <p className="rf-quiet">{empty}</p>}
        {more > 0 && (
          <button type="button" className="ma-btn ma-btn-ghost rf-more"
            aria-label={`Show ${more} more in ${title}`} onClick={() => onShowMore(key, limit + more)}>
            Show {more} more
          </button>
        )}
      </section>
    )
  }
  const proposals = section('decision', 'Fixes proposed', decision, 'No fixes proposed.',
    decision.length ? <ProposalsChatLink chat={proposalsChat} /> : null)
  return (
    <>
      {decision.length > 0 && proposals}
      {section(
        'pending', working ? 'Being worked on now' : 'Waiting for the next run',
        pending,
        runTime ? `Nothing waiting. The next run is at ${runTime}.` : 'Nothing waiting.',
      )}
      {decision.length === 0 && proposals}
      {section('done', 'Done', done, 'Nothing settled yet.')}
    </>
  )
}

function Settings({ appId, token, schedule, pendingCount, running, onChange }) {
  const [models, setModels] = useState([])
  const [agent, setAgent] = useState('')
  const [time, setTime] = useState(scheduleSlot(schedule)?.time || '06:00')
  const [day, setDay] = useState(scheduleSlot(schedule)?.day ?? 1)
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false)
  const [agentStatus, setAgentStatus] = useState('loading')
  const [agentAttempt, setAgentAttempt] = useState(0)
  // The time is shown and saved in the schedule's own zone; a schedule without
  // one takes this device's zone.
  const timezone = (schedule?.zone_cron && schedule.timezone)
    || Intl.DateTimeFormat().resolvedOptions().timeZone

  useEffect(() => {
    let active = true
    setAgentStatus('loading')
    Promise.all([
      api(token, '/api/auth/providers/status').then((r) => (r.ok ? r.json() : {})).catch(() => ({})),
      api(token, '/api/auth/providers/models').then((r) => (r.ok ? r.json() : {})).catch(() => ({})),
      readTextOrThrow(appId, token, 'settings.json'),
    ]).then(([connected, catalog, rawSettings]) => {
      if (!active) return
      const settings = rawSettings === null ? null : JSON.parse(rawSettings)
      setModels(Object.keys(PROVIDERS)
        .filter((provider) => connected?.[provider]?.configured && Array.isArray(catalog?.[provider]))
        .map((provider) => ({ provider, models: catalog[provider].filter((m) => typeof m?.id === 'string') })))
      setAgent(settings?.provider ? `${settings.provider}:${settings.model || ''}` : '')
      setAgentStatus('ready')
    }).catch(() => {
      if (active) setAgentStatus('error')
    })
    return () => { active = false }
  }, [appId, token, agentAttempt])

  const save = async () => {
    if (agentStatus !== 'ready') return
    setBusy(true)
    setStatus('Saving…')
    // Model ids may themselves contain a colon; only the first one separates.
    const cut = agent.indexOf(':')
    const [provider, model] = cut > 0 ? [agent.slice(0, cut), agent.slice(cut + 1)] : [null, null]
    try {
      await window.mobius.storage.set('settings.json', { provider: provider || null, model: model || null })
      const r = await api(token, `/api/apps/${appId}/schedule`, {
        method: 'POST', body: JSON.stringify({ cron: weeklyCron(day, time), timezone }),
      })
      setStatus(r.ok ? 'Saved.' : 'The time could not be saved. Try again.')
      if (r.ok) onChange()
    } catch {
      setStatus('Could not save. Try again.')
    }
    setBusy(false)
  }

  const runNow = async () => {
    setBusy(true)
    const r = await api(token, `/api/apps/${appId}/run-job`, { method: 'POST' }).catch(() => null)
    setStatus(r?.ok ? 'Started. The run appears under Reports in a moment.' : 'Could not start a run.')
    setBusy(false)
    if (r?.ok) setTimeout(onChange, 4000)
  }

  return (
    <div className="rf-form">
      <div className="rf-intro">
        <h2>Settings</h2>
        <p>Choose when Reflection reviews the backlog and which agent it uses.</p>
      </div>
      <section className="rf-form-section" aria-labelledby="rf-schedule-heading">
        <h3 id="rf-schedule-heading">Weekly schedule</h3>
        <p className="rf-hint">Reflection skips weeks with nothing new to review.</p>
        <div>
          <label className="rf-label">
            Run day
            <select className="ma-input" value={day} onChange={(e) => setDay(Number(e.target.value))}>
              {DAYS.map((name, index) => <option key={name} value={index}>{name}</option>)}
            </select>
          </label>
          <label className="rf-label">
            <span>Run time <span className="rf-hint">{timezone}</span></span>
            <input className="ma-input" type="time" value={time} onChange={(e) => setTime(e.target.value)} />
          </label>
        </div>
      </section>
      <section className="rf-form-section" aria-labelledby="rf-agent-heading">
        <h3 id="rf-agent-heading">Background agent</h3>
        <p className="rf-hint">Automatic follows the background-agent order in Möbius Settings.</p>
        <label className="rf-label">
          Agent
          <select className="ma-input" value={agent}
            disabled={agentStatus !== 'ready'} onChange={(e) => setAgent(e.target.value)}>
            <option value="">Automatic</option>
            {agent && !models.some(group => group.models.some(model => `${group.provider}:${model.id}` === agent))
              && <option value={agent}>{agent.slice(agent.indexOf(':') + 1) || agent.split(':')[0]} (saved choice)</option>}
            {models.map((group) => (
              <optgroup key={group.provider} label={PROVIDERS[group.provider]}>
                {group.models.map((m) => <option key={m.id} value={`${group.provider}:${m.id}`}>{m.name || m.id}</option>)}
              </optgroup>
            ))}
          </select>
        </label>
        {agentStatus === 'loading' && <p className="rf-quiet" role="status">Loading your agent settings…</p>}
        {agentStatus === 'error' && <div className="rf-row" role="status">
          <p className="rf-quiet">Could not load your saved agent.</p>
          <button type="button" className="ma-btn ma-btn-ghost" onClick={() => setAgentAttempt(n => n + 1)}>Retry</button>
        </div>}
      </section>
      <div className="rf-row">
        <button type="button" className="ma-btn ma-btn-primary" onClick={save} disabled={busy || agentStatus !== 'ready'}>Save settings</button>
        <button type="button" className="ma-btn" onClick={runNow} disabled={busy || running || !pendingCount}>
          <Play /> {running ? 'Running' : `Run now${pendingCount ? ` (${pendingCount} waiting)` : ''}`}
        </button>
        <span className="rf-status" role="status">{status}</span>
      </div>
    </div>
  )
}

export default function App({ appId, token }) {
  const nav = window.mobius?.nav
  const [tab, setTab] = useState(() => {
    const saved = typeof nav?.setLocation === 'function' ? nav.location?.tab : null
    return TABS.some(([id]) => id === saved) ? saved : 'reports'
  })
  const [openId, setOpenId] = useState(null)
  const [shown, setShown] = useState({})
  const [data, failed, reload, loadReport] = useData(appId, token)
  const scroll = useRef(null)
  const positions = useRef({})
  const tabs = useRef({})
  const backTarget = useRef(null)
  useEffect(() => { nav?.setLocation?.({ tab }) }, [nav, tab])
  useEffect(() => { if (data || failed) window.mobius?.signal?.('app_ready') }, [data, failed])

  const open = data?.runs.find((run) => run.id === openId)
  const page = open ? open.id : tab
  useLayoutEffect(() => {
    if (scroll.current) scroll.current.scrollTop = positions.current[page] ?? 0
    if (!openId && backTarget.current) {
      // The list remounts after the reader; restore a keyboard user's anchor.
      const target = Array.from(scroll.current?.querySelectorAll('[data-rf-focus]') || [])
        .find(node => node.dataset.rfFocus === backTarget.current)
      target?.focus({ preventScroll: true })
      backTarget.current = null
    }
  }, [page, openId])

  const rememberPosition = () => {
    if (scroll.current) positions.current[page] = scroll.current.scrollTop
  }
  const pickTab = (next) => {
    if (next === tab) return
    rememberPosition()
    setTab(next)
  }
  const tabKey = (event, index) => {
    const count = TABS.length
    const next = event.key === 'ArrowRight' ? (index + 1) % count
      : event.key === 'ArrowLeft' ? (index + count - 1) % count
        : event.key === 'Home' ? 0 : event.key === 'End' ? count - 1 : null
    if (next === null) return
    event.preventDefault()
    const id = TABS[next][0]
    pickTab(id)
    tabs.current[id]?.focus()
  }
  const openRun = (run) => {
    rememberPosition()
    backTarget.current = document.activeElement?.dataset.rfFocus || null
    setOpenId(run.id)
  }

  let body
  if (!data) {
    body = failed
      ? (
        <div className="ma-empty">
          <div className="ma-empty-title">Couldn’t load Reflection</div>
          <p className="ma-empty-text">Check your connection and try again.</p>
          <button type="button" className="ma-btn" onClick={reload}><Reload /> Try again</button>
        </div>
      )
      : <p className="rf-loading" role="status">Loading…</p>
  } else if (open) {
    body = <Report run={open} loadReport={loadReport} backLabel={tab === 'backlog' ? 'Backlog' : 'Reports'}
      onBack={() => { setOpenId(null); reload() }} />
  } else if (tab === 'reports') {
    body = <>
      <div className="rf-intro"><h2>Reports</h2><p>What Reflection investigated and what it found.</p></div>
      <Reports runs={data.runs} rows={data.rows} onOpen={openRun} />
    </>
  } else if (tab === 'backlog') {
    body = <>
      <div className="rf-intro"><h2>Backlog</h2><p>Review proposed fixes, see what is waiting, and revisit resolved issues.</p></div>
      <Backlog runs={data.runs} rows={data.rows} runTime={slotLabel(scheduleSlot(data.schedule))} proposalsChat={data.proposalsChat}
        onOpen={openRun} shown={shown} onShowMore={(key, limit) => setShown(current => ({ ...current, [key]: limit }))} />
    </>
  } else {
    body = <Settings appId={appId} token={token} schedule={data.schedule}
      pendingCount={data.rows.filter((row) => !row.outcome).length}
      running={data.runs.some((run) => run.running)} onChange={reload} />
  }

  return (
    <div className="ma-root">
      <style>{CSS}</style>
      <Header appId={appId} status={data && statusLine(data)} hasTabs={Boolean(data && !open)} />
      <main className="rf-page">
        {data && !open && (
          <div className="rf-tabs">
            <div className="ma-tabs" role="tablist" aria-label="View">
              {TABS.map(([id, label], index) => (
                <button key={id} type="button" role="tab" id={`rf-tab-${id}`} aria-controls="rf-panel"
                  ref={node => { tabs.current[id] = node }}
                  tabIndex={tab === id ? 0 : -1} aria-selected={tab === id}
                  className={`ma-tab${tab === id ? ' is-active' : ''}`}
                  onKeyDown={event => tabKey(event, index)} onClick={() => pickTab(id)}>
                  {label}
                </button>
              ))}
            </div>
          </div>
        )}
        <div ref={scroll} className="rf-scroll" tabIndex={0} aria-label="Reflection content">
          <div className="rf-content" role={data && !open ? 'tabpanel' : undefined}
            id={data && !open ? 'rf-panel' : undefined} aria-labelledby={data && !open ? `rf-tab-${tab}` : undefined}>
            {body}
          </div>
        </div>
      </main>
    </div>
  )
}
