// Reflection: each run's report (with its chat), the friction backlog and the
// weekly proposals chat where the owner approves fixes, and when and with
// which agent it runs.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { marked } from 'marked'
import DOMPurify from 'dompurify'
import { Chat, ChevronRight, Lightbulb, Play } from '@openai/apps-sdk-ui/components/Icon'
import {
  Alert,
  AppHeader,
  AppIcon,
  AppShell,
  Button,
  Card,
  ContentContainer,
  EmptyState,
  ErrorState,
  Field,
  Input,
  List,
  ListRow,
  LoadingState,
  PageHeader,
  Section,
  Select,
  Stack,
  StatusIndicator,
  Tab,
  Tabs,
} from '@mobius/ui'
import { backlogSections, createOlderReports, frictionRows, isProposalsChat, isRunChat, reportHeadline } from './friction.js'
import { DAYS, scheduleSlot, slotLabel, weeklyCron } from './schedule.js'

// Everything around the report is a part of the Möbius UI Kit; these rules
// cover only what is the app's own: plain rows, settings with the picker beside
// its name, the report's text and the chat below it.
const CSS = `
  /* Lists are plain rows split by inset hairlines, with no box around them: the
     text stays on the page's line and only the hover wash reaches past it. */
  .rf-rows { margin-inline: calc(-1 * var(--m-space-3, 12px)); }
  .rf-rows > li { position: relative; }
  .rf-rows > li + li::before { content: ''; position: absolute; top: 0; left: var(--m-space-3, 12px); right: var(--m-space-3, 12px);
    border-top: 1px solid var(--border-light, var(--border)); }
  /* backlog notes are the same plain rows, with controls of their own */
  .rf-notes > .m-card.rf-note { padding: 14px 0; border: 0; border-radius: 0; }
  .rf-note .m-row__subtitle { white-space: normal; }
  .rf-notes > .m-card.rf-note + .rf-note { border-top: 1px solid var(--border-light, var(--border)); }
  /* the first tab's word, not its button, starts on the page's line */
  .rf-tabs .m-tabs__list { overflow: visible; }
  .rf-tabs .m-tabs__tab:first-child { margin-left: -12px; }
  .rf-setting.m-field { flex-direction: row; align-items: center; justify-content: space-between; gap: var(--m-space-3, 12px); min-height: var(--m-touch-min, 44px); }
  .rf-setting .m-field__label { flex: none; }
  .rf-setting .m-field__hint { display: inline; }
  .rf-setting .m-input, .rf-setting .m-select { flex: 0 1 auto; width: auto; min-width: 0; min-height: var(--m-control-md, 36px); padding-block: 6px; }
  /* A long time zone wraps under "Run time"; the time itself always shows. */
  .rf-setting .m-field__label:has(.m-field__hint) { flex: 0 1 auto; }
  .rf-setting .m-input { flex: none; }
  .rf-text { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
  .rf-actions { display: flex; flex-wrap: wrap; gap: 4px; margin: 0 0 -4px -14px; }
  /* These reach the edge of the scroll area, which would cut a ring drawn outside them. */
  .rf-actions .m-btn:focus-visible, .m-app__body > .m-container:focus-visible { outline-offset: -2px; }
  .rf-report { font-size: var(--m-text-read, 15px); line-height: 1.6; overflow-wrap: anywhere; }
  .rf-report h1 { font-size: 20px; letter-spacing: -0.01em; margin: 4px 0 12px; }
  .rf-report h2 { font-size: 16px; margin: 22px 0 8px; }
  .rf-report p, .rf-report ul, .rf-report ol { margin: 0 0 12px; }
  .rf-report ul, .rf-report ol { padding-left: 22px; }
  .rf-report li { margin: 4px 0; }
  .rf-report code { font-size: 13px; }
  .rf-report pre { overflow-x: auto; margin: 0 0 12px; }
  .rf-chat { margin-top: 22px; height: 70vh; min-height: 420px; border-radius: var(--m-radius-card, 12px); overflow: hidden; border: 1px solid var(--border); }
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
// Amber waits for the owner, a declined or lapsed fix is just quiet.
const STAGE_STATE = { asked: 'waiting', revised: 'waiting', approved: 'running', declined: 'idle', lapsed: 'idle' }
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

function Report({ run, loadReport }) {
  const pending = run.report === undefined
  useEffect(() => { if (pending) loadReport(run.id) }, [pending, run.id, loadReport])
  const html = run.report ? DOMPurify.sanitize(marked.parse(run.report)) : ''
  return (
    <article>
      {html
        ? <div className="rf-report" dangerouslySetInnerHTML={{ __html: html }} />
        : pending && run.reportError
          ? (
            <Alert tone="danger" actions={<Button size="sm" onClick={() => loadReport(run.id)}>Try again</Button>}>
              This report could not be loaded.
            </Alert>
          )
          : pending
          ? <LoadingState label="Loading report…" />
          : <p className="m-section__description">{run.running ? 'This run is still working. Its report will appear here.' : 'This run ended without a report.'}</p>}
      <RunChat chatId={run.id} />
    </article>
  )
}

// A run's state in the kit's words: amber waits for the owner.
function runState(run, proposals) {
  if (run.needs_owner ?? run.awaiting_owner) return ['waiting', 'Needs your answer']
  if (run.running) return ['running', 'Working']
  if (!run.report && !run.hasReport) return ['idle', 'No report']
  if (proposals.has(run.id)) return ['waiting', 'Fix proposed']
  return null
}

function Reports({ runs, rows, onOpen }) {
  const proposals = new Set(rows.filter((row) => row.outcome?.outcome === 'asked').map((row) => row.outcome.run))
  if (!runs.length) {
    return (
      <EmptyState icon={<Lightbulb />} title="No reports yet">
        When agents have logged friction, Reflection looks into it at the weekly
        run and reports here. It then brings the fixes it proposes
        to you in a chat, and makes only the ones you approve.
      </EmptyState>
    )
  }
  return (
    <List className="rf-rows" label="Reports">
      {runs.map((run) => {
        const state = runState(run, proposals)
        return (
          <ListRow key={run.id} data-rf-focus={run.id} wrap chevron onClick={() => onOpen(run)}
            title={reportHeadline(run.report) || run.title}
            subtitle={<>{state && <><StatusIndicator state={state[0]} label={state[1]} /> · </>}{when(run.created_at)}</>} />
        )
      })}
    </List>
  )
}

function FrictionItem({ row, run, onOpen }) {
  const chatId = row.call?.chat_id
  const outcome = row.outcome?.outcome
  const stage = row.stage || outcome
  return (
    <Card as="li" variant="plain" className="rf-note">
      <p className="rf-text">{row.friction}</p>
      <div className="m-row__subtitle">
        {outcome && <><StatusIndicator state={STAGE_STATE[stage] || 'success'} label={STAGE_LABELS[row.stage] || OUTCOME_LABELS[outcome] || outcome} /> · </>}
        {[when(row.at), PROVIDERS[row.call?.provider]].filter(Boolean).join(' · ')}
      </div>
      {row.outcome?.note && <p className="m-card__body">{row.outcome.note}</p>}
      {(chatId || run) && (
        <div className="rf-actions">
          {chatId && <Button variant="ghost" size="sm" icon={<Chat />} onClick={() => openChat(chatId)}>Where it happened</Button>}
          {run && <Button variant="ghost" size="sm" data-rf-focus={row.id} iconEnd={<ChevronRight />} onClick={() => onOpen(run)}>Report</Button>}
        </div>
      )}
    </Card>
  )
}

// Where proposals reach the owner: the weekly digest's chat, once it exists.
function ProposalsChatLink({ chat }) {
  if (!chat) return <p className="m-section__description">Reflection brings these to you once a week in a Reflection proposals chat.</p>
  return (
    <Stack direction="row" gap={3} align="center">
      <Button variant="outline" size="sm" icon={<Chat />} onClick={() => openFullChat(chat.id)}>Open proposals chat</Button>
      {(chat.needs_owner ?? chat.awaiting_owner) && <StatusIndicator state="waiting" label="Needs your answer" />}
    </Stack>
  )
}

// Limit the initial DOM without cutting off any of the log. Each lane keeps
// its own count and visible range so a long waiting queue cannot bury proposals.
const BACKLOG_PAGE_SIZE = 8

function Backlog({ runs, rows, runTime, proposalsChat, onOpen, shown, onShowMore }) {
  if (!rows.length) {
    return (
      <EmptyState icon={<Lightbulb />} title="No friction logged yet">
        Agents log friction here as it happens: a missing tool, a misleading
        error, an unclear instruction.
      </EmptyState>
    )
  }
  const { pending, decision, done, working } = backlogSections(rows, runs)
  const byId = new Map(runs.map((run) => [run.id, run]))
  const section = (key, title, list, empty, lead = null) => {
    const limit = shown[key] ?? BACKLOG_PAGE_SIZE
    const more = Math.min(BACKLOG_PAGE_SIZE, list.length - limit)
    return (
      <Section title={`${title} · ${list.length}`} aria-label={title}>
        {lead}
        {list.length
          ? <Stack as="ul" gap={0} className="rf-notes" aria-label={title}>{list.slice(0, limit).map((row) => (
            <FrictionItem key={row.id || row.at} row={row} run={byId.get(row.outcome?.run)} onOpen={onOpen} />
          ))}</Stack>
          : <p className="m-section__description">{empty}</p>}
        {more > 0 && (
          <div>
            <Button variant="outline" size="sm" aria-label={`Show ${more} more in ${title}`} onClick={() => onShowMore(key, limit + more)}>
              Show {more} more
            </Button>
          </div>
        )}
      </Section>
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
    <Stack gap={6}>
      <Section aria-label="Weekly schedule" title="Weekly schedule" description="Reflection skips weeks with nothing new to review.">
        <div>
          <Field className="rf-setting" label="Run day">
            <Select value={day} onChange={(e) => setDay(Number(e.target.value))}>
              {DAYS.map((name, index) => <option key={name} value={index}>{name}</option>)}
            </Select>
          </Field>
          <Field className="rf-setting" label={<>Run time <span className="m-field__hint">{timezone}</span></>}>
            <Input type="time" value={time} onChange={(e) => setTime(e.target.value)} />
          </Field>
        </div>
      </Section>
      <Section aria-label="Background agent" title="Background agent" description="Automatic follows the background-agent order in Möbius Settings.">
        <Field className="rf-setting" label="Agent">
          <Select value={agent}
            disabled={agentStatus !== 'ready'} onChange={(e) => setAgent(e.target.value)}>
            <option value="">Automatic</option>
            {agent && !models.some(group => group.models.some(model => `${group.provider}:${model.id}` === agent))
              && <option value={agent}>{agent.slice(agent.indexOf(':') + 1) || agent.split(':')[0]} (saved choice)</option>}
            {models.map((group) => (
              <optgroup key={group.provider} label={PROVIDERS[group.provider]}>
                {group.models.map((m) => <option key={m.id} value={`${group.provider}:${m.id}`}>{m.name || m.id}</option>)}
              </optgroup>
            ))}
          </Select>
        </Field>
        {agentStatus === 'loading' && <p className="m-section__description" role="status">Loading your agent settings…</p>}
        {agentStatus === 'error' && (
          <Alert tone="warning" actions={<Button size="sm" onClick={() => setAgentAttempt(n => n + 1)}>Retry</Button>}>
            Could not load your saved agent.
          </Alert>
        )}
      </Section>
      <Stack direction="row" gap={2} align="center">
        <Button onClick={save} disabled={busy || agentStatus !== 'ready'}>Save settings</Button>
        <Button variant="outline" icon={<Play />} onClick={runNow} disabled={busy || running || !pendingCount}>
          {running ? 'Running' : `Run now${pendingCount ? ` (${pendingCount} waiting)` : ''}`}
        </Button>
        <span className="m-section__description" role="status">{status}</span>
      </Stack>
    </Stack>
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
  const openRun = (run) => {
    rememberPosition()
    backTarget.current = document.activeElement?.dataset.rfFocus || null
    setOpenId(run.id)
  }

  const closeReport = () => { setOpenId(null); reload() }

  let body
  if (!data) {
    body = failed
      ? <ErrorState title="Couldn’t load Reflection" onRetry={reload}>Check your connection and try again.</ErrorState>
      : <LoadingState />
  } else if (open) {
    body = <>
      <PageHeader large title="Report" description={when(open.created_at)} />
      <Report run={open} loadReport={loadReport} />
    </>
  } else if (tab === 'reports') {
    body = <>
      <PageHeader title="Reports" description="What Reflection investigated and what it found." />
      <Reports runs={data.runs} rows={data.rows} onOpen={openRun} />
    </>
  } else if (tab === 'backlog') {
    body = <>
      <PageHeader title="Backlog" description="Review proposed fixes, see what is waiting, and revisit resolved issues." />
      <Backlog runs={data.runs} rows={data.rows} runTime={slotLabel(scheduleSlot(data.schedule))} proposalsChat={data.proposalsChat}
        onOpen={openRun} shown={shown} onShowMore={(key, limit) => setShown(current => ({ ...current, [key]: limit }))} />
    </>
  } else {
    body = <>
      <PageHeader title="Settings" description="Choose when Reflection reviews the backlog and which agent it uses." />
      <Settings appId={appId} token={token} schedule={data.schedule}
        pendingCount={data.rows.filter((row) => !row.outcome).length}
        running={data.runs.some((run) => run.running)} onChange={reload} />
    </>
  }

  const tabbed = data && !open
  return (
    <AppShell
      bodyRef={scroll}
      header={(
        <AppHeader
          title="Reflection"
          subtitle={data && statusLine(data)}
          back={open ? { label: tab === 'backlog' ? 'Backlog' : 'Reports', onClick: closeReport } : undefined}
          icon={<AppIcon name="Reflection" src={`/api/apps/${appId}/icon?size=64`} size={34} />}
        >
          {tabbed && (
            <Tabs className="rf-tabs" label="View" idPrefix="rf" value={tab} onChange={pickTab}>
              {TABS.map(([id, label]) => <Tab key={id} value={id}>{label}</Tab>)}
            </Tabs>
          )}
        </AppHeader>
      )}
    >
      <style>{CSS}</style>
      <ContentContainer role={tabbed ? 'tabpanel' : 'region'} tabIndex={0} aria-label={tabbed ? undefined : 'Reflection content'}
        id={tabbed ? `rf-panel-${tab}` : undefined} aria-labelledby={tabbed ? `rf-tab-${tab}` : undefined}>
        {body}
      </ContentContainer>
    </AppShell>
  )
}
