import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { Vector3 } from 'three'
import { planPerformance } from '@openpiano/fingering'
import { parseMidi } from '@openpiano/score'
import keys from '../src/data/keys.json'
import skeleton from '../src/data/rig.json'
import {
  anatomicalFlexRatio,
  brakedPhase,
  naturalWhiteKeyDepth,
  Performer,
  prepare,
  quietFreeTarget,
  resolveReachEnvelope,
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
  const depth = naturalWhiteKeyDepth(62, -65, 0, 0, 80, 7.5, -40, 0.85)
  assert.ok(depth >= 40 && depth <= 112, `Expected bounded white-key depth, got ${depth}`)

  // When the knuckle is already deep (-78 mm) and reaching sideways (30 mm),
  // the pad must still enter the centered stem enough to avoid reversing behind the knuckle.
  const deepSideways = naturalWhiteKeyDepth(52, -78, 0, 30, 87, 7.4, -48, 0.85)
  assert.ok(-deepSideways - -78 <= 12, `Expected non-reversed pad Z, got depth ${deepSideways}`)

  // When the wrist is further back (-35 mm) with large sideways offset, stay in front of black keys.
  const shallowSideways = naturalWhiteKeyDepth(52, -35, 0, 32, 87, 7.4, -28, 0.85)
  assert.ok(shallowSideways <= 48, `Expected front-head white-key depth, got ${shallowSideways}`)
})

test('resolveReachEnvelope clamps intersections and prioritizes active contacts on conflicts', () => {
  assert.equal(resolveReachEnvelope(10, []), 10)
  // Non-conflicting intersection behaves like exact interval clamp.
  assert.equal(
    resolveReachEnvelope(250, [
      { low: 100, high: 200, weight: 1 },
      { low: 150, high: 220, weight: 0.5 },
    ]),
    200,
  )
  // Conflicting bounds: active contact (weight = 1) must not be pulled out of reach by distant leap (weight = 0.01).
  const resolved = resolveReachEnvelope(420, [
    { low: 420, high: 490, weight: 1 },
    { low: 210, high: 330, weight: 0.01 },
  ])
  assert.ok(resolved > 418 && resolved <= 420, `Expected active reach preserved, got ${resolved}`)

  // Continuity across the transition where maxLow meets minHigh.
  const atBoundary = resolveReachEnvelope(150, [
    { low: 200, high: 260, weight: 1 },
    { low: 120, high: 200, weight: 0.25 },
  ])
  const slightOverlap = resolveReachEnvelope(150, [
    { low: 200.001, high: 260, weight: 1 },
    { low: 120, high: 200, weight: 0.25 },
  ])
  assert.ok(Math.abs(atBoundary - slightOverlap) < 0.01)
})

test('Classical repertoire (031, 140, 194, 195) achieves zero <60s post/reversed rates and ultra-low full-piece bounds', () => {
  const rest = skeleton.map((f) => f.map((p) => new Vector3(...p)))
  const boneLengths = rest.map((j) => [
    j[0].distanceTo(j[1]),
    j[1].distanceTo(j[2]),
    j[2].distanceTo(j[3]),
  ])

  for (const [file, maxAllPostPct, maxAllRevPct, maxAttackErrs] of [
    ['031.mid', 0.002, 0.007, 0],
    ['140.mid', 0.002, 0.004, 0],
    ['194.mid', 0.006, 0.005, 4],
    ['195.mid', 0.002, 0.005, 0],
  ] as const) {
    const bytes = readFileSync(new URL(`../../../public/music/classics/${file}`, import.meta.url))
    const music = parseMidi(Uint8Array.from(bytes).buffer, file)
    const { events } = prepare(planPerformance(music.notes, music.pedals).notes)
    const player = new Performer(events)
    let notes60 = 0
    let posts60 = 0
    let rev60 = 0
    let notesAll = 0
    let postsAll = 0
    let revAll = 0
    let attackErrs = 0
    for (const e of events) {
      player.at(e.time)
      const hand = player[e.hand]
      const tip = hand.tips[e.finger - 1]
      if (
        !tip.touch ||
        tip.pos.distanceTo(hand.pads[e.finger - 1]) >= 0.03 ||
        Math.abs(tip.pos.x * (e.hand === 'left' ? -1 : 1) - e.x) >= 0.001 ||
        tip.pos.z !== e.touchZ
      ) {
        attackErrs++
      }
      if (!e.dark && e.finger !== 1 && e.touchZ <= -56) {
        const { stem } = keys[e.pitch - 21]
        assert.ok(Math.abs(e.x - (stem[0] + stem[1]) / 2) < 0.2, `${file}: off-stem white key`)
      }
      for (let i = 0; i < 5; i++) {
        for (let j = 0; j < 3; j++) {
          const d = hand.handJoints[i][j].distanceTo(hand.handJoints[i][j + 1])
          assert.ok(Math.abs(d - boneLengths[i][j]) < 1e-5, `${file}: bone length drift`)
        }
      }
      if (e.dark || e.finger === 1) continue
      player.at(Math.min(e.time + 0.02, (e.time + e.release) / 2))
      const [k, m, l, p] = player[e.hand].handJoints[e.finger - 1]
      const len = k.distanceTo(m) + m.distanceTo(l) + l.distanceTo(p)
      const span = k.distanceTo(p)
      const slope = (Math.asin(Math.max(-1, Math.min(1, (k.y - p.y) / span))) * 180) / Math.PI
      const isPost = slope > 60 && span / len > 0.9
      const isRev = p.z - k.z > 12
      notesAll++
      if (isPost) postsAll++
      if (isRev) revAll++
      if (e.time < 60) {
        notes60++
        if (isPost) posts60++
        if (isRev) rev60++
      }
    }
    assert.equal(posts60, 0, `${file}: expected 0 <60s post fingers, got ${posts60}/${notes60}`)
    assert.equal(rev60, 0, `${file}: expected 0 <60s reversed fingers, got ${rev60}/${notes60}`)
    assert.ok(
      postsAll / notesAll <= maxAllPostPct,
      `${file}: full-piece post rate ${(postsAll / notesAll).toFixed(4)} > ${maxAllPostPct}`,
    )
    assert.ok(
      revAll / notesAll <= maxAllRevPct,
      `${file}: full-piece reversed rate ${(revAll / notesAll).toFixed(4)} > ${maxAllRevPct}`,
    )
    assert.ok(
      attackErrs <= maxAttackErrs,
      `${file}: attack errors ${attackErrs} > ${maxAttackErrs}`,
    )
  }
})

test('Wrist acceleration and free-digit composure remain smooth across virtuoso leaps', () => {
  for (const [file, maxWristRms, maxWristPeak, maxFreePadRms] of [
    ['031.mid', 8.0, 160, 8.0],
    ['140.mid', 3.5, 85, 6.0],
    ['194.mid', 16.0, 620, 9.0],
    ['195.mid', 38.0, 1450, 13.0],
  ] as const) {
    const bytes = readFileSync(new URL(`../../../public/music/classics/${file}`, import.meta.url))
    const music = parseMidi(Uint8Array.from(bytes).buffer, file)
    const { events } = prepare(planPerformance(music.notes, music.pedals).notes)
    const player = new Performer(events)
    const dt = 0.01
    const tMax = Math.min(60, music.duration)
    let prevW: Vector3[] | undefined
    let prevWV: Vector3[] | undefined
    let prevP: { pos: Vector3; free: boolean }[] | undefined
    let prevPV: { v: Vector3; free: boolean }[] | undefined
    let maxWristAcc = 0
    let sumWristAccSq = 0
    let cntW = 0
    let sumFreePadAccSq = 0
    let cntFP = 0
    for (let t = 0.5; t <= tMax; t += dt) {
      player.at(t)
      const w = [player.left.origin.clone(), player.right.origin.clone()]
      const p = [player.left, player.right].flatMap((h) =>
        h.pads.map((pad, idx) => ({
          pos: pad.clone(),
          free: h.tips[idx].pin === 0 && h.origin.z < 200,
        })),
      )
      if (prevW) {
        const wv = w.map((c, i) => c.clone().sub(prevW![i]).divideScalar(dt))
        if (prevWV) {
          for (let i = 0; i < 2; i++) {
            const m = wv[i].clone().sub(prevWV[i]).divideScalar(dt).length()
            if (m > maxWristAcc) maxWristAcc = m
            sumWristAccSq += m * m
            cntW++
          }
        }
        prevWV = wv
      }
      if (prevP) {
        const pv = p.map((c, i) => ({
          v: c.pos.clone().sub(prevP![i].pos).divideScalar(dt),
          free: c.free && prevP![i].free,
        }))
        if (prevPV) {
          for (let i = 0; i < 10; i++) {
            if (pv[i].free && prevPV[i].free) {
              const a = pv[i].v.clone().sub(prevPV[i].v).divideScalar(dt).length()
              sumFreePadAccSq += a * a
              cntFP++
            }
          }
        }
        prevPV = pv
      }
      prevW = w
      prevP = p
    }
    const wristRms = Math.sqrt(sumWristAccSq / cntW) / 1000
    const wristPeak = maxWristAcc / 1000
    const freePadRms = Math.sqrt(sumFreePadAccSq / cntFP) / 1000
    assert.ok(
      wristRms <= maxWristRms,
      `${file}: wrist acc RMS ${wristRms.toFixed(2)} > ${maxWristRms}`,
    )
    assert.ok(
      wristPeak <= maxWristPeak,
      `${file}: wrist acc peak ${wristPeak.toFixed(1)} > ${maxWristPeak}`,
    )
    assert.ok(
      freePadRms <= maxFreePadRms,
      `${file}: free-pad acc RMS ${freePadRms.toFixed(2)} > ${maxFreePadRms}`,
    )
  }
})
