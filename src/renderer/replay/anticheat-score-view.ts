import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  Color,
  DoubleSide,
  Group,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  Vector2,
  Vector3,
} from 'three';

import type { Rgb } from '../../core/colors';
import { accuracyBand, AFTER_CUT_DEGREES, BEFORE_CUT_DEGREES, type ScoreComparison } from '../../core/replay/cut-score';
import { fromReplay } from '../../core/replay/note-hitbox';
import type { ReplayNoteEvent } from '../../core/replay/types';
import { withoutBloom } from './overlay-material';

// What a cut's score is made of, drawn where it happened. On the note: the bands of the centre slice a cut plane has to
// pass through for each accuracy score (15 in the middle strip, a point less every 2 cm out), the band the recorded score
// needs outlined, the plane the replay says the blade cut in (white) and the one its swing cut in (saber colour). At the
// saber's hilt: how far the blade swung before and after the cut as the game counts it, against the 100° and 60° a full
// score needs.

/** Bands drawn out from the centre; past these a cut scores 9 accuracy or less and the bands only crowd the note */
const BANDS = 6;
/** How far the drawn bands reach along the cut, either side of the centre (note units) */
const HALF_LENGTH = 0.34;
/** Drawn just in front of the note's face so the bands read over the note (note units) */
const FACE_Z = 0.27;
const ARC_RADIUS = 0.42;

const GREEN: Rgb = [0.3, 1, 0.45];
const AMBER: Rgb = [1, 0.7, 0.15];
const RED: Rgb = [1, 0.25, 0.3];
const WHITE: Rgb = [1, 1, 1];

/** Green at 15, through yellow, to red where little accuracy is left */
export function bandColor(points: number, center = 15): Rgb {
  const share = Math.max(0, Math.min(1, (center - points) / BANDS));
  if (share <= 0.5) {
    const t = share / 0.5;
    return [GREEN[0] + (1 - GREEN[0]) * t, 1 - 0.05 * t, GREEN[2] * (1 - t) + 0.25 * t];
  }
  const t = (share - 0.5) / 0.5;
  return [1, 0.95 - 0.7 * t, 0.25 + 0.05 * t];
}

function surface(color: Rgb, opacity: number) {
  return withoutBloom(
    new MeshBasicMaterial({
      color: new Color(...color),
      transparent: true,
      opacity,
      depthWrite: false,
      depthTest: false,
      side: DoubleSide,
      toneMapped: false,
    }),
  );
}

function bar(from: Vector3, to: Vector3, thickness: number, material: MeshBasicMaterial) {
  const length = from.distanceTo(to);
  const mesh = new Mesh(new BoxGeometry(thickness, thickness, Math.max(length, 1e-4)), material);
  mesh.position.copy(from).add(to).multiplyScalar(0.5);
  mesh.lookAt(to);
  return mesh;
}

function polygon(points: Vector3[], material: MeshBasicMaterial) {
  const geometry = new BufferGeometry();
  geometry.setAttribute(
    'position',
    new BufferAttribute(new Float32Array(points.flatMap((point) => point.toArray())), 3),
  );
  const index: number[] = [];
  for (let corner = 1; corner < points.length - 1; corner++) index.push(0, corner, corner + 1);
  geometry.setIndex(index);
  return new Mesh(geometry, material);
}

/** A plane through the note's centre slice, as the line it draws there: its offset across and its direction along */
interface Trace {
  across: Vector2;
  along: Vector2;
  /** Offset of the line from the centre along `across`, in note units */
  offset: number;
  /** Note units the line moves across per metre the plane moves from the centre */
  perMetre: number;
}

/**
 * Where a plane (given in the player's space) meets the note's centre slice, the plane through its centre facing the
 * player. Null when the plane lies nearly in that slice, so it draws no line.
 */
function traceOf(point: Vector3, normal: Vector3, toNote: Matrix4, scale: number): Trace | null {
  const local = point.clone().applyMatrix4(toNote);
  const direction = normal.clone().transformDirection(toNote);
  const flat = Math.hypot(direction.x, direction.y);
  if (flat < 0.2) return null;
  const across = new Vector2(direction.x / flat, direction.y / flat);
  return {
    across,
    along: new Vector2(-across.y, across.x),
    offset: local.dot(direction) / flat,
    perMetre: 1 / (scale * flat),
  };
}

function strip(trace: Trace, from: number, to: number, material: MeshBasicMaterial) {
  const at = (across: number, along: number) =>
    new Vector3(
      trace.across.x * across + trace.along.x * along,
      trace.across.y * across + trace.along.y * along,
      FACE_Z,
    );
  return polygon([at(from, -HALF_LENGTH), at(to, -HALF_LENGTH), at(to, HALF_LENGTH), at(from, HALF_LENGTH)], material);
}

function line(trace: Trace, across: number, thickness: number, material: MeshBasicMaterial, reach = HALF_LENGTH) {
  const at = (along: number) =>
    new Vector3(
      trace.across.x * across + trace.along.x * along,
      trace.across.y * across + trace.along.y * along,
      FACE_Z + 0.002,
    );
  return bar(at(-reach), at(reach), thickness, material);
}

/** A flat fan at `centre` in the plane with `normal`, from `start` turned by `degrees` (signed) */
function fan(
  centre: Vector3,
  normal: Vector3,
  start: Vector3,
  degrees: number,
  radius: number,
  material: MeshBasicMaterial,
) {
  const steps = Math.max(2, Math.ceil(Math.abs(degrees) / 4));
  const points = [centre.clone()];
  for (let step = 0; step <= steps; step++) {
    const angle = ((degrees * step) / steps) * (Math.PI / 180);
    points.push(centre.clone().addScaledVector(start.clone().applyAxisAngle(normal, angle), radius));
  }
  return polygon(points, material);
}

function arc(
  centre: Vector3,
  normal: Vector3,
  start: Vector3,
  degrees: number,
  radius: number,
  material: MeshBasicMaterial,
) {
  const group = new Group();
  const steps = Math.max(2, Math.ceil(Math.abs(degrees) / 4));
  let previous = centre.clone().addScaledVector(start, radius);
  for (let step = 1; step <= steps; step++) {
    const angle = ((degrees * step) / steps) * (Math.PI / 180);
    const next = centre.clone().addScaledVector(start.clone().applyAxisAngle(normal, angle), radius);
    group.add(bar(previous, next, 0.006, material));
    previous = next;
  }
  return group;
}

/** A cut line on the note's face, seen from the player: x right, y up, metres from the note's centre */
export interface FaceLine {
  /** Unit direction across the line */
  across: [number, number];
  /** The line's offset from the centre along `across` */
  offset: number;
  /** Metres across per metre the plane moves from the centre (1 when the plane is square to the face) */
  stretch: number;
}

/** The swing's and the recorded cut's lines on the note's face, for drawing the cut flat */
export function faceOf(comparison: ScoreComparison, event: ReplayNoteEvent, notePose: Matrix4 | null) {
  if (notePose === null) return null;
  const toNote = notePose.clone().invert();
  const scale = new Vector3().setFromMatrixColumn(notePose, 0).length() || 1;
  const asFace = (trace: Trace | null): FaceLine | null =>
    trace === null
      ? null
      : { across: [trace.across.x, trace.across.y], offset: trace.offset * scale, stretch: trace.perMetre * scale };
  const plane = comparison.cutPlane ?? { point: comparison.swing.blade.bottom, normal: comparison.swing.planeNormal };
  const recorded =
    Math.hypot(event.cutNormal.x, event.cutNormal.y, event.cutNormal.z) > 0.5
      ? traceOf(
          fromReplay([event.cutPoint.x, event.cutPoint.y, event.cutPoint.z]),
          fromReplay([event.cutNormal.x, event.cutNormal.y, event.cutNormal.z]).normalize(),
          toNote,
          scale,
        )
      : null;
  return { swing: asFace(traceOf(plane.point, plane.normal, toNote, scale)), recorded: asFace(recorded) };
}

export interface ScoreDrawing {
  /** Parts placed with the note's matrix at the cut */
  onNote: Group;
  /** Parts in the player's space */
  fixed: Group;
}

/**
 * The score view of one cut. `notePose` is the note's matrix at the cut in the player's space (its scale included);
 * `saberColor` colours the swing.
 */
export function drawScore(
  comparison: ScoreComparison,
  event: ReplayNoteEvent,
  notePose: Matrix4 | null,
  saberColor: Rgb,
): ScoreDrawing {
  const onNote = new Group();
  const fixed = new Group();
  const { swing, recorded } = comparison;

  if (notePose !== null) {
    const toNote = notePose.clone().invert();
    const scale = new Vector3().setFromMatrixColumn(notePose, 0).length() || 1;
    const plane = comparison.cutPlane ?? { point: swing.blade.bottom, normal: swing.planeNormal };
    const measured = traceOf(plane.point, plane.normal, toNote, scale);
    if (measured !== null) {
      // The bands are planes parallel to the swing's, at the distances from the centre each score needs
      for (let points = 15; points > 15 - BANDS; points--) {
        const [from, to] = accuracyBand(points);
        const material = surface(bandColor(points), points === 15 ? 0.65 : 0.45);
        if (from === 0) onNote.add(strip(measured, -to * measured.perMetre, to * measured.perMetre, material));
        else {
          onNote.add(strip(measured, from * measured.perMetre, to * measured.perMetre, material));
          onNote.add(strip(measured, -to * measured.perMetre, -from * measured.perMetre, material.clone()));
        }
      }
      // The band the recorded accuracy needs, outlined on both sides of the centre
      const [from, to] = accuracyBand(recorded.accuracy);
      const outline = surface(WHITE, 0.85);
      for (const edge of [from, Math.min(to, 0.3)]) {
        if (edge === 0) continue;
        onNote.add(
          line(measured, edge * measured.perMetre, 0.004, outline),
          line(measured, -edge * measured.perMetre, 0.004, outline),
        );
      }
      const off = comparison.mismatched.includes('accuracy');
      onNote.add(line(measured, measured.offset, 0.012, surface(off ? RED : saberColor, 0.95), HALF_LENGTH + 0.08));
    }
    if (Math.hypot(event.cutNormal.x, event.cutNormal.y, event.cutNormal.z) > 0.5) {
      const point = fromReplay([event.cutPoint.x, event.cutPoint.y, event.cutPoint.z]);
      const normal = fromReplay([event.cutNormal.x, event.cutNormal.y, event.cutNormal.z]).normalize();
      const reported = traceOf(point, normal, toNote, scale);
      if (reported !== null)
        onNote.add(line(reported, reported.offset, 0.008, surface(WHITE, 0.95), HALF_LENGTH + 0.08));
    }
  }

  // The swing at the hilt: back from the blade by the degrees counted before the cut, forward by those after it
  const hilt = swing.blade.bottom;
  const blade = swing.blade.top.clone().sub(hilt).normalize();
  const normal = swing.planeNormal.clone();
  const next = swing.path[swing.cutAt + 1] ?? swing.path[swing.cutAt];
  const previous = swing.path[swing.cutAt - 1] ?? swing.path[swing.cutAt];
  const forward = next !== undefined && previous !== undefined ? next.clone().sub(previous) : new Vector3();
  const sense = blade.clone().applyAxisAngle(normal, 0.05).sub(blade).dot(forward) >= 0 ? 1 : -1;
  const full = (rating: number) => (rating >= 1 ? GREEN : AMBER);
  const beforeColor = comparison.mismatched.includes('before') ? RED : full(swing.beforeRating);
  const afterColor = comparison.mismatched.includes('after') ? RED : full(swing.afterRating);
  fixed.add(
    fan(hilt, normal, blade, -sense * Math.min(swing.beforeDegrees, 180), ARC_RADIUS, surface(beforeColor, 0.3)),
    fan(hilt, normal, blade, sense * Math.min(swing.afterDegrees, 180), ARC_RADIUS, surface(afterColor, 0.3)),
    arc(hilt, normal, blade, -sense * BEFORE_CUT_DEGREES, ARC_RADIUS + 0.04, surface(WHITE, 0.55)),
    arc(hilt, normal, blade, sense * AFTER_CUT_DEGREES, ARC_RADIUS + 0.04, surface(WHITE, 0.55)),
    bar(hilt, hilt.clone().addScaledVector(blade, ARC_RADIUS + 0.08), 0.01, surface(saberColor, 0.95)),
  );
  return { onNote, fixed };
}
