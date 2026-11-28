import { Vector3 } from 'three';
import { describe, expect, test } from 'vite-plus/test';

import { accuracyBand, accuracyPoints, compareCutScore, measureSwing, SCORE_TOLERANCE } from './cut-score';
import type { ReplayNoteEvent, ReplayPose, ReplayTransform } from './types';

const still: ReplayTransform = { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } };

/**
 * A right saber with its hilt at (0, 1, 0) swinging down about the x axis: at `degrees(t)` the blade points from straight
 * up (90) through straight ahead (0) to straight down (-90). Poses are in the replay's axes, 100 frames a second.
 */
function swingPoses(degrees: (time: number) => number, seconds = 1): ReplayPose[] {
  return Array.from({ length: Math.round(seconds * 100) + 1 }, (_, frame) => {
    const time = frame / 100;
    const half = (degrees(time) * Math.PI) / 360;
    const hand: ReplayTransform = {
      position: { x: 0, y: 1, z: 0 },
      rotation: { x: -Math.sin(half), y: 0, z: 0, w: Math.cos(half) },
    };
    return { time, fps: 100, head: still, leftHand: still, rightHand: hand };
  });
}

const downwards = (time: number) => 90 - 300 * time;

function must<T>(value: T | null): T {
  if (value === null) throw new Error('nothing was measured');
  return value;
}
/** The plane through the note's centre, a metre ahead of the hilt at its height, across a down arrow */
const plane = { point: new Vector3(0, 1, -1), normal: new Vector3(0, 1, 0) };

describe('cut scores from the swing', () => {
  test('accuracy bands are 2 cm wide, with 15 in the middle centimetre either side', () => {
    expect(accuracyBand(15)).toEqual([0, expect.closeTo(0.01, 6)]);
    expect(accuracyBand(14).map((value) => Number(value.toFixed(6)))).toEqual([0.01, 0.03]);
    expect(accuracyBand(0)[0]).toBeCloseTo(0.29, 6);
    expect(accuracyBand(0)[1]).toBe(Number.POSITIVE_INFINITY);
    expect(accuracyPoints(0.005)).toBe(15);
    expect(accuracyPoints(0.02)).toBe(14);
    // 15 × (1 − 0.29 / 0.3) is exactly a half, which the game rounds to the even 0
    expect(accuracyPoints(0.29)).toBe(0);
    expect(accuracyPoints(0.5)).toBe(0);
  });

  test('a swing is counted before the cut until it started, and after it up to the 60° a full rating needs', () => {
    const swing = must(measureSwing(swingPoses(downwards), 1, 0.3, plane));
    expect(swing).not.toBeNull();
    expect(swing.crossed).toBe(true);
    // From straight up to straight ahead
    expect(swing.beforeDegrees).toBeCloseTo(90, 3);
    expect(swing.beforeRating).toBeCloseTo(0.9, 3);
    expect(swing.afterDegrees).toBeGreaterThanOrEqual(60);
    expect(swing.afterRating).toBe(1);
    expect(swing.planeNormal.x).toBeCloseTo(Math.sign(swing.planeNormal.x), 6);
  });

  test('the swing before the cut only counts the last 0.4 seconds', () => {
    // 150° a second from straight up: by the cut at 0.6 s the blade swung 90°, 60° of them in the last 0.4 s (and the cut
    // frame's own 1.5°, give or take a frame at the window's edge)
    const slow = must(
      measureSwing(
        swingPoses((time) => 90 - 150 * time),
        1,
        0.6,
        plane,
      ),
    );
    expect(slow.beforeDegrees).toBeGreaterThanOrEqual(60);
    expect(slow.beforeDegrees).toBeLessThanOrEqual(63);
  });

  test('a swing that turns back after the cut stops counting when it does', () => {
    // Down to 20° past straight ahead, then back up
    const back = must(
      measureSwing(
        swingPoses((time) => (time <= 0.3667 ? downwards(time) : -20 + 300 * (time - 0.3667))),
        1,
        0.3,
        plane,
      ),
    );
    expect(back.afterDegrees).toBeGreaterThan(17);
    expect(back.afterDegrees).toBeLessThan(23);
    expect(back.afterRating).toBeLessThan(0.4);
  });

  test('the cut segment is split where the tip crosses the note plane', () => {
    // The tip reaches the note's height 1.5° into the frame at 0.3 s
    const split = must(
      measureSwing(swingPoses(downwards), 1, 0.3, {
        point: new Vector3(0, 1 + Math.sin((1.5 * Math.PI) / 180), -1),
        normal: new Vector3(0, 1, 0),
      }),
    );
    expect(split.beforeDegrees).toBeCloseTo(88.5, 1);
  });

  test('a recorded score the swing doesn’t give is a mismatch, a small gap is not', () => {
    const poses = swingPoses(downwards);
    const event = (beforeCutRating: number): ReplayNoteEvent => ({
      noteId: { time: 0.3, lineLayer: 1, lineIndex: 1, colorType: 1, cutDirection: 1, scoringType: 1 },
      eventType: 1,
      cutPoint: { x: 0, y: 1, z: 1 },
      cutNormal: { x: 1, y: 0, z: 0 },
      saberDirection: { x: 0, y: -1, z: 0 },
      saberType: 1,
      directionOk: true,
      saberSpeed: 5,
      cutAngle: 0,
      cutDistanceToCenter: 0,
      cutDirectionDeviation: 0,
      beforeCutRating,
      afterCutRating: 1,
      time: 0.3,
      unityTimescale: 1,
      timeSyncTimescale: 1,
    });
    // The swing gives 0.9 × 70 = 63 before the cut
    const close = must(compareCutScore(event(0.9 + (SCORE_TOLERANCE.before - 1) / 70), poses, null));
    expect(close.measured.before).toBe(63);
    expect(close.mismatched).toEqual([]);
    const full = must(compareCutScore(event(1), poses, null));
    expect(full.difference.before).toBe(7);
    expect(full.mismatched).toEqual([]);
    expect(must(compareCutScore(event(0.9), poses, null)).difference.total).toBe(0);
    // A 40° flick that stops at the note, recorded as a full swing either side
    const flick = swingPoses((time) => Math.max(0, 40 - 300 * time));
    const claimed = must(
      compareCutScore({ ...event(1), time: 0.13 }, flick, { centre: new Vector3(0, 1, -1), up: new Vector3(0, 1, 0) }),
    );
    expect(claimed.swing.beforeDegrees).toBeCloseTo(40, 0);
    expect(claimed.measured.before).toBe(28);
    expect(claimed.mismatched).toEqual(expect.arrayContaining(['before', 'after']));
    expect(claimed.distance.measured).toBeCloseTo(0, 6);
  });
});
