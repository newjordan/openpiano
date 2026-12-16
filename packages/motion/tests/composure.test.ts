import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { Vector3 } from 'three'
import { planPerformance } from '@openpiano/fingering'
import { parseMidi } from '@openpiano/score'
import {
  anatomicalFlexRatio,
  brakedPhase,
  naturalWhiteKeyDepth,
  Performer,
  prepare,
  quietFreeTarget,
  tangentLift,
} from '../src/index'

test('brakedPhase and tangentLift satisfy exact endpoint boundary conditions', () => {
  assert.equal(brakedPhase(0), 0)
  assert.equal(brakedPhase(1), 1)
  assert.equal(brakedPhase(-0.5), 0)
  assert.equal(brakedPhase(1.5), 1)
  assert.ok(Math.abs(brakedPhase(0.5) - 0.5) < 1e-9)

  assert.equal(tangentLift(0), 0)
  assert.ok(Math.abs(tangentLift(1)) < 1e-12)
  assert.ok(Math.abs(tangentLift(0.5) - 1) < 1e-12)
})

test('anatomicalFlexRatio deepens distal curvature smoothly toward key contact', () => {
  const fFree = anatomicalFlexRatio(false, 0)
  const fContact = anatomicalFlexRatio(false, 1)
  assert.ok(fContact > fFree, 'Contact flexion coupling should deepen finger arch')
  assert.ok(anatomicalFlexRatio(true, 1) > anatomicalFlexRatio(true, 0))
})

test('quietFreeTarget preserves assigned contacts byte-for-byte and bounds free excursion', () => {
  const out = new Vector3()
  const proposed = new Vector3(100, 15, -120)
  const relaxed = new Vector3(0, 20, -120)

  // Assigned contact (pin === 1) must be untouched.
  quietFreeTarget(out, proposed, relaxed, 1, 10)
  assert.deepEqual(out.toArray(), proposed.toArray())

  // Free digit (pin === 0) must be bounded near relaxed formation and above floor + clearance.
  quietFreeTarget(out, proposed, relaxed, 0, 24, 14, 1.5)
  assert.ok(out.x < 15, `Expected bounded lateral excursion, got ${out.x}`)
  assert.ok(out.y >= 25.5, `Expected clearance above floor, got ${out.y}`)
})

test('naturalWhiteKeyDepth prevents reversed fingers while respecting black-key stem clearance', () => {
  const depth = naturalWhiteKeyDepth(62, -65, 0, 0, 80, 7.5, -40, 0.95)
  assert.ok(depth >= 40 && depth <= 112, `Expected bounded white-key depth, got ${depth}`)
})

test('Moonlight Sonata (031.mid) and Paganini Etude (194.mid) maintain low post and reversed rates', () => {
  for (const [file, maxPostPct, maxRevPct] of [
    ['031.mid', 0.01, 0.015],
    ['194.mid', 0.07, 0.05],
  ] as const) {
    const bytes = readFileSync(new URL(`../../../public/music/classics/${file}`, import.meta.url))
    const music = parseMidi(Uint8Array.from(bytes).buffer, file)
    const { events } = prepare(planPerformance(music.notes, music.pedals).notes)
    const player = new Performer(events)
    let notes = 0
    let posts = 0
    let reversed = 0
    for (const e of events) {
      if (e.time >= 60 || e.dark || e.finger === 1) continue
      player.at(Math.min(e.time + 0.02, (e.time + e.release) / 2))
      const [k, m, l, p] = player[e.hand].handJoints[e.finger - 1]
      const len = k.distanceTo(m) + m.distanceTo(l) + l.distanceTo(p)
      const span = k.distanceTo(p)
      const slope = (Math.asin(Math.max(-1, Math.min(1, (k.y - p.y) / span))) * 180) / Math.PI
      notes++
      if (slope > 60 && span / len > 0.9) posts++
      if (p.z - k.z > 12) reversed++
    }
    assert.ok(
      posts / notes <= maxPostPct,
      `${file}: post rate ${(posts / notes).toFixed(4)} > ${maxPostPct}`,
    )
    assert.ok(
      reversed / notes <= maxRevPct,
      `${file}: reversed rate ${(reversed / notes).toFixed(4)} > ${maxRevPct}`,
    )
  }
})
