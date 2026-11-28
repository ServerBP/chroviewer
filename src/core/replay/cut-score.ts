import { Matrix4, Vector3 } from 'three';

import { bladeOf, fromReplay } from './note-hitbox';
import { replayCutScore, type CutScore } from './scoring';
import type { ReplayNoteEvent, ReplayPose } from './types';

// A good cut's score rebuilt from the saber's recorded movement, to see where it disagrees with the score the replay
// claims. The game (`SaberSwingRatingCounter`, `SaberSwingRating`, `CutScoreBuffer`, decompiled from 1.46):
//
// - every frame is a blade segment: its plane runs through the blade and the middle of the previous frame's blade, its
//   angle is the angle between the two blades
// - before the cut, segment angles are summed back from the cut for up to 0.4 s, each weighted by how well its plane
//   matches the cut segment's (full up to 75° apart, nothing from 90°, where it stops); 100° rates 1
// - after the cut, the same forwards against the cut plane; 60° rates 1
// - accuracy is the distance from the note's centre to the cut plane: 15 points at the centre, one less every 2 cm, none
//   from 29 cm (`round(15 · (1 − d / 0.3))`, halves to even)

export const BEFORE_CUT_DEGREES = 100;
export const AFTER_CUT_DEGREES = 60;
const SWING_SECONDS = 0.4;
/** Beyond the accuracy score's reach */
export const MAX_CENTRE_DISTANCE = 0.3;

const RADIANS = Math.PI / 180;

interface Segment {
  time: number;
  bottom: Vector3;
  top: Vector3;
  /** Unit normal of the segment's plane; null on the first frame */
  normal: Vector3 | null;
  /** Degrees between this frame's blade and the previous one's */
  angle: number;
}

function segmentsOf(poses: ReplayPose[], hand: 'leftHand' | 'rightHand', from: number, to: number): Segment[] {
  const segments: Segment[] = [];
  let previous: { bottom: Vector3; top: Vector3 } | null = null;
  for (let index = Math.max(0, from); index <= Math.min(poses.length - 1, to); index++) {
    const pose = poses[index];
    if (pose === undefined) continue;
    const blade = bladeOf(pose[hand]);
    let normal: Vector3 | null = null;
    let angle = 0;
    if (previous !== null) {
      const middle = previous.bottom.clone().add(previous.top).multiplyScalar(0.5);
      const raw = new Vector3().crossVectors(blade.top.clone().sub(middle), blade.bottom.clone().sub(middle));
      normal = raw.lengthSq() > 1e-12 ? raw.normalize() : null;
      angle = previous.top.clone().sub(previous.bottom).angleTo(blade.top.clone().sub(blade.bottom)) / RADIANS;
    }
    segments.push({ time: pose.time, bottom: blade.bottom, top: blade.top, normal, angle });
    previous = blade;
  }
  return segments;
}

/** How much of a segment counts: all of it while its plane is within 75° of the reference, nothing from 90° */
export function normalWeight(degrees: number) {
  return 1 - Math.min(1, Math.max(0, (degrees - 75) / 15));
}

function degreesBetween(a: Vector3, b: Vector3) {
  return a.angleTo(b) / RADIANS;
}

/** The first frame at or after a time */
function frameAt(poses: ReplayPose[], time: number) {
  let low = 0;
  let high = poses.length - 1;
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((poses[middle]?.time ?? 0) < time - 1e-4) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** The swing around one cut as the game rates it, from the recorded frames */
export interface MeasuredSwing {
  /** Degrees of swing counted before the cut, and the rating they give */
  beforeDegrees: number;
  beforeRating: number;
  afterDegrees: number;
  afterRating: number;
  /** The blade on the frame it crossed the note's plane (the cut's frame when it never did), viewer axes */
  blade: { bottom: Vector3; top: Vector3 };
  /** Unit normal of the plane the blade swung through the note in */
  planeNormal: Vector3;
  /**
   * The blade's plane on the cut's frame and the frames either side, where the game measures the cut's distance from the
   * note's centre: recorders stamp some cuts a frame early or late
   */
  cutPlanes: { point: Vector3; normal: Vector3 }[];
  /** The tip's path from the start of the counted swing before the cut to its end after it */
  path: Vector3[];
  /** Index into `path` of the frame the blade crossed the note's plane */
  cutAt: number;
  /** Whether the tip crossed the note's plane within the game's 0.4 s; without it nothing after the cut is rated */
  crossed: boolean;
}

/** The plane through the note's centre across its arrow (the note's up axis), which the game waits for the tip to cross */
export interface NotePlane {
  point: Vector3;
  normal: Vector3;
}

// `SaberMovementData.ComputeSwingRating`: segment angles back from `newest`, the first one replaced by `first` when given
function ratingBack(segments: Segment[], newest: number, first?: number) {
  const reference = segments[newest];
  if (reference?.normal == null) return { degrees: 0, from: newest };
  let degrees = first ?? reference.angle;
  let from = newest;
  let visited = reference.time;
  for (let index = newest - 1; index >= 1 && reference.time - visited < SWING_SECONDS; index--) {
    const segment = segments[index];
    if (segment?.normal == null) break;
    const apart = degreesBetween(segment.normal, reference.normal);
    if (apart > 90) break;
    degrees += segment.angle * normalWeight(apart);
    visited = segment.time;
    from = index;
  }
  return { degrees, from };
}

/**
 * The game's swing ratings around a cut (`SaberSwingRatingCounter`): from the cut's frame on, the swing before the cut
 * keeps growing until the tip crosses the note's plane; the segment that crosses it is split between before and after,
 * and every later segment adds to the swing after the cut, against the crossing segment's plane, for 0.4 s.
 */
export function measureSwing(
  poses: ReplayPose[],
  hand: 0 | 1,
  time: number,
  notePlane: NotePlane,
): MeasuredSwing | null {
  if (poses.length < 3) return null;
  const cut = frameAt(poses, time);
  const side = hand === 0 ? 'leftHand' : 'rightHand';
  // Wide enough for 0.4 s either side at any frame rate the recorders write
  const offset = Math.max(0, cut - 200);
  const segments = segmentsOf(poses, side, offset, cut + 200);
  const start = cut - offset;
  const cutTime = segments[start]?.time;
  if (cutTime === undefined || segments[start]?.normal == null) return null;
  const normal = notePlane.normal.clone().normalize();
  const sideOf = (point: Vector3) => point.clone().sub(notePlane.point).dot(normal);

  let before = ratingBack(segments, start);
  let after = 0;
  let crossing = -1;
  let last = start;
  for (let index = start; index < segments.length; index++) {
    const segment = segments[index];
    const previous = segments[index - 1];
    if (segment?.normal == null || previous === undefined || segment.time - cutTime > SWING_SECONDS) break;
    last = index;
    if (crossing < 0) {
      const [was, now] = [sideOf(previous.top), sideOf(segment.top)];
      if (was !== 0 && Math.sign(was) === Math.sign(now)) {
        before = ratingBack(segments, index);
        continue;
      }
      crossing = index;
      const share = was === now ? 1 : Math.abs(was) / Math.abs(was - now);
      before = ratingBack(segments, index, segment.angle * share);
      after = segment.angle * (1 - share);
    } else {
      const reference = segments[crossing]?.normal;
      if (reference == null) break;
      const apart = degreesBetween(segment.normal, reference);
      if (apart > 90) break;
      after += segment.angle * normalWeight(apart);
    }
    if (after >= AFTER_CUT_DEGREES) break;
  }

  const at = crossing < 0 ? start : crossing;
  const atSegment = segments[at];
  if (atSegment?.normal == null) return null;
  const first = Math.max(0, before.from - 1);
  return {
    beforeDegrees: before.degrees,
    beforeRating: Math.min(1, before.degrees / BEFORE_CUT_DEGREES),
    afterDegrees: after,
    afterRating: Math.min(1, after / AFTER_CUT_DEGREES),
    blade: { bottom: atSegment.bottom, top: atSegment.top },
    planeNormal: atSegment.normal,
    cutPlanes: [start, start - 1, start + 1].flatMap((index) => {
      const segment = segments[index];
      return segment?.normal == null ? [] : [{ point: segment.bottom, normal: segment.normal }];
    }),
    path: segments.slice(first, last + 1).map((segment) => segment.top),
    cutAt: at - first,
    crossed: crossing >= 0,
  };
}

/**
 * Distance from a note's centre to the plane the blade cut in: of the frames around the cut, the one closest to the
 * recorded distance, so a cut stamped a frame off isn't a mismatch while a distance no frame gives still is
 */
export function centreDistance(swing: MeasuredSwing, noteCentre: Vector3, recorded: number) {
  let best: { distance: number; plane: MeasuredSwing['cutPlanes'][number] } | null = null;
  for (const plane of swing.cutPlanes) {
    const distance = Math.abs(noteCentre.clone().sub(plane.point).dot(plane.normal));
    if (best === null || Math.abs(distance - recorded) < Math.abs(best.distance - recorded)) best = { distance, plane };
  }
  return best;
}

/** Accuracy points of a cut this far from the note's centre */
export function accuracyPoints(distance: number, center = 15) {
  return roundToEven(center * (1 - Math.min(1, Math.max(0, distance / MAX_CENTRE_DISTANCE))));
}

/**
 * Distances from the note's centre that give each accuracy score: `[from, to)` in metres. 15 needs the cut within 1 cm of
 * the centre, every point less is a 2 cm band further out, and 0 starts at 29 cm.
 */
export function accuracyBand(points: number, center = 15): [number, number] {
  const step = MAX_CENTRE_DISTANCE / center;
  const from = points >= center ? 0 : (center - points - 0.5) * step;
  const to = points <= 0 ? Number.POSITIVE_INFINITY : (center - points + 0.5) * step;
  return [Math.max(0, from), to];
}

function roundToEven(value: number) {
  const lower = Math.floor(value);
  const fraction = value - lower;
  if (fraction < 0.5) return lower;
  if (fraction > 0.5) return lower + 1;
  return lower % 2 === 0 ? lower : lower + 1;
}

/** A good cut's score as recorded and as its swing gives it */
export interface ScoreComparison {
  recorded: CutScore;
  measured: CutScore;
  /** Recorded minus measured, per part */
  difference: { before: number; after: number; accuracy: number; total: number };
  swing: MeasuredSwing;
  /** Distance from the note's centre: the replay's, and the one from the blade's plane (null without the note) */
  distance: { recorded: number; measured: number | null };
  /** The blade's plane the measured distance comes from */
  cutPlane: { point: Vector3; normal: Vector3 } | null;
  /**
   * The note was where the game had it: the swing's distance from its centre is within `PLACED_WITHIN` of the recorded one.
   * Further off, the viewer placed the note elsewhere (or the recording is broken) and accuracy isn't judged.
   */
  placed: boolean;
  /** Parts that disagree by more than recording and tracking explain */
  mismatched: ('before' | 'after' | 'accuracy')[];
}

/**
 * Points a part may differ by before it counts as a mismatch. On 69,281 good cuts of 70 people's BeatLeader replays the
 * rebuilt swing gives the recorded points exactly on 97% (before) and 99% (after) of cuts, and differs by these or more on
 * 0.30% and 0.14%; on 32,822 cuts of 25 replays BeatLeader banned for cheating, on 47% and 67%. The note's centre comes
 * from the map, within about 2 cm of the game's.
 */
export const SCORE_TOLERANCE = { before: 10, after: 6, accuracy: 2 } as const;

/**
 * On a person's replay the swing's distance from the note's centre matched the recorded one within 5 mm on 975 of 976 good
 * cuts. Further than this off, the note the viewer drew isn't where the game had it (a map it reads differently, a broken
 * recording), which the replay analyser leaves out of its checks too.
 */
export const PLACED_WITHIN = 0.1;

/** A note's centre and up axis from its matrix (where it was drawn at the cut) */
export function noteFrameOf(matrix: Matrix4 | null) {
  if (matrix === null) return null;
  const centre = new Vector3().setFromMatrixPosition(matrix);
  const up = new Vector3().setFromMatrixColumn(matrix, 1);
  return up.lengthSq() > 1e-10 ? { centre, up: up.normalize() } : null;
}

/**
 * The note's plane from where the note was drawn at the cut, or, without it, from the recorded cut: the plane through the
 * cut point across the saber's direction holds the note's centre, since the centre lies along the cut's normal from it
 */
export function notePlaneOf(event: ReplayNoteEvent, note: { centre: Vector3; up: Vector3 } | null): NotePlane {
  if (note !== null) return { point: note.centre, normal: note.up };
  return {
    point: fromReplay([event.cutPoint.x, event.cutPoint.y, event.cutPoint.z]),
    normal: fromReplay([event.saberDirection.x, event.saberDirection.y, event.saberDirection.z]),
  };
}

export function compareCutScore(
  event: ReplayNoteEvent,
  poses: ReplayPose[],
  note: { centre: Vector3; up: Vector3 } | null,
): ScoreComparison | null {
  const recorded = replayCutScore(event);
  if (recorded === undefined) return null;
  const noteCentre = note?.centre ?? null;
  const swing = measureSwing(poses, event.saberType === 0 ? 0 : 1, event.time, notePlaneOf(event, note));
  if (swing === null) return null;
  const centre = noteCentre === null ? null : centreDistance(swing, noteCentre, event.cutDistanceToCenter);
  const measuredDistance = centre?.distance ?? null;
  const measured = replayCutScore({
    ...event,
    beforeCutRating: swing.beforeRating,
    afterCutRating: swing.afterRating,
    cutDistanceToCenter: measuredDistance ?? event.cutDistanceToCenter,
  });
  if (measured === undefined) return null;
  const difference = {
    before: recorded.before - measured.before,
    after: recorded.after - measured.after,
    accuracy: recorded.accuracy - measured.accuracy,
    total: recorded.total - measured.total,
  };
  const mismatched: ScoreComparison['mismatched'] = [];
  if (Math.abs(difference.before) >= SCORE_TOLERANCE.before) mismatched.push('before');
  if (Math.abs(difference.after) >= SCORE_TOLERANCE.after) mismatched.push('after');
  const placed = measuredDistance !== null && Math.abs(measuredDistance - event.cutDistanceToCenter) <= PLACED_WITHIN;
  if (placed && Math.abs(difference.accuracy) >= SCORE_TOLERANCE.accuracy) mismatched.push('accuracy');
  return {
    recorded,
    measured,
    difference,
    swing,
    distance: { recorded: event.cutDistanceToCenter, measured: measuredDistance },
    cutPlane: centre?.plane ?? null,
    placed,
    mismatched,
  };
}
