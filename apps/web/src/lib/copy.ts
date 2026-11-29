import type {
  ConfidenceLevel,
  DiscontinuityKind,
  EditsStatus,
  GridHz,
  MatchReason,
  MatchStatus,
  NoEnfReason,
  QualityRating,
  StepName,
} from '@ear-witness/contracts';

export const STEP_LABELS: Record<StepName, { title: string; blurb: string }> = {
  fetch: { title: 'Fetch', blurb: 'Obtain the recording' },
  extract: { title: 'Extract', blurb: 'Decode to mono audio at 1 kHz' },
  analyze: { title: 'Analyse', blurb: 'Find the hum and trace its frequency' },
  match: { title: 'Match', blurb: 'Compare against grid reference archives' },
  verdict: { title: 'Verdict', blurb: 'Put the numbers into words' },
  render: { title: 'Render', blurb: 'Write the evidence card' },
  archive: { title: 'Archive', blurb: 'Copy evidence to Box' },
  notify: { title: 'Notify', blurb: 'Send a Pushover alert' },
};

export const GRID_REGIONS: Record<GridHz, string> = {
  50: 'Europe, Africa, most of Asia, Australia, most of South America',
  60: 'North and Central America, parts of South America, western Japan, Korea, Taiwan, the Philippines, Saudi Arabia',
};

export const NO_ENF_REASONS: Record<NoEnfReason, { title: string; body: string }> = {
  no_hum: {
    title: 'No mains hum in this recording',
    body: 'Neither 50 Hz nor 60 Hz, nor their harmonics, rise above the background noise. This is common and expected for recordings made outdoors, on battery power away from wiring, or through codecs and noise suppression that strip low frequencies. It says nothing about whether the recording is authentic.',
  },
  low_snr: {
    title: 'Hum is present but too faint to trace',
    body: 'There is some energy at mains frequency, but in too few moments to follow its frequency reliably. Grid identification may still be possible; timing and edit detection are not.',
  },
  too_short: {
    title: 'Too short to analyse',
    body: 'The mains frequency drifts slowly, so a meaningful trace needs more audio than this recording contains.',
  },
  not_mains_like: {
    title: 'A tone, but not mains hum',
    body: 'There is a steady tone near mains frequency, but it does not wander the way a real power grid does. It may be a synthetic tone, an appliance, or an artefact of processing.',
  },
  silent_or_clipped: {
    title: 'Silent or clipped audio',
    body: 'The audio is digital silence or so heavily clipped that the faint hum cannot be separated from distortion.',
  },
};

export const EDITS_STATUS: Record<EditsStatus, string> = {
  suspected_edits: 'Probable edits found',
  no_edits_found: 'No edits found in the hum trace',
  not_assessed: 'Edits not assessed',
};

export const DISCONTINUITY_LABELS: Record<DiscontinuityKind, string> = {
  frequency_jump: 'Frequency jump',
  phase_jump: 'Phase jump',
  gap: 'Gap in hum',
};

export const MATCH_STATUS: Record<MatchStatus, string> = {
  matched: 'Candidate time found',
  inconclusive: 'No clear time match',
  no_reference: 'No reference data to compare',
  not_applicable: 'Time matching not attempted',
};

export const MATCH_REASONS: Record<MatchReason, string> = {
  not_requested: 'Matching was not requested for this case.',
  no_enf: 'There is no hum trace to compare against the grid.',
  grid_unknown: 'The grid could not be determined, so there is no reference to compare with.',
  clip_too_short:
    'The usable hum trace is too short to place in time; at least a minute of clean hum is needed.',
  no_reference_for_grid:
    'This station holds no public frequency archive for this grid yet. Open per-second archives exist mainly for 50 Hz grids (Great Britain, the Nordics).',
  no_reference_in_range:
    'The archives on this station do not cover the time window searched, or the window is shorter than the recording. Grid operators publish with a lag of days to weeks.',
  weak_peak:
    'The references were searched, but no window stands out clearly from chance. The recording may predate or postdate the archive, come from another synchronous area, or have too little clean hum.',
};

export const QUALITY_LABELS: Record<QualityRating, string> = {
  good: 'Good',
  fair: 'Fair',
  poor: 'Poor',
  none: 'None',
};

export const CONFIDENCE_LABELS: Record<ConfidenceLevel, string> = {
  high: 'High confidence',
  medium: 'Medium confidence',
  low: 'Low confidence',
  none: 'Not established',
};

/** Friendly framing for case failure codes produced by the pipeline. */
export const FAILURE_CODES: Record<string, { title: string; body: string }> = {
  unsupported_url: {
    title: 'Not a direct media link',
    body: 'This link is not an audio or video file, and no media-fetching connector is enabled on this station. Download the recording and upload it instead.',
  },
  no_audio: {
    title: 'No audio track',
    body: 'The file has no audio track, so there is nothing to listen to.',
  },
  too_short: {
    title: 'Too short to analyse',
    body: 'The recording is too short for the hum to be traced.',
  },
  url_blocked: {
    title: 'Address refused',
    body: 'That address points to a private or reserved network, which this station never connects to.',
  },
  unsupported_media: {
    title: 'Not a recording',
    body: 'The file is not an audio or video format this station can read.',
  },
  payload_too_large: {
    title: 'Recording too large',
    body: 'The recording is larger than this station accepts.',
  },
  apify_no_media: {
    title: 'No media found at that page',
    body: 'The media-fetching connector visited the page but found no downloadable audio or video.',
  },
  fetch_failed: {
    title: 'Download failed',
    body: 'The recording could not be downloaded from that address.',
  },
  fetch_timeout: {
    title: 'Download timed out',
    body: 'The recording took longer to download than this station allows.',
  },
  extract_timeout: {
    title: 'Decoding timed out',
    body: 'Decoding the audio took longer than this station allows.',
  },
  unsupported_audio: {
    title: 'Audio could not be analysed',
    body: 'The decoded audio is not in a form the analysis engine can read.',
  },
};
