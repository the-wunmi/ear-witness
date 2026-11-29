import type {
  ClaimPart,
  ClaimVerdict,
  MatchReason,
  NoEnfReason,
  StepName,
} from '@ear-witness/contracts';

/**
 * The one set of words for checking a claim, used on the report, its findings and the case list.
 * A part that was not entered is "not claimed"; one still being measured is "not yet assessed";
 * one a stopped case never reached is "not assessed".
 */
export const VERDICT_WORD: Record<ClaimVerdict, string> = {
  consistent: 'fits',
  contradicts: 'does not fit',
  cant_tell: 'cannot tell',
};

export const PART_LABEL: Record<ClaimPart['part'], string> = {
  place: 'Place',
  unedited: 'One take',
  time: 'Time',
};

export const NOT_CLAIMED = 'not claimed';
export const NOT_YET = 'not yet assessed';
export const NOT_ASSESSED = 'not assessed';

/** "One take: does not fit". */
export function verdictPhrase(part: ClaimPart['part'], word: string): string {
  return `${PART_LABEL[part]}: ${word}`;
}

/** Steps a reader sees while a case runs. Archive and notify are housekeeping, not evidence. */
export const VISIBLE_STEPS: ReadonlyArray<{ step: StepName; doing: string; done: string }> = [
  { step: 'fetch', doing: 'Receiving', done: 'Received' },
  { step: 'extract', doing: 'Decoding', done: 'Decoded' },
  { step: 'analyze', doing: 'Tracing the hum', done: 'Hum traced' },
  { step: 'match', doing: 'Timing against grid records', done: 'Time search done' },
  { step: 'verdict', doing: 'Writing the report', done: 'Report written' },
];

export const NO_ENF: Record<NoEnfReason, { h1: string; body: string }> = {
  no_hum: {
    h1: 'No measurable power-line hum',
    body: 'Recordings made outdoors, on battery power, or saved with heavy compression often have no hum. Ear Witness cannot tell whether hum was filtered out on purpose. Missing hum on its own is not a sign that anything was altered.',
  },
  low_snr: {
    h1: 'The power-line hum is too faint to follow',
    body: 'There is some hum at mains frequency, but too few seconds are clear enough to follow it. Faint hum is common, and on its own it is not a sign that the recording was altered.',
  },
  too_short: {
    h1: 'Too short to trace the power-line hum',
    body: 'Mains frequency drifts slowly, so following it needs more audio than this recording holds. A useful trace needs at least a minute, and timing needs at least two minutes of clear hum.',
  },
  not_mains_like: {
    h1: 'Hum found, but not one Ear Witness can follow',
    body: 'There is a tone near mains frequency, but it does not move the way grid frequency does: it is too steady, too unsteady, or too far from 50 or 60 Hz. It may come from an appliance, a test tone or processing. On its own, this is not a sign that the recording was altered.',
  },
  silent_or_clipped: {
    h1: 'Silent or clipped audio',
    body: 'The audio is digital silence, or so heavily clipped that faint hum cannot be told apart from distortion.',
  },
};

/** not_mains_like when both frequencies carry hum and neither is clearly stronger. */
export const NO_ENF_BOTH =
  'There is hum near both 50 and 60 Hz, and neither is clearly stronger, so the grid cannot be named. Hum at both frequencies can come from playback, re-recording or equipment built for the other grid.';

export const MATCH_REASON: Record<MatchReason, string> = {
  not_requested: 'Timing was not run for this case.',
  no_enf: 'There is no hum trace to compare with a grid record.',
  grid_unknown: 'The grid frequency could not be named, so there is no record to compare with.',
  clip_too_short:
    'Less than a minute of clear hum could be read. Timing needs at least two minutes.',
  no_reference_for_grid:
    'Ear Witness has no public second-by-second record for this grid frequency.',
  no_reference_in_range:
    'No time could be searched. Either Ear Witness holds no grid record for that time, or the window given is shorter than the recording.',
  weak_peak:
    'No start time in the record searched matched well enough to count. That does not mean the hum is false: the recording may come from another grid or another day, and faint, short or processed hum often fails to match.',
};

/** Why a case failed, keyed by the pipeline's error code; never shows the raw code. */
export const FAILURE: Record<string, { what: string; next: string }> = {
  unsupported_url: {
    what: 'The link does not point to an audio or video file.',
    next: 'Download the recording and upload the file instead.',
  },
  no_audio: {
    what: 'The file has no audio track.',
    next: 'Check it is the recording itself, not a still image or a silent video.',
  },
  too_short: {
    what: 'The recording is under 2 seconds long.',
    next: 'A useful trace of the hum needs at least a minute of audio.',
  },
  url_blocked: {
    what: 'That address points to a private network, which Ear Witness never connects to.',
    next: 'Use a public link, or upload the file.',
  },
  unsupported_media: {
    what: 'The file is not a recording Ear Witness can read.',
    next: 'Upload a common audio or video format such as WAV, MP3, M4A, FLAC or MP4.',
  },
  payload_too_large: {
    what: 'The recording is larger than Ear Witness accepts.',
    next: 'Trim it to the part in question and upload that.',
  },
  apify_no_media: {
    what: 'No audio or video was found at that page.',
    next: 'Download the recording and upload the file.',
  },
  fetch_failed: {
    what: 'The recording could not be downloaded from that address.',
    next: 'Check the link opens the file itself, or download it and upload it.',
  },
  fetch_timeout: {
    what: 'The download took longer than Ear Witness allows.',
    next: 'Download the recording and upload the file.',
  },
  extract_timeout: {
    what: 'Decoding the audio took longer than Ear Witness allows.',
    next: 'Trim the recording to the part in question and upload that.',
  },
  unsupported_audio: {
    what: 'The decoded audio could not be analysed.',
    next: 'Try another copy of the recording, ideally the original file.',
  },
};

/** Hosts whose links are posts around a recording, not the recording itself. */
const POST_HOSTS =
  /(^|\.)(x\.com|twitter\.com|tiktok\.com|instagram\.com|facebook\.com|fb\.watch|youtube\.com|youtu\.be|t\.me|threads\.net|reddit\.com|vimeo\.com)$/;

/** The remedy for a failure, worded for the kind of link that failed. */
export function failureNext(code: string, url: string | null): string {
  let host = '';
  try {
    host = new URL(url ?? '').hostname;
  } catch {
    host = '';
  }
  if (POST_HOSTS.test(host) && (code === 'unsupported_url' || code === 'apify_no_media'))
    return 'Open the post, download the recording from it, and upload the file instead.';
  return (FAILURE[code] ?? FAILURE_FALLBACK).next;
}

export const FAILURE_FALLBACK = {
  what: 'Ear Witness could not finish this case.',
  next: 'Start a new case with the same recording. If it fails again, try another copy of the file.',
};

/** What a plate shows, from its kind and how far the analysis got. */
export function plateCaption(kind: string, tracked: boolean, detected: boolean): string {
  if (kind === 'spectrogram') {
    if (!tracked)
      return 'Spectrogram of 40 to 260 Hz with the 50 Hz and 60 Hz harmonics marked; no hum line was found.';
    return detected
      ? 'Spectrogram of the hum band around the strongest harmonic, with the traced frequency drawn over it.'
      : 'Spectrogram of the hum band around the strongest harmonic; the hum was too weak to trace, so no line is drawn.';
  }
  if (kind === 'enf_curve') {
    if (!tracked)
      return 'Spectrum of the whole recording from 40 to 260 Hz with the 50 Hz and 60 Hz harmonics marked.';
    return detected
      ? 'Traced frequency with its estimated error band and break markers, above how far the hum stands over the noise in each reading.'
      : 'How far the hum stands over the noise in each reading, against the level a reading needs; no frequency was traced.';
  }
  return 'The whole recording against its best single match in the grid record, on a UTC axis.';
}
