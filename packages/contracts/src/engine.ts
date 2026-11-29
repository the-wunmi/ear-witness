import { z } from 'zod';
import { GridHz, GridRequest, IsoDateTime, Probability } from './common.js';

/**
 * JSON contract of the Python ENF engine CLI (packages/enf).
 *
 * Every command prints exactly one JSON document to stdout. Logs go to stderr.
 * Exit code 0 means stdout matches the command's result schema; exit code 2 means
 * bad input and exit code 1 an internal failure, and in both cases stdout is an EngineError.
 */
export const ENGINE_SCHEMA_VERSION = 1 as const;

const SchemaVersion = z.literal(ENGINE_SCHEMA_VERSION);

export const HarmonicScore = z.object({
  harmonic: z.int().min(1),
  freqHz: z.number().positive(),
  /** Peak power in a narrow band around the harmonic relative to the local noise floor. */
  snrDb: z.number(),
});
export type HarmonicScore = z.infer<typeof HarmonicScore>;

export const GridCandidateScore = z.object({
  nominalHz: GridHz,
  /** Harmonic-combined SNR used for the grid decision. */
  combinedSnrDb: z.number(),
  harmonics: z.array(HarmonicScore).min(1),
});
export type GridCandidateScore = z.infer<typeof GridCandidateScore>;

export const GridResult = z.object({
  /** null when neither grid shows a hum strong enough to decide. */
  nominalHz: GridHz.nullable(),
  requested: GridRequest,
  /** Confidence in nominalHz; 0 when nominalHz is null. Forced grids report evidence strength. */
  confidence: Probability,
  /** Always both candidates, 50 Hz first. */
  candidates: z.tuple([GridCandidateScore, GridCandidateScore]),
  /** Harmonic number (1 = fundamental) that carried the most hum energy for the chosen grid. */
  dominantHarmonic: z.int().min(1).nullable(),
});
export type GridResult = z.infer<typeof GridResult>;

export const NoEnfReason = z.enum([
  /** No energy above the noise floor at either grid's nominal frequency or harmonics. */
  'no_hum',
  /** Some hum, but per-frame SNR too low to track a frequency reliably. */
  'low_snr',
  /** Recording shorter than the minimum analysable duration. */
  'too_short',
  /** A tone is present but behaves unlike mains (e.g. constant synthetic tone, wild wander). */
  'not_mains_like',
  /** Audio is digital silence or heavily clipped. */
  'silent_or_clipped',
]);
export type NoEnfReason = z.infer<typeof NoEnfReason>;

export const EnfStats = z.object({
  meanHz: z.number(),
  stdHz: z.number().min(0),
  minHz: z.number(),
  maxHz: z.number(),
  medianSnrDb: z.number(),
  validFrameRatio: Probability,
});
export type EnfStats = z.infer<typeof EnfStats>;

/**
 * The extracted ENF trace, expressed at the fundamental (harmonic estimates are divided by
 * their harmonic number before combining). Arrays are parallel and share one length.
 */
export const EnfTrace = z.object({
  detected: z.boolean(),
  noEnfReason: NoEnfReason.nullable(),
  nominalHz: GridHz.nullable(),
  harmonicsUsed: z.array(z.int().min(1)),
  frameSec: z.number().positive(),
  hopSec: z.number().positive(),
  /** Frame centre times in seconds from the start of the recording. */
  timesSec: z.array(z.number().min(0)),
  /** Estimated fundamental frequency per frame; null where the frame is unreliable. */
  freqHz: z.array(z.number().nullable()),
  /** Per-frame SNR in dB of the combined estimate. */
  snrDb: z.array(z.number()),
  stats: EnfStats.nullable(),
});
export type EnfTrace = z.infer<typeof EnfTrace>;

export const QualityRating = z.enum(['good', 'fair', 'poor', 'none']);
export type QualityRating = z.infer<typeof QualityRating>;

export const EngineWarning = z.object({
  code: z.string().regex(/^[a-z][a-z0-9_]*$/),
  message: z.string(),
});
export type EngineWarning = z.infer<typeof EngineWarning>;

export const Quality = z.object({
  rating: QualityRating,
  score: Probability,
  medianSnrDb: z.number().nullable(),
  validFrameRatio: Probability,
  durationSec: z.number().min(0),
  /** Estimated 1-sigma error of a single frame's frequency estimate (error bar), in Hz. */
  frameErrorHz: z.number().min(0).nullable(),
  warnings: z.array(EngineWarning),
});
export type Quality = z.infer<typeof Quality>;

export const DiscontinuityKind = z.enum(['frequency_jump', 'phase_jump', 'gap']);
export type DiscontinuityKind = z.infer<typeof DiscontinuityKind>;

export const Discontinuity = z.object({
  /** Seconds from the start of the recording. */
  timeSec: z.number().min(0),
  kind: DiscontinuityKind,
  /** Size of the frequency step for frequency_jump. */
  magnitudeHz: z.number().nullable(),
  /** Size of the phase step for phase_jump, in radians (0..pi). */
  phaseJumpRad: z.number().min(0).nullable(),
  /** Length of the unreliable stretch for gap. */
  gapSec: z.number().min(0).nullable(),
  /** Robust z-score (median/MAD) of the event against the trace's own variability. */
  zScore: z.number().nullable(),
  confidence: Probability,
});
export type Discontinuity = z.infer<typeof Discontinuity>;

export const Segment = z.object({
  startSec: z.number().min(0),
  endSec: z.number().min(0),
  meanHz: z.number().nullable(),
});
export type Segment = z.infer<typeof Segment>;

/** The largest phase step anywhere in the trace, reported so a clean result shows its margin. */
export const LargestPhaseStep = z.object({
  timeSec: z.number().min(0),
  phaseJumpRad: z.number().min(0),
  zScore: z.number(),
});
export type LargestPhaseStep = z.infer<typeof LargestPhaseStep>;

export const EditsStatus = z.enum(['no_edits_found', 'suspected_edits', 'not_assessed']);
export type EditsStatus = z.infer<typeof EditsStatus>;

export const Edits = z.object({
  status: EditsStatus,
  discontinuities: z.array(Discontinuity),
  /** Continuous stretches between discontinuities. Empty when not assessed. */
  segments: z.array(Segment),
  /** null when not assessed; absent in analyses from engines before it was added. */
  largestPhaseStep: LargestPhaseStep.nullable().optional(),
});
export type Edits = z.infer<typeof Edits>;

export const MatchStatus = z.enum([
  /** At least one candidate window clears the significance threshold. */
  'matched',
  /** References were searched but no candidate is clearly better than chance. */
  'inconclusive',
  /** No reference data covers the detected grid / requested time range. */
  'no_reference',
  /** Matching was not attempted (not requested, no ENF, unknown grid, clip too short). */
  'not_applicable',
]);
export type MatchStatus = z.infer<typeof MatchStatus>;

export const MatchReason = z.enum([
  'not_requested',
  'no_enf',
  'grid_unknown',
  'clip_too_short',
  'no_reference_for_grid',
  'no_reference_in_range',
  'weak_peak',
]);
export type MatchReason = z.infer<typeof MatchReason>;

export const MatchCandidate = z.object({
  rank: z.int().min(1),
  /** UTC time aligned with the recording's first ENF frame centre. */
  startUtc: IsoDateTime,
  endUtc: IsoDateTime,
  source: z.string(),
  area: z.string(),
  /** Normalized cross-correlation of the mean-removed curves, -1..1. */
  correlation: z.number().min(-1).max(1),
  /** RMS difference of the absolute curves over overlapping valid samples. */
  rmseHz: z.number().min(0),
  /** Standard score of the correlation against all other searched offsets. */
  zScore: z.number(),
  confidence: Probability,
  /** Recording time (s) that startUtc describes: the first frame centre of the matched stretch. */
  alignSec: z.number().min(0).optional(),
});
export type MatchCandidate = z.infer<typeof MatchCandidate>;

export const SearchedReference = z.object({
  source: z.string(),
  area: z.string(),
  startUtc: IsoDateTime,
  endUtc: IsoDateTime,
  /** Number of offsets evaluated. */
  offsets: z.int().min(0),
  /** Reference sample period; the resolution of any time found in this source. */
  periodSec: z.number().positive().optional(),
});
export type SearchedReference = z.infer<typeof SearchedReference>;

export const MatchOverlay = z.object({
  candidateRank: z.int().min(1),
  /** Seconds from the start of the recording, at the reference sample period. */
  offsetsSec: z.array(z.number().min(0)),
  enfHz: z.array(z.number().nullable()),
  refHz: z.array(z.number().nullable()),
});
export type MatchOverlay = z.infer<typeof MatchOverlay>;

export const SegmentMatch = z.object({
  /** The stretch between suspected splices (from edits.segments), seconds from the start. */
  startSec: z.number().min(0),
  endSec: z.number().min(0),
  status: MatchStatus,
  reason: MatchReason.nullable(),
  /** Best window for this stretch alone; startUtc is aligned with its first usable frame centre. */
  candidate: MatchCandidate.nullable(),
  /**
   * Seconds between where this stretch matched and where continuous playback from the previous
   * matched stretch would put it: positive means material was removed, negative means repeated.
   * null for the first matched stretch or when either stretch is unmatched.
   */
  shiftSec: z.number().nullable(),
});
export type SegmentMatch = z.infer<typeof SegmentMatch>;

export const MatchResult = z.object({
  status: MatchStatus,
  reason: MatchReason.nullable(),
  nominalHz: GridHz.nullable(),
  searched: z.array(SearchedReference),
  /** Best first, at most 10; candidates are at least 5 minutes apart. */
  candidates: z.array(MatchCandidate).max(10),
  /** Curves for the best candidate, for charting. null when there is no candidate. */
  overlay: MatchOverlay.nullable(),
  /**
   * Each stretch of at least 2 minutes between suspected splices, matched on its own. Empty
   * unless edits were suspected and matching ran.
   */
  segments: z.array(SegmentMatch).max(8),
});
export type MatchResult = z.infer<typeof MatchResult>;

export const EngineArtifactKind = z.enum(['spectrogram', 'enf_curve', 'match_overlay']);
export type EngineArtifactKind = z.infer<typeof EngineArtifactKind>;

export const EngineArtifact = z.object({
  kind: EngineArtifactKind,
  /** File name relative to the --out directory. */
  file: z.string().regex(/^[A-Za-z0-9._-]+$/),
  mime: z.literal('image/png'),
  width: z.int().positive(),
  height: z.int().positive(),
});
export type EngineArtifact = z.infer<typeof EngineArtifact>;

export const AnalyzeParams = z.object({
  frameSec: z.number().positive(),
  hopSec: z.number().positive(),
  gridRequested: GridRequest,
  harmonics: z.array(z.int().min(1)).min(1),
});
export type AnalyzeParams = z.infer<typeof AnalyzeParams>;

export const AnalyzeInput = z.object({
  /** Base name of the analysed WAV file. */
  file: z.string(),
  sampleRate: z.int().positive(),
  durationSec: z.number().min(0),
  samples: z.int().min(0),
});
export type AnalyzeInput = z.infer<typeof AnalyzeInput>;

/**
 * The hum band around the dominant harmonic as an image: rows run from centreHz - halfWidthHz to
 * centreHz + halfWidthHz (at the fundamental), columns are frames from t0Sec every stepSec.
 * data is base64 of rows*cols uint8 values, row-major from the lowest row; each column is scaled
 * to its own peak and clipped rangeDb below it.
 */
export const HumBand = z.object({
  harmonic: z.int().min(1),
  centerHz: GridHz,
  halfWidthHz: z.number().positive(),
  rows: z.int().positive(),
  cols: z.int().positive(),
  t0Sec: z.number().min(0),
  stepSec: z.number().positive(),
  rangeDb: z.number().positive(),
  data: z.string(),
});
export type HumBand = z.infer<typeof HumBand>;

/** The decision constants the engine applied, published with each analysis. */
export const EngineThresholds = z.object({
  gridMinCombinedSnrDb: z.number(),
  gridMinMarginDb: z.number(),
  frameSnrDb: z.number(),
  phaseZ: z.number(),
  phaseMinRad: z.number(),
  freqZ: z.number(),
  freqMinStepHz: z.number(),
  editMinConfidence: z.number(),
  matchZ: z.number(),
  matchCorrelation: z.number(),
  matchMinOverlapSec: z.number(),
  segmentMinSec: z.number(),
});
export type EngineThresholds = z.infer<typeof EngineThresholds>;

/** stdout of `enf analyze`; also written to <out>/analysis.json. */
export const AnalyzeResult = z.object({
  schemaVersion: SchemaVersion,
  kind: z.literal('analyze'),
  engineVersion: z.string(),
  input: AnalyzeInput,
  params: AnalyzeParams,
  grid: GridResult,
  enf: EnfTrace,
  quality: Quality,
  edits: Edits,
  /** status not_applicable / reason not_requested when --refs was not given. */
  match: MatchResult,
  /** null when no hum was traced; absent in analyses from engines before it was added. */
  humBand: HumBand.nullable().optional(),
  thresholds: EngineThresholds.optional(),
  artifacts: z.array(EngineArtifact),
  timingMs: z.number().min(0),
});
export type AnalyzeResult = z.infer<typeof AnalyzeResult>;

/** stdout of `enf match`; also written to <out>/match.json. */
export const MatchCommandResult = z.object({
  schemaVersion: SchemaVersion,
  kind: z.literal('match'),
  engineVersion: z.string(),
  match: MatchResult,
  artifacts: z.array(EngineArtifact),
  timingMs: z.number().min(0),
});
export type MatchCommandResult = z.infer<typeof MatchCommandResult>;

export const SelftestCheck = z.object({
  name: z.string(),
  ok: z.boolean(),
  detail: z.string(),
});
export type SelftestCheck = z.infer<typeof SelftestCheck>;

/** stdout of `enf selftest`. */
export const SelftestResult = z.object({
  schemaVersion: SchemaVersion,
  kind: z.literal('selftest'),
  engineVersion: z.string(),
  ok: z.boolean(),
  checks: z.array(SelftestCheck).min(1),
  timingMs: z.number().min(0),
});
export type SelftestResult = z.infer<typeof SelftestResult>;

export const EngineErrorCode = z.enum([
  'bad_input',
  'unsupported_audio',
  'too_short',
  'refs_invalid',
  'internal',
]);
export type EngineErrorCode = z.infer<typeof EngineErrorCode>;

/** stdout of any engine or grid-refs command that exits non-zero. */
export const EngineError = z.object({
  schemaVersion: SchemaVersion,
  kind: z.literal('error'),
  error: z.object({
    code: EngineErrorCode,
    message: z.string(),
  }),
});
export type EngineError = z.infer<typeof EngineError>;
