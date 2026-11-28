import { ChevronLeft, ChevronRight, Repeat, StepBack, StepForward, X } from 'lucide-react';
import { useTranslations } from 'use-intl';

import type { AnticheatRules } from '../../core/replay/anticheat';
import { accuracyBand, AFTER_CUT_DEGREES, BEFORE_CUT_DEGREES } from '../../core/replay/cut-score';
import { bandColor } from '../../renderer/replay/anticheat-score-view';
import { HUMAN_SCALE_NEEDED } from '../../core/replay/note-hitbox';
import type { Inspection, ScoreInspection } from '../../renderer/replay/anticheat-inspector';
import { number, preciseClock } from './anticheat-format';
import { cssColor, type PlacedMark } from './anticheat-marks';

import { Button } from '@/components/ui/button';
import { Kbd } from '@/components/ui/kbd';

interface InspectorCardProps {
  focused: PlacedMark;
  findingTitle: string;
  position: number;
  total: number;
  rules: AnticheatRules | null;
  tolerance: number | null;
  inspection: Inspection | null;
  onStep: (delta: -1 | 1) => void;
  onFrame: (delta: -1 | 1) => void;
  onReplay: () => void;
  onClose: () => void;
}

function Row({ label, value, state }: { label: string; value: string; state?: 'bad' | 'good' | null }) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-3 py-1">
      <dt className="text-muted-foreground text-xs">{label}</dt>
      <dd
        className={`m-0 text-right text-xs tabular-nums ${state === 'bad' ? 'font-semibold text-red-400' : state === 'good' ? 'text-emerald-400' : ''}`}
      >
        {value}
      </dd>
    </div>
  );
}

const centimetres = (metres: number | null) => number(metres === null ? null : metres * 100, 1);

/** Height of the face above the gauges, and pixels per metre on it: the note is 0.5 m wide */
const FACE = 140;
const PX = 220;
const BANDS_DRAWN = 6;
const SABERS = ['rgb(255 90 90)', 'rgb(90 165 255)'];

/** A swing gauge: the degrees the swing gave against the full score's, and where the recorded points put it */
function Gauge({ label, degrees, needed, recordedRating, off }: { label: string; degrees: number; needed: number; recordedRating: number; off: boolean }) {
  const width = 236;
  const at = (value: number) => 8 + (Math.min(value, needed * 1.5) / (needed * 1.5)) * (width - 16);
  const fill = off ? 'rgb(255 70 80)' : degrees >= needed ? 'rgb(80 230 120)' : 'rgb(255 180 40)';
  return (
    <g>
      <text x={8} y={10} fontSize={10} fill="currentColor" opacity={0.7}>
        {label}
      </text>
      <rect x={8} y={16} width={width - 16} height={8} rx={2} fill="currentColor" opacity={0.12} />
      <rect x={8} y={16} width={Math.max(0, at(degrees) - 8)} height={8} rx={2} fill={fill} opacity={0.85} />
      <line x1={at(needed)} x2={at(needed)} y1={13} y2={27} stroke="currentColor" strokeWidth={1.5} opacity={0.8} />
      <line x1={at(recordedRating * needed)} x2={at(recordedRating * needed)} y1={12} y2={28} stroke="white" strokeWidth={2} strokeDasharray="3 2" />
    </g>
  );
}

/**
 * The cut seen on the note's face: the accuracy bands (green 15 in the middle strip, a point less every 2 cm out) square to
 * the swing, the band the recorded accuracy needs outlined, the swing's cut (saber colour) and the recorded one (white);
 * below, how far the blade swung before and after the cut against what a full score needs, the dashed mark where the
 * recorded points put it.
 */
function ScoreFigure({ score, hand }: { score: ScoreInspection; hand: number | null }) {
  const t = useTranslations('anticheat.inspector');
  const face = score.face;
  const saber = SABERS[hand === 0 ? 0 : 1] ?? SABERS[1];
  const swing = face?.swing ?? null;
  const rotation = (across: [number, number]) => (-Math.atan2(across[1], across[0]) * 180) / Math.PI;
  const [recordedFrom, recordedTo] = accuracyBand(score.recorded.accuracy);
  const bands = Array.from({ length: BANDS_DRAWN }, (_, index) => 15 - index);
  return (
    <svg viewBox={`0 0 252 ${String(FACE + 84)}`} className="w-full" role="img" aria-label={t('scoreFigure')}>
      <defs>
        <clipPath id="score-face">
          <rect x={-0.25 * PX} y={-0.25 * PX} width={0.5 * PX} height={0.5 * PX} rx={14} />
        </clipPath>
      </defs>
      <rect x={126 - 0.25 * PX} y={FACE / 2 - 0.25 * PX} width={0.5 * PX} height={0.5 * PX} rx={14} fill="currentColor" opacity={0.1} />
      <g clipPath="url(#score-face)" transform={`translate(126 ${String(FACE / 2)})`}>
        {swing !== null && (
          <g transform={`rotate(${String(rotation(swing.across))})`}>
            {bands.map((points) => {
              const [from, to] = accuracyBand(points);
              const color = cssColor(bandColor(points));
              const reach = Math.min(to, 0.4) * swing.stretch * PX;
              const start = from * swing.stretch * PX;
              return from === 0 ? (
                <rect key={points} x={-reach} y={-FACE} width={2 * reach} height={2 * FACE} fill={color} opacity={0.75} />
              ) : (
                <g key={points} fill={color} opacity={0.5}>
                  <rect x={start} y={-FACE} width={reach - start} height={2 * FACE} />
                  <rect x={-reach} y={-FACE} width={reach - start} height={2 * FACE} />
                </g>
              );
            })}
            {[recordedFrom, Math.min(recordedTo, 0.4)]
              .filter((edge) => edge > 0)
              .flatMap((edge) => [edge, -edge])
              .map((edge) => (
                <line key={edge} x1={edge * swing.stretch * PX} x2={edge * swing.stretch * PX} y1={-FACE} y2={FACE} stroke="white" strokeWidth={1.2} strokeDasharray="4 3" />
              ))}
            <line x1={swing.offset * PX} x2={swing.offset * PX} y1={-FACE} y2={FACE} stroke={score.mismatched.includes('accuracy') ? 'rgb(255 70 80)' : saber} strokeWidth={3} />
          </g>
        )}
        {face?.recorded != null && (
          <g transform={`rotate(${String(rotation(face.recorded.across))})`}>
            <line x1={face.recorded.offset * PX} x2={face.recorded.offset * PX} y1={-FACE} y2={FACE} stroke="white" strokeWidth={2} />
          </g>
        )}
        {score.dot ? (
          <circle r={0.05 * PX} fill="white" opacity={0.9} />
        ) : (
          <polygon points={`${String(-0.12 * PX)},${String(-0.03 * PX)} ${String(0.12 * PX)},${String(-0.03 * PX)} 0,${String(0.09 * PX)}`} fill="white" opacity={0.9} />
        )}
      </g>
      {swing === null && (
        <text x={126} y={FACE - 4} textAnchor="middle" fontSize={10} fill="currentColor" opacity={0.7}>
          {t('scoreNoFace')}
        </text>
      )}
      <g transform={`translate(0 ${String(FACE + 4)})`}>
        <Gauge label={t('scoreGaugeBefore', { degrees: number(score.beforeDegrees, 0), needed: BEFORE_CUT_DEGREES })} degrees={score.beforeDegrees} needed={BEFORE_CUT_DEGREES} recordedRating={score.recorded.before / 70} off={score.mismatched.includes('before')} />
      </g>
      <g transform={`translate(0 ${String(FACE + 44)})`}>
        <Gauge label={t('scoreGaugeAfter', { degrees: number(score.afterDegrees, 0), needed: AFTER_CUT_DEGREES })} degrees={score.afterDegrees} needed={AFTER_CUT_DEGREES} recordedRating={score.recorded.after / 30} off={score.mismatched.includes('after')} />
      </g>
    </svg>
  );
}

/** A cut's score parts as the replay recorded them and as the swing gives them */
function ScoreRows({ score, hand }: { score: ScoreInspection; hand: number | null }) {
  const t = useTranslations('anticheat.inspector');
  const state = (part: 'before' | 'after' | 'accuracy') => (score.mismatched.includes(part) ? 'bad' : 'good');
  const [from, to] = accuracyBand(score.recorded.accuracy);
  const band = from === 0 ? t('scoreBandCentre', { to: centimetres(to) }) : Number.isFinite(to) ? t('scoreBandOf', { from: centimetres(from), to: centimetres(to) }) : t('scoreBandEdge', { from: centimetres(from) });
  return (
    <>
      <p className="m-0 text-xs font-medium">{t('score')}</p>
      <ScoreFigure score={score} hand={hand} />
      <dl className="divide-border m-0 grid divide-y">
        <Row
          label={t('scoreBefore')}
          value={t('scoreSwing', { recorded: score.recorded.before, measured: score.measured.before, degrees: number(score.beforeDegrees, 0), needed: BEFORE_CUT_DEGREES })}
          state={state('before')}
        />
        <Row
          label={t('scoreAfter')}
          value={t('scoreSwing', { recorded: score.recorded.after, measured: score.measured.after, degrees: number(score.afterDegrees, 0), needed: AFTER_CUT_DEGREES })}
          state={state('after')}
        />
        <Row
          label={t('scoreAccuracy')}
          value={t(score.placed ? 'scoreCentre' : 'scoreCentreUnplaced', {
            recorded: score.recorded.accuracy,
            measured: score.distance.measured === null ? '–' : score.measured.accuracy,
            recordedDistance: centimetres(score.distance.recorded),
            measuredDistance: centimetres(score.distance.measured),
          })}
          state={score.placed ? state('accuracy') : null}
        />
        <Row label={t('scoreBand')} value={band} />
        <Row
          label={t('scoreTotal')}
          value={t('scoreTotalOf', { recorded: score.recorded.total, maximum: score.recorded.maximum, measured: score.measured.total })}
          state={score.mismatched.length > 0 ? 'bad' : 'good'}
        />
      </dl>
      <p className="text-muted-foreground m-0 text-xs leading-relaxed">{t('scoreLegend')}</p>
    </>
  );
}

/** The cut being looked at: what the game recorded, what the scene measured, and what the game allows */
export function InspectorCard({
  focused,
  findingTitle,
  position,
  total,
  rules,
  tolerance,
  inspection,
  onStep,
  onFrame,
  onReplay,
  onClose,
}: InspectorCardProps) {
  const t = useTranslations('anticheat.inspector');
  const { mark } = focused;
  const cut = mark.cut;
  const hand = mark.hand === 0 ? t('left') : mark.hand === 1 ? t('right') : null;
  const minSpeed = rules?.minBladeSpeed ?? 2;
  const deviation = cut === undefined ? null : Math.abs(cut.deviation);
  const sweep = inspection?.sweep ?? null;
  return (
    <section className="border-border bg-muted/30 grid gap-2 rounded-md border p-3" aria-label={t('title')}>
      <div className="flex items-start gap-2">
        <div className="grid min-w-0 flex-1 gap-0.5">
          <span className="truncate text-sm font-medium">{findingTitle}</span>
          <span className="text-muted-foreground text-xs tabular-nums">
            {preciseClock(mark.time)}
            {hand === null ? '' : ` · ${hand}`}
            {total > 1 ? ` · ${t('position', { position, total })}` : ''}
          </span>
        </div>
        <Button variant="ghost" size="icon-sm" aria-label={t('close')} onClick={onClose}>
          <X />
        </Button>
      </div>
      {mark.label !== '' && <p className="m-0 text-sm">{mark.label}</p>}
      <div className="flex flex-wrap items-center gap-1">
        <Button variant="outline" size="sm" aria-label={t('previous')} disabled={total < 2} onClick={() => onStep(-1)}>
          <ChevronLeft aria-hidden />
          <Kbd>[</Kbd>
        </Button>
        <Button variant="outline" size="sm" aria-label={t('next')} disabled={total < 2} onClick={() => onStep(1)}>
          <Kbd>]</Kbd>
          <ChevronRight aria-hidden />
        </Button>
        <Button variant="outline" size="sm" aria-label={t('frameBack')} onClick={() => onFrame(-1)}>
          <StepBack aria-hidden />
          <Kbd>,</Kbd>
        </Button>
        <Button variant="outline" size="sm" aria-label={t('frameForward')} onClick={() => onFrame(1)}>
          <Kbd>.</Kbd>
          <StepForward aria-hidden />
        </Button>
        <Button variant="outline" size="sm" onClick={onReplay}>
          <Repeat aria-hidden />
          {t('replay')}
          <Kbd>R</Kbd>
        </Button>
      </div>
      {cut !== undefined && (
        <dl className="divide-border m-0 grid divide-y">
          {!cut.recorded && <Row label={t('values')} value={t('notRecorded')} state="bad" />}
          {mark.note !== null && mark.note.direction !== 8 && tolerance !== null && (
            <Row
              label={t('direction')}
              value={t('degreesOf', { value: number(deviation), limit: tolerance })}
              state={deviation !== null && deviation > tolerance + 0.5 ? 'bad' : 'good'}
            />
          )}
          {inspection?.angle != null && (
            <Row label={t('directionDrawn')} value={t('degrees', { value: number(Math.abs(inspection.angle)) })} />
          )}
          <Row
            label={t('speed')}
            value={t('speedOf', { value: number(cut.speed, 2), limit: minSpeed })}
            state={cut.recorded && cut.speed < minSpeed - 0.01 ? 'bad' : 'good'}
          />
          {inspection?.tipSpeed != null && (
            <Row label={t('tipSpeed')} value={t('metresPerSecond', { value: number(inspection.tipSpeed, 2) })} />
          )}
          <Row
            label={t('distance')}
            value={t('distanceOf', { value: number(cut.distance, 2) })}
          />
          {sweep !== null && (
            <Row
              label={t('sweep')}
              value={
                sweep.hits
                  ? inspection?.closer === 'previous'
                    ? t('sweepHitPrevious')
                    : t('sweepHit')
                  : Number.isFinite(sweep.scaleNeeded)
                    ? t('sweepMiss', { scale: number(sweep.scaleNeeded, 2) })
                    : t('sweepFar')
              }
              state={sweep.hits ? 'good' : sweep.scaleNeeded > HUMAN_SCALE_NEEDED ? 'bad' : null}
            />
          )}
          <Row label={t('timing')} value={t('milliseconds', { value: number(cut.timeDeviation * 1000, 0) })} />
          <Row
            label={t('ratings')}
            value={t('ratingsOf', {
              before: number(cut.beforeRating * 100, 0),
              after: number(cut.afterRating * 100, 0),
            })}
          />
          {inspection?.frames != null && (
            <Row
              label={t('frames')}
              value={t('milliseconds', { value: number((inspection.frames[1] - inspection.frames[0]) * 1000, 1) })}
            />
          )}
        </dl>
      )}
      {inspection?.score != null && <ScoreRows score={inspection.score} hand={mark.hand} />}
      {cut !== undefined && <p className="text-muted-foreground m-0 text-xs leading-relaxed">{t('legend')}</p>}
    </section>
  );
}
