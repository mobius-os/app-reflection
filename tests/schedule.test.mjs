import assert from 'node:assert/strict'
import test from 'node:test'
import { scheduleSlot, slotLabel, weeklyCron } from '../schedule.js'

test('a zone-owned schedule shows its own day and wall-clock time', () => {
  assert.equal(slotLabel(scheduleSlot({ zone_cron: '30 7 * * 1', timezone: 'Europe/London' })), 'Monday 07:30')
})

test('a server-time schedule is shown in local time', () => {
  const now = new Date(Date.UTC(2026, 8, 28, 12))
  const local = new Date(Date.UTC(2026, 8, 28, 6, 0))
  const expected = `${String(local.getHours()).padStart(2, '0')}:${String(local.getMinutes()).padStart(2, '0')}`
  assert.equal(scheduleSlot({ cron: '0 6 * * 1' }, now).time, expected)
})

test('an earlier daily schedule shows its time without a day', () => {
  assert.deepEqual(scheduleSlot({ zone_cron: '0 6 * * *' }), { day: null, time: '06:00' })
})

test('anything else is not shown as a run slot', () => {
  assert.equal(scheduleSlot({ cron: '*/15 * * * *' }), null)
  assert.equal(scheduleSlot(null), null)
})

test('a chosen day and time become a weekly cron', () => {
  assert.equal(weeklyCron(1, '07:30'), '30 7 * * 1')
})
