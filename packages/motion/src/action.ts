import { Vector3 } from 'three'
import keys from './data/keys.json'
import type { Hand, PlayedNote } from '@openpiano/score'
import { resolveReachEnvelope } from './composure'

export const limit = (x: number, a = 0, b = 1) => Math.max(a, Math.min(x, b))
export const mix = (a: number, b: number, t: number) => a + (b - a) * t
export function ease(x: number) {
  const t = limit(x)
  return t * t * (3 - 2 * t)
}
/** C^2-smooth minimum-jerk step (zero velocity and acceleration at both endpoints). */
export function smoother(x: number) {
  const t = limit(x)
  return t * t * t * (t * (t * 6 - 15) + 10)
}
export function pulse(t: number, center: number, width: number) {
  return Math.exp(-(((t - center) / width) ** 2))
}

export interface Strike extends PlayedNote {
  x: number
  dark: boolean
  down: number
  up: number
  leave: number
  touchZ: number
  center: number
}

export function after(notes: Strike[], t: number) {
  let l = 0
  let r = notes.length
  while (l < r) {
    const m = (l + r) >> 1
    if (notes[m].time > t) r = m
    else l = m + 1
  }
  return l
}

export function depression(a: Strike, t: number) {
  if (t < a.down || t > a.up) return 0
  if (t < a.time) return ease((t - a.down) / (a.time - a.down))
  if (t > a.release) return 1 - ease((t - a.release) / (a.up - a.release))
  return 1
}

export const KEY_TRAVEL = 0.0454
export const BALANCE = 222

export function surface(dark: boolean, z: number, depression: number) {
  const angle = KEY_TRAVEL * depression
  return ((dark ? 12.5 : 0) + 15 - Math.sin(angle) * (z + BALANCE)) / Math.cos(angle) - 15
}

export function prepare(notes: PlayedNote[]) {
  const keysDown: Strike[][] = keys.map(() => [])
  const events: Strike[] = []
  const last = new Map<string, Strike>()
  const lastGroup = new Map<Hand, Strike[]>()
  for (const note of notes) {
    const key = keys[note.pitch - 21]
    const bucket = keysDown[note.pitch - 21]
    const other = bucket.at(-1)
    const before = last.get(note.hand + note.finger)
    const group = lastGroup.get(note.hand)
    const start = note.time
    const n: Strike = {
      ...note,
      x: key.x,
      dark: key.black,
      down: start - mix(0.078, 0.031, note.velocity),
      up: note.release + 0.049,
      leave: note.release + 0.018,
      touchZ: 0,
      center: 0,
    }
    if (other) {
      n.down = Math.max(n.down, mix(other.release, start, 0.49))
      other.up = Math.min(other.up, n.down)
    }
    if (before) {
      if (before.pitch !== n.pitch) {
        const gap = start - before.release
        const cut = before.release + Math.max(gap * 0.7, gap - Math.max(0.018, gap * 0.223))
        n.down = Math.max(n.down, cut)
        before.up = Math.min(before.up, before.release + gap * 0.29)
      }
    }
    if (group && group[0].time < start - 0.035) {
      // Allow a clean air release and arrival on wide sequential same-hand leaps so
      // far-apart fingers do not overlap in key depression or stay pinned simultaneously.
      for (const prevHand of group) {
        if (prevHand.finger !== n.finger && prevHand.release < start - 0.01) {
          const leap = Math.abs(prevHand.x - n.x)
          if (leap > 110) {
            const span = start - prevHand.time
            prevHand.leave = Math.min(
              prevHand.leave,
              Math.max(prevHand.time + 0.004, prevHand.time + span * 0.42),
            )
            n.down = Math.min(start - 0.015, Math.max(n.down, prevHand.leave + 0.02))
          }
        }
      }
    }
    if (before) before.leave = Math.min(before.leave, before.up)
    if (other) other.leave = Math.min(other.leave, other.up)
    last.set(note.hand + note.finger, n)
    if (!group || start - group[0].time >= 0.035) lastGroup.set(note.hand, [n])
    else group.push(n)
    bucket.push(n)
    events.push(n)
  }
  return { keysDown, events }
}

export class Action {
  /** Pairs of key travel and hammer travel in pitch order. */
  readonly data = new Float32Array(88 * 2)
  private readonly byKey: Strike[][]
  constructor(byKey: Strike[][]) {
    this.byKey = byKey
  }
  at(t: number) {
    for (let i = 0; i < 88; ++i) {
      const list = this.byKey[i]
      let key = 0,
        hammer = 0
      const stop = after(list, t + 0.09)
      for (let k = Math.max(0, stop - 3); k < stop; k++) {
        const a = list[k]
        if (t < a.down || t > a.up) continue
        const d = depression(a, t)
        key = Math.max(key, d)
        const strike = t < a.time ? d * d : 0.46 + 0.54 * Math.exp(-(t - a.time) * 62)
        hammer = Math.max(hammer, t < a.release ? strike : d * strike)
      }
      this.data[i * 2] = key
      this.data[i * 2 + 1] = hammer
    }
    return this.data
  }
}

// Solve in a right hand frame. Reflect the completed left hand at the end.
export const home = [-54, -28, -5, 17, 39]
const reaches = [112, 160, 174, 165, 146]
const offsetsBlack = [63.5, 75, 82, 77, 68]
const reachMinOffset = [-7, 12, 36, 63, 93]
const reachMaxOffset = [-103, -75, -46, -18, 1]

interface Cluster {
  time: number
  down: number
  release: number
  leave: number
  x: number
  low: number
  high: number
  z: number
  yOffset: number
  depth: number
  thumb: number
  across: number
  outer: number
  inside: number
  roll: number
  notes: Strike[]
}

function afterCluster(clusters: Cluster[], t: number) {
  let l = 0
  let r = clusters.length
  while (l < r) {
    const m = (l + r) >> 1
    if (clusters[m].time > t) r = m
    else l = m + 1
  }
  return l
}

/** Monotone Fritsch-Carlson cubic Hermite slope at knot `k` (zero overshoot, smooth carry-through). */
function hermiteSlope(
  tPrev: number,
  vPrev: number,
  tCur: number,
  vCur: number,
  tNext: number,
  vNext: number,
  flow: number,
): number {
  if (flow <= 0.001) return 0
  const h0 = tCur - tPrev
  const h1 = tNext - tCur
  if (h0 <= 1e-4 || h1 <= 1e-4) return 0
  const d0 = (vCur - vPrev) / h0
  const d1 = (vNext - vCur) / h1
  // Opposite directions or flat segment -> gentle settle at the turn (no overshoot).
  if (d0 * d1 <= 0) return 0
  // Weighted harmonic mean guarantees monotonicity inside [vPrev, vNext].
  const w0 = 2 * h1 + h0
  const w1 = h1 + 2 * h0
  const slope = (w0 + w1) / (w0 / d0 + w1 / d1)
  return slope * flow
}

function evalHermite(
  v0: number,
  v1: number,
  m0: number,
  m1: number,
  u: number,
  span: number,
): number {
  const u2 = u * u
  const u3 = u2 * u
  return (
    (2 * u3 - 3 * u2 + 1) * v0 +
    (u3 - 2 * u2 + u) * m0 * span +
    (-2 * u3 + 3 * u2) * v1 +
    (u3 - u2) * m1 * span
  )
}

export class Part {
  readonly side: number
  readonly all: Strike[]
  readonly fingers: Strike[][]
  private readonly clusters: Cluster[]
  private readonly onKeys: boolean
  /** `onKeys` starts the hand at its first notes. Without it, the hand starts in the lap. */
  constructor(events: Strike[], hand: Hand, onKeys = false) {
    this.onKeys = onKeys
    this.side = hand === 'right' ? 1 : -1
    this.all = events.filter((n) => n.hand === hand)
    this.fingers = Array.from({ length: 5 }, (_, i) => this.all.filter((n) => n.finger === i + 1))
    for (const n of this.all) n.center = n.x * this.side - home[n.finger - 1]
    this.clusters = this.buildClusters()
    // Pick a point on the key once. A held finger must not slide with the wrist.
    for (const n of this.all) {
      const landing = this.phrase(n.time)
      const z = 0.5 * (landing.position.z + this.phrase(n.release).position.z)
      const natural = limit(
        reaches[n.finger - 1] - z,
        n.finger === 1 ? 8 : 36,
        n.finger === 1 ? 12 : 42.3,
      )
      const deeper = n.finger === 1 ? 0 : limit(83 - z, 0, 28) * 0.77
      n.touchZ = -(n.dark ? offsetsBlack[n.finger - 1] + deeper : natural)
      if (!n.dark && n.finger !== 1) {
        // In an octave the little finger lands further forward. This leaves
        // the wrist back and lets the long fingers curve onto the white caps.
        if (n.finger === 5) this.place(n, limit(natural - 14, 22, 28))
        else this.place(n, Math.min(n.finger === 3 ? 35.5 : 38.5, natural))
      } else if (!n.dark) {
        // Leave room for the outer edge of the thumb on a wide reach, and step
        // slightly inward on deep black-key chords so the thumb stays uncramped.
        const reach = landing.position.x - n.x * this.side
        n.x -= 1.42 * this.side * ease((reach - 30) / 38)
        n.touchZ = -4.7 - limit((68 - z) * 0.42, 0, 16) * (1 - ease((reach - 24) / 24))
      }
    }
  }

  private buildClusters(): Cluster[] {
    const groups: Strike[][] = []
    for (const n of this.all) {
      const last = groups[groups.length - 1]
      if (last && n.time - last[0].time < 0.035) last.push(n)
      else groups.push([n])
    }
    const clusters: Cluster[] = groups.map((notes) => {
      let sx = 0
      let sw = 0
      let blackW = 0
      let thumb = 0
      let outer = 0
      let inside = 0
      let rollSum = 0
      let low = -Infinity
      let high = Infinity
      let time = Infinity
      let down = Infinity
      let release = -Infinity
      let leave = -Infinity
      for (const n of notes) {
        if (n.time < time) time = n.time
        if (n.down < down) down = n.down
        if (n.release > release) release = n.release
        if (n.leave > leave) leave = n.leave
        const anchor = n.finger === 1 || n.finger === 5 ? 1.25 : 1.0
        const w = anchor * (0.75 + 0.45 * n.velocity)
        sx += w * n.center
        sw += w
        if (n.dark) blackW += w
        if (n.finger === 1) thumb = Math.max(thumb, n.dark ? 2 : 1)
        if (n.dark && n.finger === 5) outer = 1
        if (!n.dark && n.finger !== 1) inside = 1
        rollSum += w * (n.finger - 3) * 0.04
        const p = n.x * this.side
        low = Math.max(low, p - reachMinOffset[n.finger - 1])
        high = Math.min(high, p - reachMaxOffset[n.finger - 1])
      }
      const meanX = sx / (sw || 1)
      const x = low <= high ? limit(meanX, low, high) : (low + high) / 2
      const depth = blackW / (sw || 1)
      const across = Math.max(0, thumb - 1)
      const z = mix(122 - 19 * depth - 22 * Math.min(1, thumb), 47, across)
      return {
        time,
        down,
        release,
        leave,
        x,
        low,
        high,
        z,
        yOffset: 0,
        depth,
        thumb: Math.min(1, thumb),
        across,
        outer,
        inside,
        roll: limit(-rollSum / (sw + 0.002), -0.12, 0.12),
        notes,
      }
    })

    // Two light Zhu-style phrase-smoothing passes over adjacent clusters so rapid runs and
    // black-key approaches anticipate smoothly instead of zigzagging note-by-note.
    const soloCenter = clusters.map((c) => c.x)
    for (let pass = 0; pass < 2; pass++) {
      const nextX = clusters.map((c) => c.x)
      const nextZ = clusters.map((c) => c.z)
      for (let k = 0; k < clusters.length; k++) {
        const cur = clusters[k]
        const solo = cur.notes.length === 1 ? 0.35 : 0
        let wx = 1 + solo
        let sumX = cur.x + solo * soloCenter[k]
        let wz = 1
        let sumZ = cur.z
        if (k > 0) {
          const prev = clusters[k - 1]
          const dt = cur.time - prev.time
          if (dt < 0.38) {
            const leapDamp = 1 - ease((Math.abs(prev.x - cur.x) - 55) / 75)
            const w = smoother(1 - dt / 0.38) * 0.28 * leapDamp
            sumX += prev.x * w
            wx += w
          }
          if (dt < 0.45) {
            const w = smoother(1 - dt / 0.45) * 0.22
            sumZ += prev.z * w
            wz += w
          }
        }
        if (k + 1 < clusters.length) {
          const next = clusters[k + 1]
          const dt = next.time - cur.time
          if (dt < 0.42) {
            const leapDamp = 1 - ease((Math.abs(next.x - cur.x) - 55) / 75)
            const w = smoother(1 - dt / 0.42) * 0.34 * leapDamp
            sumX += next.x * w
            wx += w
          }
          if (dt < 0.5) {
            // Anticipate upcoming black-key / thumb-on-black depth up to ~500 ms early (Furuya 2013).
            const w = smoother(1 - dt / 0.5) * (next.across > 0.5 ? 0.36 : 0.24)
            sumZ += next.z * w
            wz += w
          }
        }
        const candX = sumX / wx
        nextX[k] = cur.low <= cur.high ? limit(candX, cur.low, cur.high) : (cur.low + cur.high) / 2
        nextZ[k] = sumZ / wz
      }
      for (let k = 0; k < clusters.length; k++) {
        clusters[k].x = nextX[k]
        clusters[k].z = nextZ[k]
      }
    }
    return clusters
  }

  /**
   * Align each cluster's target pose with the actual steered IK landing pose so the wrist
   * glides directly from one real playing posture to the next without release/arrival lurches.
   */
  calibrate(sample: (t: number) => Vector3) {
    const targets = this.clusters.map((c) => {
      const base = this.phrase(c.time).position
      const landed = sample(c.time)
      return {
        x: landed.x,
        z: landed.z,
        yOffset: limit(landed.y - base.y, -12, 12),
      }
    })
    for (let k = 0; k < this.clusters.length; k++) {
      this.clusters[k].x = targets[k].x
      this.clusters[k].z = targets[k].z
      this.clusters[k].yOffset = targets[k].yOffset
    }
  }

  /**
   * Put the pad of a finger on a white key, at a depth from the front edge. Only the narrow
   * part of a white key goes between the black keys, thus a deep pad moves to its centre.
   */
  place(n: Strike, depth: number) {
    const { x, stem } = keys[n.pitch - 21]
    n.touchZ = -depth
    n.x = mix(x, (stem[0] + stem[1]) * 0.5, mix(0.45, 1, ease((depth - 42) / 10)))
  }

  rest(t: number) {
    const next = this.all[after(this.all, t)]
    // A hand that starts on the keys moves to the lap only before a long rest.
    let last = this.onKeys ? 0 : -Infinity
    // A held bass can outlast many attacks in a second voice.
    for (const list of this.fingers) {
      const prev = list[after(list, t) - 1]
      if (prev) last = Math.max(last, prev.leave)
    }
    const nextDown = next?.down ?? Infinity
    const gap = nextDown - last
    // Only withdraw to the lap on genuine multi-measure rests (>= 3.6 s),
    // never detouring toward neutral during short 1-3 s pauses.
    const longEnough = smoother((gap - 3.6) / 1.4)
    if (longEnough <= 0) return 0
    // Product of two C^2 ramps eliminates the V-shaped midpoint cusp and arrives
    // seamlessly right into nextDown without freezing early above the keys.
    const out = last === -Infinity ? 1 : smoother((t - last - 0.35) / 1.35)
    const back = nextDown === Infinity ? 1 : ease((nextDown - t + 0.02) / 1.15)
    return longEnough * out * back
  }

  phrase(t: number) {
    const i = after(this.all, t)
    const recent: Strike[] = []
    let w = 0
    let accent = 0
    let raise = 0
    for (let j = Math.max(i - 22, 0); j < Math.min(this.all.length, i + 21); j++) {
      const n = this.all[j]
      if (n.time > t + 1.05) break
      const dt = Math.max(0, n.down - t, t - n.leave)
      const strength = 0.75 + 0.45 * n.velocity
      w += strength * pulse(dt, 0, 0.38)
      if (dt < 0.35) {
        recent.push(n)
        accent = Math.max(accent, pulse(t, n.time + 0.021, 0.102) * (0.4 + n.velocity))
        raise = Math.max(raise, pulse(t, n.time - 0.105, 0.106) * (0.36 + n.velocity))
      }
    }

    // Evaluate continuous C^2 cluster-to-cluster wrist trajectory (Fritsch-Carlson Hermite
    // during flowing passages, minimum-jerk bell curve across detached gaps).
    const cs = this.clusters
    const ci = afterCluster(cs, t)
    const prev = cs[ci - 1]
    const next = cs[ci]

    let x = 159
    let z = 122
    let yOffset = 0
    let depth = 0
    let thumb = 0
    let across = 0
    let outer = 0
    let inside = 0
    let roll = 0
    let leap = 0
    let floatArc = 0

    if (!prev && next) {
      x = next.x
      z = next.z
      yOffset = next.yOffset
      depth = next.depth
      thumb = next.thumb
      across = next.across
      outer = next.outer
      inside = next.inside
      roll = next.roll
    } else if (prev && !next) {
      x = prev.x
      z = prev.z
      yOffset = prev.yOffset
      depth = prev.depth
      thumb = prev.thumb
      across = prev.across
      outer = prev.outer
      inside = prev.inside
      roll = prev.roll
    } else if (prev && next) {
      const freeGap = next.down - prev.leave
      const holdDur = prev.leave - prev.time
      const stepDur = next.time - prev.time
      // Only wait near prev.leave on genuine long sustained holds (> 0.65 s, e.g. whole-note bass).
      // During flowing melodies and arpeggios, let the wrist glide continuously from prev.time to next.time
      // (while the reach envelope below keeps held fingers comfortably anchored).
      const waitHold = smoother((holdDur - 0.55) / 0.45) * smoother(freeGap / 0.14)
      const tStart = mix(prev.time, Math.max(prev.time, prev.leave - 0.12), waitHold)
      const tEnd = Math.max(tStart + 0.04, next.time)
      const span = tEnd - tStart
      const u = limit((t - tStart) / span)

      // Fritsch-Carlson monotone Hermite tangents carry momentum smoothly through multi-note
      // phrases and arpeggios up to ~0.85 s/note without pausing on every note or overshooting turns.
      const prev2 = cs[ci - 2]
      const next2 = cs[ci + 1]
      const flow0 =
        prev2 && waitHold < 0.85
          ? (1 - waitHold) * smoother((0.85 - Math.max(stepDur, prev.time - prev2.time)) / 0.45)
          : 0
      const flow1 =
        next2 && waitHold < 0.85
          ? (1 - waitHold) * smoother((0.85 - Math.max(stepDur, next2.time - next.time)) / 0.45)
          : 0
      const s = smoother(u)
      const blendHermite = Math.max(flow0, flow1)
      if (blendHermite > 0.001) {
        const mx0 = prev2
          ? hermiteSlope(prev2.time, prev2.x, prev.time, prev.x, next.time, next.x, flow0)
          : 0
        const mx1 = next2
          ? hermiteSlope(prev.time, prev.x, next.time, next.x, next2.time, next2.x, flow1)
          : 0
        const mz0 = prev2
          ? hermiteSlope(prev2.time, prev2.z, prev.time, prev.z, next.time, next.z, flow0)
          : 0
        const mz1 = next2
          ? hermiteSlope(prev.time, prev.z, next.time, next.z, next2.time, next2.z, flow1)
          : 0
        const hx = evalHermite(prev.x, next.x, mx0, mx1, u, span)
        const hz = evalHermite(prev.z, next.z, mz0, mz1, u, span)
        x = mix(mix(prev.x, next.x, s), hx, blendHermite)
        z = mix(mix(prev.z, next.z, s), hz, blendHermite)
      } else {
        x = mix(prev.x, next.x, s)
        z = mix(prev.z, next.z, s)
      }
      yOffset = mix(prev.yOffset, next.yOffset, s)
      depth = mix(prev.depth, next.depth, s)
      thumb = mix(prev.thumb, next.thumb, s)
      across = mix(prev.across, next.across, s)
      outer = mix(prev.outer, next.outer, s)
      inside = mix(prev.inside, next.inside, s)
      roll = mix(prev.roll, next.roll, s)

      if (freeGap > 0.02) {
        const drift = Math.abs(prev.x - next.x)
        const airU = limit((t - prev.leave) / Math.max(0.04, next.down - prev.leave))
        const airArc = Math.sin(airU * Math.PI) ** 2
        const leapAmp = Math.min(26, Math.max(0, drift - 42) * 0.132) * smoother(freeGap / 0.08)
        leap = leapAmp * airArc
        // Single gentle floating breath across longer in-air pauses (replaces abrupt idle bumps).
        floatArc = smoother((freeGap - 0.35) / 0.85) * airArc
      }
    }

    // Keep the wrist inside the feasible reach envelope of active voices without
    // letting non-overlapping future/past leaps drag a held finger out of reach.
    if (recent.length > 0) {
      const bounds = recent.map((n) => {
        const gap = Math.max(n.down - t, t - n.release, 0)
        const p = n.x * this.side
        const move = (gap * 2.0) ** 2 * 1000
        return {
          low: p - reachMinOffset[n.finger - 1] - move,
          high: p - reachMaxOffset[n.finger - 1] + move,
          weight: Math.exp(-((gap / 0.032) ** 2)),
        }
      })
      x = resolveReachEnvelope(x, bounds)
    }

    const idle = 1 - smoother(w / 0.55)
    const breath = Math.sin(t * 2.9 + this.side)
    const extension = outer * (1 - 0.9 * across)
    const y =
      51.4 +
      yOffset +
      3.6 * depth +
      3 * extension * inside +
      2.6 * raise -
      2.6 * accent +
      1.3 * breath +
      floatArc * 7 +
      leap -
      // A thumb on a black key takes the hand in. A low and level hand keeps the fingers curved.
      5 * across
    z = z + 2.1 * breath + floatArc * 10
    return {
      position: new Vector3(x, y, z),
      idle,
      leap,
      recent,
      roll: roll - 0.238 * extension - 0.105 * thumb * (1 - across),
      pitch:
        0.012 +
        0.026 * raise -
        0.018 * accent +
        0.014 * breath +
        0.018 * across +
        0.036 * thumb +
        0.024 * extension * inside,
      yaw: limit((184 - x) * 0.00055, -0.24, 0.25) - 0.16 * across,
    }
  }
}
