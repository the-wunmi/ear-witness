import { useEffect, useId, useRef, useState } from 'react';
import { recorderSupported, useRecorder } from '../hooks/useRecorder';
import { fmtBytes, fmtClock } from '../lib/format';
import { GOOD_SEC, SHORT_SEC, type RecorderProblem, type StopReason } from '../lib/recorder';

/** Whether this browser and page can record at all, so the Record button is only offered where it works. */
export function canRecordHere(): boolean {
  return recorderSupported() && typeof window !== 'undefined' && window.isSecureContext !== false;
}

/**
 * What the report can do with a recording made now. Grid records arrive weeks after each month
 * ends, so `timeable` is false whenever no record held reaches today.
 */
export type RecordTiming = { timeable: boolean; note: string; short: string } | null;

/** Whole seconds, rounded down, so the clock, the notes and the browser's player agree. */
const clock = (sec: number) => fmtClock(Math.floor(sec));

const PROBLEM: Record<RecorderProblem, { lead: string; text: string }> = {
  unsupported: {
    lead: 'This browser cannot record here.',
    text: 'Use a current Chrome, Firefox or Safari, or record with another app and choose the file.',
  },
  denied: {
    lead: 'Microphone access was not allowed.',
    text: 'Allow the microphone for this site in the browser settings, then try again.',
  },
  no_microphone: {
    lead: 'No microphone found.',
    text: 'Connect one, then try again.',
  },
  failed: {
    lead: 'The recording failed.',
    text: 'Try again, or record with another app and choose the file.',
  },
};

/** What the length means for dating, said once, only when dating is possible and hum was seen. */
function lengthNote(sec: number): string | null {
  if (sec < SHORT_SEC)
    return 'Probably too short to tell when it was recorded. The report can still tell 50 Hz power from 60 Hz power and look for cuts.';
  if (sec < GOOD_SEC)
    return 'Long enough to try dating it against the grid records held. 10 minutes or more gives a better chance.';
  return null;
}

function stoppedNote(reason: StopReason, sec: number, maxSec: number): string | null {
  const at = clock(sec);
  if (reason === 'cap')
    return `Stopped at ${fmtClock(maxSec)}, the longest recording Ear Witness takes.`;
  if (reason === 'hidden')
    return `Recording stopped at ${at} because the screen locked or you left the page. Keep the screen on while recording.`;
  if (reason === 'ended')
    return `Recording stopped at ${at} because the microphone was disconnected or access to it was turned off.`;
  return null;
}

/** An inline "are you sure" for throwing away a recording that exists only in this page. */
export function DiscardConfirm({
  sec,
  live,
  onDiscard,
  onKeep,
  discardLabel = 'Discard',
}: {
  sec: number;
  live: boolean;
  onDiscard: () => void;
  onKeep: () => void;
  discardLabel?: string;
}) {
  const id = useId();
  const keepRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    keepRef.current?.focus();
  }, []);
  return (
    <div className="recorder__confirm" role="alertdialog" aria-labelledby={`${id}-q`}>
      <p id={`${id}-q`}>
        <b>{live ? 'Stop and discard this recording?' : `Discard this ${clock(sec)} recording?`}</b>{' '}
        It is not saved anywhere.
      </p>
      <div className="recorder__actions">
        <button type="button" className="btn" onClick={onDiscard}>
          {discardLabel}
        </button>
        <button ref={keepRef} type="button" className="btn btn--quiet" onClick={onKeep}>
          Keep it
        </button>
      </div>
    </div>
  );
}

export type RecorderStatus = { live: boolean; sec: number };

export function Recorder({
  maxSec,
  disabled,
  timing,
  onFile,
  onStatus,
}: {
  maxSec: number;
  disabled: boolean;
  timing: RecordTiming;
  onFile: (file: File | null) => void;
  onStatus: (status: RecorderStatus) => void;
}) {
  const id = useId();
  const { state, hum, humSeen, analysing, start, stop, discard, meterRef } = useRecorder(maxSec);
  const [confirming, setConfirming] = useState(false);
  const stopRef = useRef<HTMLButtonElement>(null);
  const startRef = useRef<HTMLButtonElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const last = useRef(state.kind);

  const onFileRef = useRef(onFile);
  const onStatusRef = useRef(onStatus);
  useEffect(() => {
    onFileRef.current = onFile;
    onStatusRef.current = onStatus;
  });
  const recordedFile = state.kind === 'recorded' ? state.file : null;
  useEffect(() => {
    onFileRef.current(recordedFile);
  }, [recordedFile]);

  useEffect(() => {
    startRef.current?.focus();
  }, []);

  // Keep focus on the control that replaced the one just pressed.
  useEffect(() => {
    const prev = last.current;
    last.current = state.kind;
    if (prev === state.kind) return;
    if (state.kind === 'recording') stopRef.current?.focus();
    else if (state.kind === 'recorded') audioRef.current?.focus();
    else if (state.kind === 'idle' && prev === 'recorded') startRef.current?.focus();
  }, [state.kind]);

  const insecure = typeof window !== 'undefined' && window.isSecureContext === false;
  const supported = recorderSupported();
  const elapsed =
    state.kind === 'recording' || state.kind === 'stopping'
      ? state.elapsedSec
      : state.kind === 'recorded'
        ? state.durationSec
        : 0;
  const live = state.kind === 'recording' || state.kind === 'stopping';
  const liveSec = live ? Math.floor(elapsed) : state.kind === 'recorded' ? state.durationSec : 0;
  useEffect(() => {
    onStatusRef.current({ live, sec: liveSec });
  }, [live, liveSec]);

  const capLabel = maxSec % 60 === 0 ? `${maxSec / 60} minutes` : fmtClock(maxSec);
  const fill = Math.min(1, elapsed / GOOD_SEC);
  const timeable = !!timing?.timeable;
  const touch = typeof window !== 'undefined' && !!window.matchMedia?.('(pointer: coarse)').matches;

  const humText = (() => {
    if (!analysing) return null;
    if (hum) return `Hum near ${hum.hz} Hz is reaching the microphone.`;
    if (elapsed < 3) return 'Listening for hum near 50 or 60 Hz.';
    if (humSeen) return `Hum near ${humSeen} Hz showed earlier but has faded.`;
    return 'No hum near 50 or 60 Hz yet. Try moving near a plugged-in lamp or appliance.';
  })();

  if (!supported || insecure) {
    return (
      <div className="recorder">
        <p className="error recorder__problem" role="alert">
          {insecure ? (
            <>
              <b>Recording needs a secure page.</b> Open this site at an https:// address, or record
              with another app and choose the file.
            </>
          ) : (
            <>
              <b>{PROBLEM.unsupported.lead}</b> {PROBLEM.unsupported.text}
            </>
          )}
        </p>
      </div>
    );
  }

  if (state.kind === 'recorded') {
    const stopped = stoppedNote(state.stoppedBy, state.durationSec, maxSec);
    const note = timeable && humSeen ? lengthNote(state.durationSec) : null;
    return (
      <div className="recorder recorder--done">
        <audio
          ref={audioRef}
          className="recorder__audio"
          controls
          preload="metadata"
          src={state.url}
          aria-label="Play back the recording"
          onLoadedMetadata={(e) => {
            // Chrome's recorded WebM carries no duration; seeking far ahead makes it work one out.
            const a = e.currentTarget;
            if (a.duration === Infinity) a.currentTime = 1e101;
          }}
          onDurationChange={(e) => {
            const a = e.currentTarget;
            if (Number.isFinite(a.duration) && a.currentTime > 0 && a.paused) a.currentTime = 0;
          }}
        />
        <p className="recorder__file" aria-live="polite">
          <span className="num">{clock(state.durationSec)}</span> recorded (
          {fmtBytes(state.file.size)}). Not sent yet.
        </p>
        {stopped && <p className="hint">{stopped}</p>}
        {analysing && humSeen && (
          <p className="hint">
            Hum near {humSeen} Hz showed while recording.
            {note ? ` ${note}` : timing && !timeable ? ` ${timing.short}` : ''}
          </p>
        )}
        {analysing && !humSeen && (
          <p className="hint">
            No hum showed while recording, so the report may not be able to tell which grid it came
            from{timeable ? ', date it' : ''} or look for cuts. Missing hum is not a sign of
            editing. To try again, move closer to plugged-in lights or appliances.
          </p>
        )}
        <p className="hint">
          Add a title or a claim below if you like, then choose Check the recording.
        </p>
        {confirming ? (
          <DiscardConfirm
            sec={state.durationSec}
            live={false}
            onDiscard={() => {
              setConfirming(false);
              discard();
            }}
            onKeep={() => setConfirming(false)}
          />
        ) : (
          <div className="recorder__actions">
            <button
              type="button"
              className="btn btn--quiet"
              onClick={() => setConfirming(true)}
              disabled={disabled}
            >
              Discard and record again
            </button>
          </div>
        )}
      </div>
    );
  }

  const recording = state.kind === 'recording' || state.kind === 'stopping';
  const problem = state.kind === 'problem' ? PROBLEM[state.problem] : null;

  return (
    <div className={`recorder${recording ? ' recorder--live' : ''}`}>
      <div className="recorder__bar">
        {recording ? (
          <button
            ref={stopRef}
            type="button"
            className="btn recorder__toggle recorder__stop"
            onClick={stop}
            disabled={state.kind === 'stopping'}
          >
            <span className="recorder__dot" aria-hidden="true" />
            {state.kind === 'stopping' ? 'Stopping…' : 'Stop recording'}
          </button>
        ) : (
          <button
            ref={startRef}
            type="button"
            className="btn btn--quiet recorder__toggle"
            onClick={() => void start()}
            disabled={disabled || state.kind === 'requesting'}
            aria-describedby={`${id}-advice`}
          >
            <span className="recorder__dot recorder__dot--idle" aria-hidden="true" />
            {state.kind === 'requesting'
              ? 'Waiting for the microphone…'
              : problem
                ? 'Try again'
                : 'Start recording'}
          </button>
        )}
        {!problem && (
          <span className="recorder__clock num" aria-hidden={!recording}>
            {clock(elapsed)}
          </span>
        )}
        {recording && analysing && (
          <span className="recorder__level" aria-hidden="true">
            <span className="recorder__level-label">Level</span>
            <span className="recorder__meter">
              <span ref={meterRef} />
            </span>
          </span>
        )}
      </div>

      {problem && (
        <p className="error recorder__problem" role="alert">
          <b>{problem.lead}</b> {problem.text}
        </p>
      )}

      {recording ? (
        <>
          {humText && (
            <p className={`recorder__hum${hum ? ' recorder__hum--on' : ''}`} aria-live="polite">
              {humText}
            </p>
          )}
          {timeable && (
            <div className="recorder__ruler" aria-hidden="true">
              <span className="recorder__fill" style={{ transform: `scaleX(${fill})` }} />
              <span className="recorder__tick" style={{ left: '50%' }}>
                <span>5 min</span>
              </span>
              <span
                className="recorder__tick recorder__tick--end"
                style={{ left: 'calc(100% - 1px)' }}
              >
                <span>10 min</span>
              </span>
            </div>
          )}
          <p className="hint">
            {timeable
              ? 'To work out when it was recorded, the report needs about 10 minutes. Under 5 is usually too short. '
              : ''}
            Recording stops by itself at {capLabel}.
            {touch ? ' Keep this page open and the screen on.' : ''}
          </p>
        </>
      ) : (
        <div className="hint" id={`${id}-advice`}>
          <p>
            Mains electricity gives off a faint hum that microphones can pick up. Record indoors
            near plugged-in lights or appliances, with the device plugged in if you can. Outdoors,
            or on battery away from power, there is often none.
          </p>
          {timing && !timeable && <p>{timing.note}</p>}
        </div>
      )}
    </div>
  );
}
