import assert from 'node:assert/strict'
import test from 'node:test'
import { backlogSections, createOlderReports, frictionRows, isProposalsChat, isRunChat, reportHeadline } from '../friction.js'

const line = (value) => JSON.stringify(value)

test('friction is listed newest first with its outcome, if any', () => {
  const friction = [
    line({ id: 'a', at: '2026-09-25T10:00:00Z', friction: 'first' }),
    line({ id: 'b', at: '2026-09-26T09:00:00Z', friction: 'second' }),
  ].join('\n')
  const outcomes = line({ friction_id: 'a', outcome: 'explained', note: 'One-off.' })

  const rows = frictionRows(friction, outcomes)

  assert.deepEqual(rows.map((row) => [row.id, row.outcome?.outcome ?? null]), [
    ['b', null], ['a', 'explained'],
  ])
})

test('missing files and half-written lines are simply skipped', () => {
  assert.deepEqual(frictionRows(undefined, null), [])
  const rows = frictionRows(`${line({ id: 'a', at: 'x', friction: 'ok' })}\n{"id":"b","fri`, '')
  assert.deepEqual(rows.map((row) => row.id), ['a'])
})

test('only chats the daily job opened are runs', () => {
  assert.equal(isRunChat({ scope: 'run-20260926T065626' }), true)
  assert.equal(isRunChat({ scope: null }), false)
  assert.equal(isRunChat({ scope: 'panel' }), false)
})

test('a report is headed by its first heading', () => {
  assert.equal(reportHeadline('# Two fixes worth making\n\nBody'), 'Two fixes worth making')
  assert.equal(reportHeadline('no heading'), '')
  assert.equal(reportHeadline(null), '')
})

test('the backlog separates waiting work, reported proposals, and what is done', () => {
  const rows = [
    { id: 'a', outcome: null },
    { id: 'b', outcome: { outcome: 'asked', run: 'r2' } },
    { id: 'c', outcome: { outcome: 'asked', run: 'r1' } },
    { id: 'd', outcome: { outcome: 'explained', run: 'r1' } },
  ]
  const runs = [
    { id: 'r1', awaiting_owner: false, report: '# done' },
    { id: 'r2', awaiting_owner: true, report: '# asks' },
  ]
  const sections = backlogSections(rows, runs)
  assert.deepEqual(
    [sections.pending, sections.decision, sections.done].map((list) => list.map((row) => row.id)),
    [['a'], ['b', 'c'], ['d']],
  )
  assert.equal(sections.working, false)
  assert.equal(backlogSections(rows, [...runs, { id: 'r3', running: true }]).working, true)
})

test('a reportless outcome stays visible as waiting after an interrupted run', () => {
  const friction = line({ id: 'a', friction: 'example' })
  const outcomes = line({ friction_id: 'a', outcome: 'asked', run: 'lost-report' })
  const visible = frictionRows(friction, outcomes, [{ id: 'lost-report', report: null }])
  assert.equal(visible[0].outcome, null)
  assert.deepEqual(backlogSections(visible, []).pending.map((row) => row.id), ['a'])
  assert.equal(frictionRows(friction, outcomes, [{ id: 'lost-report', report: '# Proposal' }])[0].outcome.outcome, 'asked')
})

test('a later orphan outcome does not hide an earlier reported outcome', () => {
  const friction = line({ id: 'a', friction: 'example' })
  const outcomes = [
    line({ friction_id: 'a', outcome: 'explained', run: 'complete' }),
    line({ friction_id: 'a', outcome: 'asked', run: 'lost-report' }),
  ].join('\n')
  assert.equal(frictionRows(friction, outcomes, [{ id: 'complete', report: '# Done' }])[0].outcome.outcome, 'explained')
})

test('proposal lifecycle events never become friction outcomes in the backlog', () => {
  const friction = line({ id: 'a', friction: 'example' })
  const outcomes = [
    line({ friction_id: 'a', outcome: 'asked', run: 'complete' }),
    line({ kind: 'proposal_event', proposal_id: 'a', friction_id: 'a', stage: 'approved' }),
  ].join('\n')
  const rows = frictionRows(friction, outcomes, [{ id: 'complete', report: '# Proposal' }])
  assert.equal(rows[0].outcome.outcome, 'asked')
  assert.equal(rows[0].stage, 'approved')
  // Approved is not finished: it stays with the proposed fixes.
  assert.deepEqual(backlogSections(rows, []).decision.map((row) => row.id), ['a'])
})

test('a declined, verified or already-resolved proposal leaves the proposed fixes', () => {
  const friction = ['a', 'b', 'c', 'd'].map((id) => line({ id, friction: id })).join('\n')
  const outcomes = [
    ...['a', 'b', 'c', 'd'].map((id) => line({ friction_id: id, outcome: 'asked', run: 'r' })),
    line({ kind: 'proposal_event', proposal_id: 'a', stage: 'declined' }),
    line({ kind: 'proposal_event', proposal_id: 'b', stage: 'implemented' }),
    line({ kind: 'proposal_event', proposal_id: 'b', stage: 'verified' }),
    line({ kind: 'proposal_event', proposal_id: 'c', stage: 'resolved' }),
  ].join('\n')
  const rows = frictionRows(friction, outcomes, [{ id: 'r', report: '# R' }])
  const sections = backlogSections(rows, [])
  assert.deepEqual(sections.decision.map((row) => row.id), ['d'])
  assert.deepEqual(sections.done.map((row) => [row.id, row.stage]), [['c', 'resolved'], ['b', 'verified'], ['a', 'declined']])
  const built = frictionRows(friction, `${outcomes}\n${line({ kind: 'proposal_event', proposal_id: 'd', stage: 'activated' })}`, [])
  assert.deepEqual(backlogSections(built, []).decision, [])
})

test('only the weekly digest chat is the proposals chat', () => {
  assert.equal(isProposalsChat({ scope: 'proposals' }), true)
  assert.equal(isProposalsChat({ scope: 'run-20260926T065626' }), false)
  assert.equal(isProposalsChat(null), false)
})

test('an outcome stays joined to an older run whose report is not loaded yet', () => {
  const friction = line({ id: 'a', at: '2026-09-25T10:00:00Z', friction: 'first' })
  const outcomes = [
    line({ friction_id: 'a', outcome: 'asked', run: 'old' }),
  ].join('\n')
  const unloaded = [{ id: 'old', report: undefined, hasReport: true }]
  assert.equal(frictionRows(friction, outcomes, unloaded)[0].outcome?.run, 'old')
  const missing = [{ id: 'old', report: null, hasReport: false }]
  assert.equal(frictionRows(friction, outcomes, missing)[0].outcome, null)
})

test('a failed older-report read keeps offering a retry after a refresh', async () => {
  const older = createOlderReports()
  assert.equal(older.fields('run-1', true).report, undefined)
  const failed = await older.read('run-1', async () => { throw new Error('offline') })
  assert.deepEqual(failed, { report: undefined, hasReport: true, reportError: true })
  // A refresh rebuilds the run from what was remembered.
  assert.equal(older.fields('run-1', true).reportError, true)
  assert.equal(older.fields('run-1', null).reportError, true)

  const loaded = await older.read('run-1', async () => '# Report')
  assert.deepEqual(loaded, { report: '# Report', hasReport: true, reportError: false })
  assert.deepEqual(older.fields('run-1', true), loaded)
})

test('a remembered "no report" gives way once the listing has the report', async () => {
  const older = createOlderReports()
  await older.read('run-2', async () => null)
  assert.deepEqual(older.fields('run-2', null), { report: null, hasReport: false, reportError: false })
  assert.deepEqual(older.fields('run-2', false), { report: null, hasReport: false, reportError: false })
  // The report appears later: the run is shown as having one, and is read again when opened.
  assert.deepEqual(older.fields('run-2', true), { report: undefined, hasReport: true, reportError: false })
})

test('a negative listing preserves known absence through an outage until a report appears', async () => {
  const older = createOlderReports()
  const friction = line({ id: 'a', friction: 'example' })
  const outcomes = line({ friction_id: 'a', outcome: 'asked', run: 'old' })
  const absent = { report: null, hasReport: false, reportError: false }
  assert.deepEqual(await older.read('old', async () => null), absent)

  // Refresh first confirms absence, then cannot list reports at all.
  for (const listed of [false, null]) {
    const run = { id: 'old', ...older.fields('old', listed) }
    assert.deepEqual(run, { id: 'old', ...absent })
    const rows = frictionRows(friction, outcomes, [run])
    assert.equal(rows[0].outcome, null)
    assert.deepEqual(backlogSections(rows, [run]).pending.map((row) => row.id), ['a'])
  }

  // A positive listing restores the outcome without eagerly reading the text.
  const revived = { id: 'old', ...older.fields('old', true) }
  assert.deepEqual(revived, { id: 'old', report: undefined, hasReport: true, reportError: false })
  assert.equal(frictionRows(friction, outcomes, [revived])[0].outcome.outcome, 'asked')
  const loaded = await older.read('old', async () => '# Report')
  assert.deepEqual(loaded, { report: '# Report', hasReport: true, reportError: false })
  assert.deepEqual(older.fields('old', null), loaded)
})

test('an unread older run is assumed to have a report until the listing says otherwise', () => {
  const older = createOlderReports()
  assert.equal(older.fields('run-3', null).hasReport, true)
  assert.equal(older.fields('run-3', false).hasReport, false)
})

test('a positive listing supersedes absence even when the on-demand read fails', async () => {
  const older = createOlderReports()
  const friction = line({ id: 'a', friction: 'example' })
  const outcomes = line({ friction_id: 'a', outcome: 'asked', run: 'old' })
  assert.equal(older.fields('old', false).hasReport, false)
  assert.equal(older.fields('old', true).hasReport, true)

  const failed = await older.read('old', async () => { throw new Error('offline') })
  assert.deepEqual(failed, { report: undefined, hasReport: true, reportError: true })
  assert.deepEqual(older.fields('old', null), failed)
  const runs = [{ id: 'old', ...failed }]
  const rows = frictionRows(friction, outcomes, runs)
  assert.equal(rows[0].outcome.outcome, 'asked')
  assert.deepEqual(backlogSections(rows, runs).pending, [])

  const loaded = await older.read('old', async () => '# Report')
  assert.deepEqual(loaded, { report: '# Report', hasReport: true, reportError: false })
  assert.deepEqual(older.fields('old', true), loaded)
  assert.deepEqual(older.fields('old', null), loaded)
})

test('a positive listing supersedes absence across a later listing outage without a read', () => {
  const older = createOlderReports()
  const friction = line({ id: 'a', friction: 'example' })
  const outcomes = line({ friction_id: 'a', outcome: 'asked', run: 'old' })
  assert.equal(older.fields('old', false).hasReport, false)
  assert.equal(older.fields('old', true).hasReport, true)

  const present = older.fields('old', null)
  assert.deepEqual(present, { report: undefined, hasReport: true, reportError: false })
  assert.equal(frictionRows(friction, outcomes, [{ id: 'old', ...present }])[0].outcome.outcome, 'asked')

  // Another definitive absence still supersedes that positive listing.
  assert.equal(older.fields('old', false).hasReport, false)
  assert.equal(older.fields('old', null).hasReport, false)
})

test('a slower read cannot replace a newer report with an earlier miss', async () => {
  const older = createOlderReports()
  let release
  const first = older.read('old', () => new Promise(resolve => { release = resolve }))
  const loaded = await older.read('old', async () => '# New report')
  release(null)
  assert.deepEqual(await first, loaded)
  assert.deepEqual(older.fields('old', null), loaded)
})

test('a negative listing invalidates an outstanding read for that run only', async () => {
  const older = createOlderReports()
  const pending = older.read('old', async () => '# Removed')
  const other = older.read('other', async () => '# Other')
  const absent = older.fields('old', false)
  assert.deepEqual(await pending, absent)
  assert.deepEqual(older.fields('old', null), absent)
  assert.equal((await other).report, '# Other')
})

test('a newly listed report does not inherit the previous report’s read failure', async () => {
  const older = createOlderReports()
  await older.read('old', async () => { throw new Error('offline') })
  older.fields('old', false)
  assert.deepEqual(older.fields('old', true), { report: undefined, hasReport: true, reportError: false })
})

test('a listing requested before a read cannot remove the report that read finds', async () => {
  const older = createOlderReports()
  const refresh = older.start()
  let release
  const reading = older.read('old', () => new Promise(resolve => { release = resolve }))
  // The listing saw no report, but the read may still find one saved since.
  assert.deepEqual(older.fields('old', false, refresh), { report: undefined, hasReport: true, reportError: false })
  release('# New report')
  const loaded = await reading
  assert.equal(loaded.report, '# New report')
  assert.deepEqual(older.fields('old', false, refresh), loaded)
})

test('a listing requested after a read removes the report, whether or not the read has settled', async () => {
  const older = createOlderReports()
  const absent = { report: null, hasReport: false, reportError: false }
  await older.read('settled', async () => '# Removed')
  let release
  const reading = older.read('reading', () => new Promise(resolve => { release = resolve }))
  const refresh = older.start()
  assert.deepEqual(older.fields('settled', false, refresh), absent)
  assert.deepEqual(older.fields('reading', false, refresh), absent)
  release('# Removed')
  assert.deepEqual(await reading, absent)
})

test('a listing requested before a read cannot bring back the report that read missed', async () => {
  const older = createOlderReports()
  const refresh = older.start()
  const missed = await older.read('old', async () => null)
  assert.deepEqual(older.fields('old', true, refresh), missed)
  assert.equal(older.fields('old', true, older.start()).hasReport, true)
})

test('a refresh is applied unless one started later already was', () => {
  const older = createOlderReports()
  const [first, second, third] = [older.start(), older.start(), older.start()]
  // A slow newer refresh does not hold back an older one that finished.
  assert.equal(older.applyRefresh(second), true)
  assert.equal(older.applyRefresh(first), false)
  assert.equal(older.applyRefresh(third), true)
})

test('a read that missed a report listed since then offers a retry', async () => {
  const older = createOlderReports()
  let release
  const reading = older.read('old', () => new Promise(resolve => { release = resolve }))
  older.fields('old', true, older.start())
  release(null)
  assert.deepEqual(await reading, { report: undefined, hasReport: true, reportError: true })
  assert.equal((await older.read('old', async () => '# Report')).report, '# Report')
  assert.equal((await older.read('old', async () => null)).hasReport, false)
})

test('a lapsed proposal leaves the proposed fixes until it recurs', () => {
  const friction = line({ id: 'a', friction: 'a' })
  const asked = line({ friction_id: 'a', outcome: 'asked', run: 'r' })
  const lapsed = line({ kind: 'proposal_event', proposal_id: 'a', stage: 'lapsed' })
  const reopened = line({ kind: 'proposal_event', proposal_id: 'a', stage: 'revised' })
  const runs = [{ id: 'r', report: '# R' }]
  const sections = (outcomes) => backlogSections(frictionRows(friction, outcomes, runs), [])
  assert.deepEqual(sections([asked, lapsed].join('\n')).decision, [])
  assert.deepEqual(sections([asked, lapsed, reopened].join('\n')).decision.map((row) => row.id), ['a'])
})
