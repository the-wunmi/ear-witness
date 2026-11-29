import { useEffect, useId, useRef } from 'react';
import { recorderSupported, useRecorder } from '../hooks/useRecorder';
import { fmtBytes, fmtClock } from '../lib/format';
import { GOOD_SEC, SHORT_SEC, type RecorderProblem } from '../lib/recorder';

const PROBLEM: Record<RecorderProblem, { lead: string; text: string }> = {
  unsupported: {
    lead: 'This browser cannot record here.',
    text: 'Use a current Chrome, Firefox or Safari, or record with another app and choose the file.',
  },
  denied: {
    lead: 'The microphone is blocked.',
    text: 'Allow microphone access for this site in the browser’s settings, then try again.',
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

/** What the length means for timing, said once, without urging. */
function lengthNote(sec: number): string | null {
  if (sec < SHORT_SEC)
    return 'Under 5 minutes, so timing it against grid records will probably be inconclusive. The grid and any cuts can still be checked.';
  if (sec < GOOD_SEC)
    return 'Long enough to try timing it. 10 minutes or more gives a better chance.';
  return null;
}

export function Recorder({
  maxSec,
  disabled,
  onFile,
}: {
  maxSec: number;
  disabled: boolean;
  onFile: (file: File | null) => void;
}) {
  const id = useId();
  const { state, hum, humSeen, analysing, start, stop, discard, meterRef } = useRecorder(maxSec);
  const stopRef = useRef<HTMLButtonElement>(null);
  const startRef = useRef<HTMLButtonElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const last = useRef(state.kind);

  const onFileRef = useRef(onFile);
  useEffect(() => {
    onFileRef.current = onFile;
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
  const capLabel = maxSec % 60 === 0 ? `${maxSec / 60} minutes` : fmtClock(maxSec);
  const fill = Math.min(1, elapsed / GOOD_SEC);

  const humText = (() => {
    if (!analysing) return null;
    if (hum) return `Hum near ${hum.hz} Hz is reaching the microphone.`;
    if (elapsed < 3) return 'Listening for hum near 50 or 60 Hz.';
    if (humSeen) return `Hum near ${humSeen} Hz showed earlier but has faded.`;
    return 'No hum near 50 or 60 Hz yet. Move closer to mains power, or plug the device in.';
  })();

  if (!supported || insecure) {
    const p = PROBLEM.unsupported;
    return (
      <div className="recorder">
        <p className="error recorder__problem" role="alert">
          <b>{p.lead}</b> {insecure ? 'Recording only works on a secure (https) page.' : p.text}
        </p>
      </div>
    );
  }

  if (state.kind === 'recorded') {
    const note = lengthNote(state.durationSec);
    return (
      <div className="recorder recorder--done">
        <audio
          ref={audioRef}
          className="recorder__audio"
          controls
          src={state.url}
          aria-label="Play back the recording"
        />
        <p className="recorder__file" aria-live="polite">
          <span className="num">{fmtClock(state.durationSec)}</span> recorded,{' '}
          {fmtBytes(state.file.size)}. Saved as {state.file.name}.
        </p>
        {note && <p className="hint">{note}</p>}
        {analysing && humSeen && (
          <p className="hint">Hum near {humSeen} Hz showed while recording.</p>
        )}
        {analysing && !humSeen && (
          <p className="hint">
            No hum showed while recording, so the report may find none. On its own, that says
            nothing about whether a recording is genuine.
          </p>
        )}
        <div className="recorder__actions">
          <button type="button" className="btn btn--quiet" onClick={discard} disabled={disabled}>
            Discard and record again
          </button>
        </div>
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
            className="btn recorder__stop"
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
            className="btn btn--quiet"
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
            {fmtClock(elapsed)}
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
          <p className="hint">
            For timing against grid records, under 5 minutes is usually inconclusive and 10 minutes
            or more is better. Recording stops by itself at {capLabel}.
          </p>
        </>
      ) : (
        <p className="hint" id={`${id}-advice`}>
          The hum only reaches the microphone near mains power. Record indoors with the device
          plugged in, near lights or appliances. A phone on battery, or anywhere outdoors, usually
          picks up none. Nothing is sent until you choose Check the recording.
        </p>
      )}
    </div>
  );
}
