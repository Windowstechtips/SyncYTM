import test from 'node:test'
import assert from 'node:assert/strict'
import { ClockSync } from '../src/sync/clock.js'
import { positionAt, anchorTime, isUserSeek, DriftController } from '../src/sync/timeline.js'
import { normalizeQueue, appendToQueue, removeFromQueue, findCurrentIndex, chunk } from '../src/sync/queue.js'
import { electActingHost, identityOf } from '../src/sync/host.js'
import { containsBadWords } from '../src/lib/badWords.js'

test('clock: recovers a large skew and prefers the fastest round trip', () => {
    const c = new ClockSync()
    assert.equal(c.toLocal(1000), null)
    c.addSample(0, 7000 + 350, 400)      // slow and asymmetric: off by 150ms
    c.addSample(1000, 8020, 1040)        // fast: exact
    c.addSample(2000, 9290, 2300)        // slow again
    assert.equal(c.offset, 7000)
    assert.equal(c.toLocal(10000), 3000)
    assert.equal(c.toHost(3000), 10000)
})

test('clock: rejects impossible samples', () => {
    const c = new ClockSync()
    assert.equal(c.addSample(100, 5, 50), false)
    assert.equal(c.addSample(0, 5, 60000), false)
    assert.equal(c.addSample(0, undefined, 10), false)
    assert.equal(c.ready, false)
})

test('timeline: advances only while playing', () => {
    const a = { pos: 10, at: 1000 }
    assert.equal(positionAt(a, true, 3500), 12.5)
    assert.equal(positionAt(a, false, 3500), 10)
})

test('timeline: implausible timestamps fall back to arrival time', () => {
    assert.equal(anchorTime(900, 1000), 900)
    assert.equal(anchorTime(null, 1000), 1000)
    assert.equal(anchorTime(1000 - 60000, 1000), 1000)
    assert.equal(anchorTime(9000, 1000), 1000)
})

test('seek detection ignores stalls and throttled tabs', () => {
    const last = { time: 50, at: 0 }
    assert.equal(isUserSeek(last, 50.5, 500), false)
    assert.equal(isUserSeek(last, 50, 5000), false)     // buffering
    assert.equal(isUserSeek(last, 110, 60000), false)   // one tick a minute in background
    assert.equal(isUserSeek(last, 80, 500), true)
    assert.equal(isUserSeek(last, 20, 500), true)
})

test('drift: ignores jitter, corrects persistent drift, corrects big drift at once', () => {
    const d = new DriftController()
    for (const [i, v] of [0.5, -0.1, 0.5, 0.05, 0.5].entries()) assert.equal(d.shouldCorrect(v, i * 500), false)
    d.reset()
    const r = [0, 500, 1000, 1500].map(t => d.shouldCorrect(0.6, t))
    assert.deepEqual(r, [false, false, false, true])
    d.reset()
    assert.equal(d.shouldCorrect(-5, 0), true)
})

test('drift: learns seek delay and converges against a slow player', () => {
    const d = new DriftController()
    const delay = 0.6 // every seek costs this much playback
    let offset = 3    // how far behind the room we are
    let seeks = 0
    for (let t = 0; t < 120000; t += 500) {
        if (d.shouldCorrect(offset, t)) {
            offset = delay - d.noteCorrection(t)
            seeks++
        }
    }
    assert.ok(Math.abs(offset) < 0.3, `residual ${offset}`)
    assert.ok(seeks <= 3, `seeks ${seeks}`)
})

test('drift: backs off when corrections cannot work', () => {
    const d = new DriftController()
    let seeks = 0
    for (let t = 0; t < 60000; t += 500) {
        if (d.shouldCorrect(4, t)) { d.noteCorrection(t); seeks++ }
    }
    assert.ok(seeks <= 9, `seeks ${seeks}`)
})

test('queue: ids are unique and stable, duplicates are not re-added', () => {
    const raw = [{ id: 'a' }, { id: 'a' }, { id: 'b', queueItemId: 'x' }, { id: 'c', queueItemId: 'x' }, null]
    const q = normalizeQueue(raw)
    assert.equal(new Set(q.map(v => v.queueItemId)).size, 4)
    assert.deepEqual(q, normalizeQueue(raw))
    assert.equal(appendToQueue(q, [q[0]]), q)
    assert.equal(appendToQueue(q, [{ id: 'a' }]).length, 5)
    assert.equal(removeFromQueue(q, ['x']).length, 3)
})

test('queue: finds the right row among duplicates', () => {
    const q = normalizeQueue([{ id: 'a' }, { id: 'b' }, { id: 'a' }])
    assert.equal(findCurrentIndex(q, q[2]), 2)
    assert.equal(findCurrentIndex(q, { id: 'a', queueItemId: 'gone' }), -1)
    assert.equal(findCurrentIndex(q, { id: 'b', queueItemId: 'gone' }), -1)
    assert.equal(findCurrentIndex(q, { id: 'b' }), 1)
    assert.deepEqual(chunk([1, 2, 3], 2), [[1, 2], [3]])
})

test('host: election is order independent and prefers trusted members', () => {
    const m = (peerId, userEmail = peerId) => ({ peerId, userEmail })
    const members = [m('guest-1'), m('c'), m('host'), m('b')]
    assert.equal(electActingHost(members, 'host', new Set()).peerId, 'b')
    assert.equal(electActingHost([...members].reverse(), 'host', new Set()).peerId, 'b')
    assert.equal(electActingHost(members, 'host', new Set(['guest-1'])).peerId, 'guest-1')
    assert.equal(electActingHost([m('host')], 'host', new Set()), null)
    assert.notEqual(identityOf({ id: 'guest-1', email: null }), identityOf({ id: 'guest-2', email: null }))
})

test('room names: whole words only', () => {
    for (const ok of ['Bass Drops', 'Classical', 'Hello World', 'Peacock']) assert.equal(containsBadWords(ok), false, ok)
    for (const bad of ['shit room', 'FUCKING loud', 'big ass room']) assert.equal(containsBadWords(bad), true, bad)
})
