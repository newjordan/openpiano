import { Vector3 } from 'three'
import { ease, limit, mix } from './action'

/**
 * Hands-research kinematic composure, endpoint braking, and curved-arch
 * posture helpers ported from `hands-research-oss` (MIT):
 *   - `blockout/rig/composure.py` (wrist-carried quiet free digits)
 *   - `blockout/rig/endpoint_braking.py` & `c2_path.py` (smooth endpoint braking)
 *   - `blockout/rig/interval_tangent_landing.py` (low-impact vertical lift)
 *
 * All helpers are pure, continuous, bounded kinematic preferences that preserve
 * exact assigned attack/hold/release pad targets (`pin === 1` / `touch === true`).
 */

/** Minimum-acceleration C¹ smoothstep phase with zero velocity at 0 and 1. */
export function brakedPhase(u: number): number {
  return ease(u)
}

/**
 * Smooth vertical arch profile: 0 at takeoff (0) and landing (1),
 * peaking at 1.0 at u = 0.5 with minimum mid-arc curvature.
 */
export function tangentLift(phase: number): number {
  return Math.sin(Math.PI * limit(phase))
}

/**
 * Anatomical PIP-to-DIP flexion coupling ratio.
 * Slightly deepens distal curvature as a finger approaches or holds key contact
 * so struck white keys maintain a natural curved arch rather than collapsing
 * into a straight upright post.
 */
export function anatomicalFlexRatio(thumb: boolean, contactPin: number): number {
  const p = ease(contactPin)
  return thumb ? mix(0.47, 0.52, p) : mix(0.35, 0.42, p)
}

/**
 * Continuously blend unassigned/free digits toward their wrist-carried relaxed
 * curved formation with bounded preparation excursion, suppressing idle tremor
 * and premature flailing while leaving assigned contact targets (`pin === 1`)
 * byte-for-byte unchanged.
 */
export function quietFreeTarget(
  out: Vector3,
  proposed: Vector3,
  relaxed: Vector3,
  pin: number,
  floorY: number,
  preparationLimit = 14,
  clearance = 1.5,
): Vector3 {
  if (pin >= 1) return out.copy(proposed)
  const ready = ease(pin)
  const quiet = 1 - ready
  const dx = proposed.x - relaxed.x
  const dy = proposed.y - relaxed.y
  const dz = proposed.z - relaxed.z
  const dist = Math.hypot(dx, dy, dz)
  // Smoothly cap excess lateral/vertical preparation excursion when off-duty (no step discontinuity).
  const limitDist = mix(preparationLimit, Math.max(preparationLimit, dist), ready)
  const scale = dist > 1e-6 ? Math.min(1, limitDist / dist) : 1
  const damp = mix(0.55, 1, ready) * scale
  out.set(relaxed.x + dx * damp, relaxed.y + dy * damp, relaxed.z + dz * damp)
  out.y = Math.max(out.y, floorY + clearance * quiet)
  return out
}

export interface ReachBound {
  low: number
  high: number
  weight: number
}

/**
 * Resolve a target lateral wrist position `x` against active and approaching
 * finger reach bounds `[low, high]`.
 *
 * When all bounds share a non-empty intersection (`max(low) <= min(high)`),
 * returns `limit(x, maxLow, minHigh)` directly. When non-overlapping notes
 * conflict (`maxLow > minHigh`), minimizes the strictly convex penalty
 * `eps * (u - x)^2 + sum_i w_i * dist(u, [low_i, high_i])^2` so active contacts
 * (`weight = 1`) are never dragged out of reach by distant upcoming leaps.
 */
export function resolveReachEnvelope(x: number, bounds: readonly ReachBound[]): number {
  if (bounds.length === 0) return x
  let maxLow = -Infinity
  let minHigh = Infinity
  let lo = x
  let hi = x
  let maxW = 0
  for (let i = 0; i < bounds.length; i++) {
    const b = bounds[i]
    if (b.low > maxLow) maxLow = b.low
    if (b.high < minHigh) minHigh = b.high
    if (b.low < lo) lo = b.low
    if (b.high > hi) hi = b.high
    if (b.weight > maxW) maxW = b.weight
  }
  if (maxLow <= minHigh) return limit(x, maxLow, minHigh)
  const eps = 1e-5 * Math.max(1e-3, maxW)
  lo -= 1
  hi += 1
  for (let iter = 0; iter < 32; iter++) {
    const mid = 0.5 * (lo + hi)
    let grad = eps * (mid - x)
    for (let i = 0; i < bounds.length; i++) {
      const b = bounds[i]
      if (mid < b.low) grad += b.weight * (mid - b.low)
      else if (mid > b.high) grad += b.weight * (mid - b.high)
    }
    if (grad < 0) lo = mid
    else hi = mid
  }
  return 0.5 * (lo + hi)
}

/**
 * Compute a natural white-key depth target below the knuckle that avoids both
 * upright "post" fingers and reversed fingers (pad behind knuckle) while
 * respecting lateral clearance from adjacent black keys.
 */
export function naturalWhiteKeyDepth(
  knuckleY: number,
  knuckleZ: number,
  knuckleX: number,
  keyX: number,
  reach: number,
  radius: number,
  currentTouchZ: number,
  steepLimit = 0.85,
): number {
  const height = Math.max(4, knuckleY - radius)
  const sideways = Math.abs(keyX - knuckleX)
  const used = height * height + sideways * sideways
  const maxByReach = Math.sqrt(Math.max(0, (reach * 0.89) ** 2 - used))
  const minBySlope = Math.sqrt(Math.max(0, (height / steepLimit) ** 2 - sideways * sideways))
  const depth = Math.min(Math.max(minBySlope, 10), maxByReach)
  // When the knuckle is already deep over the keys (e.g., thumb on a black key),
  // allow sideways fingers to enter the centered stem enough to avoid reversing behind the knuckle.
  const lateralFloor = Math.max(48, Math.min(90, -knuckleZ + 4))
  const deepest = mix(112, lateralFloor, ease((sideways - 14) / 18))
  return limit(depth - knuckleZ, -currentTouchZ, Math.max(-currentTouchZ, deepest))
}
