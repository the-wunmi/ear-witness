import {
  CLAIM_PLACES,
  type CaseDetail,
  type GridRequest,
  type PublicConfig,
} from '@ear-witness/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState, type DragEvent, type FormEvent } from 'react';
import { useBlocker, useLocation, useNavigate } from 'react-router';
import { api, describeError, uploadCase } from '../api/client';
import { queryKeys, useReferences } from '../api/queries';
import {
  fmtBytes,
  fmtDate,
  fmtDuration,
  fmtSpan,
  tidyUtcInput,
  utcInputToIso,
} from '../lib/format';
import { GRID_PUBLISHERS, spanHeld } from '../lib/sources';
import { rememberCase } from '../lib/mine';
import { DEFAULT_MAX_SEC } from '../lib/recorder';
import {
  DiscardConfirm,
  Recorder,
  canRecordHere,
  type RecordTiming,
  type RecorderStatus,
} from './Recorder';
import type { RetryState } from './report/Outcomes';

const MEDIA_ACCEPT =
  'audio/*,video/*,.wav,.mp3,.m4a,.aac,.flac,.ogg,.opus,.mp4,.mov,.mkv,.webm,.avi';

export function isHttpUrl(value: string): boolean {
  try {
    const u = new URL(value.trim());
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

const PLACES = [...CLAIM_PLACES].sort((a, b) => a.name.localeCompare(b.name));

function windowPreview(from: string, to: string): string | null {
  const a = utcInputToIso(from);
  const b = utcInputToIso(to);
  if (!a || !b || Date.parse(a) >= Date.parse(b)) return null;
  return fmtSpan(a, b);
}

/** ISO to the typed form, "2026-10-15 12:00". */
function isoToInput(iso: string | undefined): string {
  return iso ? iso.slice(0, 16).replace('T', ' ') : '';
}

/** "hour", "2 hours", "90 minutes": the length after "the first". */
function spoken(sec: number): string {
  if (sec % 3600 === 0) return sec === 3600 ? 'hour' : `${sec / 3600} hours`;
  return sec % 60 === 0 ? `${sec / 60} minutes` : fmtDuration(sec);
}

const FIELD_NAME = { from: 'Recorded after', to: 'Recorded before' } as const;

type TimeError = { field: 'from' | 'to'; text: string } | null;

/** What is wrong with the claimed time, and which field to fix; null when it reads cleanly. */
function timeError(from: string, to: string): TimeError {
  const bad = (v: string) => v.trim() !== '' && !utcInputToIso(v);
  if (bad(from))
    return {
      field: 'from',
      text: 'Write it as year-month-day hour:minute, for example 2026-10-15 12:00.',
    };
  if (bad(to))
    return {
      field: 'to',
      text: 'Write it as year-month-day hour:minute, for example 2026-10-15 16:00.',
    };
  if (from.trim() && !to.trim()) return { field: 'to', text: 'Fill in both times, or neither.' };
  if (!from.trim() && to.trim()) return { field: 'from', text: 'Fill in both times, or neither.' };
  if (from.trim() && to.trim() && !windowPreview(from, to))
    return {
      field: 'to',
      text: `${FIELD_NAME.to} must be later than ${FIELD_NAME.from.toLowerCase()}.`,
    };
  return null;
}

/** The error for one time field, beside it, so it describes only the field it is about. */
function TimeFieldError({
  id,
  error,
  field,
}: {
  id: string;
  error: TimeError;
  field: 'from' | 'to';
}) {
  return (
    <span id={id} className="hint hint__error" aria-live="polite">
      {error?.field === field && (
        <>
          <b>Check the &lsquo;{FIELD_NAME[field]}&rsquo; time.</b> {error.text}
        </>
      )}
    </span>
  );
}

const coarse = () =>
  typeof window !== 'undefined' && !!window.matchMedia?.('(pointer: coarse)').matches;

export function IntakeForm({ config }: { config: PublicConfig | undefined }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const refs = useReferences();
  const retry = (useLocation().state ?? null) as RetryState | null;
  const id = useId();
  const ids = {
    link: `${id}-link`,
    file: `${id}-file`,
    hint: `${id}-hint`,
    title: `${id}-title`,
    titleNote: `${id}-title-note`,
    place: `${id}-place`,
    from: `${id}-from`,
    to: `${id}-to`,
    when: `${id}-when`,
    held: `${id}-held`,
    fromError: `${id}-from-error`,
    toError: `${id}-to-error`,
    grid: `${id}-grid`,
    gridNote: `${id}-grid-note`,
    error: `${id}-error`,
    source: `${id}-source`,
  };

  const [link, setLink] = useState(retry?.url ?? '');
  const [file, setFile] = useState<File | null>(null);
  const [recordMode, setRecordMode] = useState(false);
  const [recStatus, setRecStatus] = useState<RecorderStatus>({ live: false, sec: 0 });
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [openedAt] = useState(() => Date.now());
  const [dragging, setDragging] = useState(false);
  const [title, setTitle] = useState(retry?.title ?? '');
  const [place, setPlace] = useState(retry?.place ?? '');
  const [unedited, setUnedited] = useState(retry?.unedited ?? false);
  const [from, setFrom] = useState(isoToInput(retry?.from));
  const [to, setTo] = useState(isoToInput(retry?.to));
  const [grid, setGrid] = useState<GridRequest>('auto');
  const [notify, setNotify] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [formError, setFormError] = useState<{ lead: string; text: string } | null>(null);
  const [timeShown, setTimeShown] = useState<TimeError>(null);
  const abort = useRef<AbortController | null>(null);
  const errorRef = useRef<HTMLParagraphElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const chooseRef = useRef<HTMLButtonElement>(null);
  const recordRef = useRef<HTMLButtonElement>(null);
  const submitRef = useRef<HTMLButtonElement>(null);
  const claimRef = useRef<HTMLDetailsElement>(null);
  const touch = coarse();
  const canRecord = canRecordHere();

  useEffect(() => {
    if (retry?.upload) chooseRef.current?.focus();
  }, [retry?.upload]);

  const maxBytes = config?.limits.maxUploadBytes;

  const mutation = useMutation<CaseDetail, Error>({
    mutationFn: async () => {
      const fromIso = utcInputToIso(from) ?? undefined;
      const toIso = utcInputToIso(to) ?? undefined;
      const timeHint = fromIso && toIso ? { from: fromIso, to: toIso } : undefined;
      const claim = {
        title: title.trim() || undefined,
        claimPlace: place || undefined,
        claimUnedited: unedited,
      };
      if (!file) {
        return api.createFromUrl({ url: link.trim(), grid, timeHint, notify, ...claim });
      }
      abort.current = new AbortController();
      setProgress(0);
      return uploadCase(
        file,
        { grid, timeHintFrom: timeHint?.from, timeHintTo: timeHint?.to, notify, ...claim },
        setProgress,
        abort.current.signal,
      );
    },
    onSuccess: (created) => {
      rememberCase(created.slug);
      queryClient.setQueryData(queryKeys.case(created.slug), created);
      void queryClient.invalidateQueries({ queryKey: queryKeys.cases });
      void navigate(`/cases/${created.slug}`);
    },
    onError: () => requestAnimationFrame(() => errorRef.current?.focus()),
    onSettled: () => {
      setProgress(null);
      abort.current = null;
    },
  });

  const clearErrors = () => {
    setFormError(null);
    mutation.reset();
  };

  const validateSource = (): { lead: string; text: string } | null => {
    if (recordMode && recStatus.live)
      return { lead: 'Still recording.', text: 'Stop the recording, then check it.' };
    if (recordMode && !file)
      return {
        lead: 'Nothing recorded yet.',
        text: 'Press Start recording, then Stop recording when you are done.',
      };
    if (!file) {
      if (!link.trim())
        return {
          lead: 'Nothing to check.',
          text: 'Paste a link to a recording, or choose a file.',
        };
      if (!isHttpUrl(link))
        return { lead: 'Cannot use this link.', text: 'It must start with http:// or https://.' };
    } else if (file.size === 0) {
      return { lead: 'Cannot use this file.', text: 'It is empty. Choose the recording again.' };
    } else if (maxBytes && file.size > maxBytes) {
      return {
        lead: 'Cannot use this file.',
        text: `It is ${fmtBytes(file.size)}; Ear Witness accepts up to ${fmtBytes(maxBytes)}.`,
      };
    }
    return null;
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    mutation.reset();
    const err = validateSource();
    setFormError(err);
    if (err) {
      // While recording, leave focus on Stop: the alert is announced without moving it.
      if (!(recordMode && recStatus.live)) requestAnimationFrame(() => errorRef.current?.focus());
      return;
    }
    const te = timeError(from, to);
    setTimeShown(te);
    if (te) {
      if (claimRef.current) claimRef.current.open = true;
      requestAnimationFrame(() =>
        document.getElementById(te.field === 'from' ? ids.from : ids.to)?.focus(),
      );
      return;
    }
    mutation.mutate();
  };

  const choose = (f: File | null) => {
    setFile(f);
    setRecordMode(false);
    clearErrors();
  };

  const onRecorded = (f: File | null) => {
    setFile(f);
    clearErrors();
  };

  const switchRecorder = (on: boolean) => {
    setConfirmLeave(false);
    setFile(null);
    setRecordMode(on);
    setRecStatus({ live: false, sec: 0 });
    clearErrors();
    if (!on) requestAnimationFrame(() => recordRef.current?.focus());
  };

  // A recording lives only in this page, so leaving it or switching away asks first.
  const holdsRecording = recordMode && (recStatus.live || !!file);
  const guard = holdsRecording && !mutation.isPending && !mutation.isSuccess;
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      guard && currentLocation.pathname !== nextLocation.pathname,
  );
  useEffect(() => {
    if (!guard) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [guard]);

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    const dropped = e.dataTransfer.files[0];
    if (dropped) choose(dropped);
  };

  const busy = mutation.isPending;
  const uploading = busy && progress !== null;
  const shownError =
    formError ??
    (mutation.isError
      ? {
          lead: recordMode
            ? 'Cannot use this recording.'
            : file
              ? 'Cannot use this file.'
              : 'Cannot use this link.',
          text: describeError(mutation.error),
        }
      : null);
  const linkInvalid = !!shownError && !file && !recordMode;
  const preview = windowPreview(from, to);
  const pct = progress === null ? null : Math.round(progress * 100);
  const announced = pct === null ? null : Math.floor(pct / 10) * 10;
  const limit = config
    ? `Only the first ${spoken(config.limits.maxDurationSec)} of a longer recording is analysed.`
    : '';
  const claimOpen = !!(retry?.place || retry?.unedited || retry?.from);

  const held = (refs.data?.sources ?? []).filter(
    (x) => x.days > 0 && x.coverageStartUtc && x.coverageEndUtc,
  );
  const coverage = refs.data
    ? held.length
      ? `Ear Witness can time recordings from: ${held.map((x) => `${x.area} grid, ${spanHeld(x)}`).join('; ')}. With no window, every day held for the recording’s grid is searched. Recordings from other grids, such as mainland Europe, cannot be timed. Grid operators publish their records ${
          held.length === 1 && GRID_PUBLISHERS[held[0]!.source]
            ? GRID_PUBLISHERS[held[0]!.source]!.lag
            : 'weeks after each month ends'
        }, so recent recordings cannot be timed yet.`
      : 'Ear Witness holds no grid record yet, so no time can be checked.'
    : '';
  const outside = (() => {
    if (!preview || !refs.data) return false;
    const a = Date.parse(utcInputToIso(from)!);
    const b = Date.parse(utcInputToIso(to)!);
    return !held.some(
      (x) => a < Date.parse(x.coverageEndUtc!) && b > Date.parse(x.coverageStartUtc!),
    );
  })();
  const timing: RecordTiming = (() => {
    if (!refs.data) return null;
    if (!held.length)
      return {
        timeable: false,
        note: 'Ear Witness holds no grid records yet, so the report cannot date it.',
        short: 'Ear Witness holds no grid records yet, so it cannot be dated.',
      };
    const lastEnd = Math.max(...held.map((x) => Date.parse(x.coverageEndUtc!)));
    const endDay = fmtDate(new Date(lastEnd - 1000).toISOString());
    const lag =
      held.length === 1 && GRID_PUBLISHERS[held[0]!.source]
        ? GRID_PUBLISHERS[held[0]!.source]!.lag
        : 'weeks after each month ends';
    return {
      timeable: lastEnd > openedAt,
      note: `The report on a recording made now can tell 50 Hz power from 60 Hz power and look for jumps in the hum, which cuts leave. It cannot date it yet: the grid records held end on ${endDay}, and grid operators publish theirs ${lag}.`,
      short: `It cannot be dated yet, because the grid records held end on ${endDay}.`,
    };
  })();
  const fieldInvalid = (f: 'from' | 'to') => (timeShown?.field === f ? true : undefined);

  return (
    <form className="intake" onSubmit={onSubmit} noValidate>
      {recordMode ? (
        <div className="dropzone" role="group" aria-labelledby={ids.source}>
          <span id={ids.source} className="label">
            Record here
          </span>
          <Recorder
            maxSec={config?.limits.maxDurationSec ?? DEFAULT_MAX_SEC}
            disabled={busy}
            timing={timing}
            onFile={onRecorded}
            onStatus={setRecStatus}
          />
          {blocker.state === 'blocked' ? (
            <DiscardConfirm
              sec={recStatus.sec}
              live={recStatus.live}
              discardLabel="Discard and leave"
              onDiscard={() => blocker.proceed()}
              onKeep={() => blocker.reset()}
            />
          ) : confirmLeave ? (
            <DiscardConfirm
              sec={recStatus.sec}
              live={recStatus.live}
              onDiscard={() => switchRecorder(false)}
              onKeep={() => setConfirmLeave(false)}
            />
          ) : (
            <p className="source__hint">
              <button
                type="button"
                className="linkbtn"
                onClick={() => (holdsRecording ? setConfirmLeave(true) : switchRecorder(false))}
                disabled={busy}
              >
                Paste a link or choose a file instead
              </button>
            </p>
          )}
        </div>
      ) : (
        <div
          className={`dropzone${dragging ? ' dropzone--over' : ''}`}
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
        >
          <label htmlFor={file ? undefined : ids.link} className="label">
            Recording
          </label>
          <div className="source">
            {file ? (
              <div className="input input--file" aria-live="polite">
                {file.name}
              </div>
            ) : (
              <input
                id={ids.link}
                className="input"
                type="url"
                inputMode="url"
                autoComplete="off"
                spellCheck={false}
                placeholder="https://"
                value={link}
                aria-describedby={[ids.hint, shownError && ids.error].filter(Boolean).join(' ')}
                aria-invalid={linkInvalid ? true : undefined}
                onChange={(e) => {
                  setLink(e.target.value);
                  clearErrors();
                }}
                disabled={busy}
              />
            )}
            <div className="source__buttons">
              {file ? (
                <button
                  type="button"
                  className="btn btn--quiet"
                  onClick={() => choose(null)}
                  disabled={busy}
                >
                  Use a link instead
                </button>
              ) : (
                <button
                  type="button"
                  className="btn btn--quiet"
                  onClick={() => fileInput.current?.click()}
                  disabled={busy}
                  ref={chooseRef}
                >
                  Choose a file
                </button>
              )}
              {canRecord && (
                <button
                  type="button"
                  className="btn btn--quiet"
                  onClick={() => switchRecorder(true)}
                  disabled={busy}
                  ref={recordRef}
                  aria-label="Record with the microphone"
                >
                  <span className="recorder__dot recorder__dot--idle" aria-hidden="true" />
                  Record
                </button>
              )}
            </div>
            <input
              ref={fileInput}
              id={ids.file}
              type="file"
              accept={MEDIA_ACCEPT}
              className="sr-only"
              tabIndex={-1}
              aria-hidden="true"
              disabled={busy}
              onChange={(e) => {
                choose(e.target.files?.[0] ?? null);
                requestAnimationFrame(() => submitRef.current?.focus());
              }}
            />
          </div>
          <p className="source__hint" id={ids.hint}>
            {file
              ? `${fmtBytes(file.size)}. ${limit}`
              : `${
                  touch
                    ? canRecord
                      ? 'Paste a link, choose a file, or record here.'
                      : 'Paste a link or choose a file.'
                    : canRecord
                      ? 'Paste a link, choose or drop a file, or record here.'
                      : 'Paste a link, or choose or drop a file.'
                } ${limit} ${
                  config?.connectors.apify
                    ? 'Links to posts on social and video sites work too.'
                    : 'For a post on a social site, download the recording first.'
                }${
                  config?.connectors.boxIntake
                    ? ' You can also drop a recording into the Box folder; the report link comes back as a comment on the file.'
                    : ''
                }`}
          </p>
        </div>
      )}

      {shownError && (
        <p id={ids.error} className="error" role="alert" tabIndex={-1} ref={errorRef}>
          <b>{shownError.lead}</b> {shownError.text}
        </p>
      )}

      <div className="intake__title">
        <label htmlFor={ids.title} className="label">
          Title <span className="label__note">optional</span>
        </label>
        <input
          id={ids.title}
          className="input"
          maxLength={200}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          aria-describedby={ids.titleNote}
          disabled={busy}
        />
        <p className="hint" id={ids.titleNote}>
          Appears on the report exactly as you write it. Nothing checks it.
        </p>
      </div>

      <details className="claim" open={claimOpen || undefined} ref={claimRef}>
        <summary>Add a claim to check (place, time, one take)</summary>
        <fieldset disabled={busy}>
          <legend className="sr-only">What the recording is claimed to be</legend>
          <p className="hint">Ear Witness checks each part you fill in against the hum.</p>
          <div className="claim__grid">
            <div>
              <label htmlFor={ids.place} className="label">
                Claimed place
              </label>
              <select
                id={ids.place}
                className="input select"
                value={place ?? ''}
                onChange={(e) => setPlace(e.target.value)}
              >
                <option value="">No place claimed</option>
                {PLACES.map((p) => (
                  <option key={p.code} value={p.code}>
                    {p.name}, {p.hz} Hz
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor={ids.grid} className="label">
                Power grid frequency
              </label>
              <select
                id={ids.grid}
                className="input select"
                value={grid}
                aria-describedby={ids.gridNote}
                onChange={(e) => setGrid(e.target.value as GridRequest)}
              >
                <option value="auto">Detect from the hum</option>
                <option value="50">Set to 50 Hz</option>
                <option value="60">Set to 60 Hz</option>
              </select>
              <p className="hint" id={ids.gridNote}>
                Leave on detect unless you already know the grid. Setting it skips the 50 or 60 Hz
                test, so a claimed place cannot then be checked.
              </p>
            </div>
            <label className="check span">
              <input
                type="checkbox"
                checked={unedited}
                onChange={(e) => setUnedited(e.target.checked)}
              />
              Said to be one continuous, unedited recording
            </label>
            <div>
              <label htmlFor={ids.from} className="label">
                Recorded after (UTC)
              </label>
              <input
                id={ids.from}
                className="input num"
                inputMode="numeric"
                autoComplete="off"
                placeholder="YYYY-MM-DD HH:MM"
                aria-describedby={`${ids.when} ${ids.held} ${ids.fromError}`}
                aria-invalid={fieldInvalid('from')}
                value={from}
                onChange={(e) => {
                  setFrom(e.target.value);
                  if (timeShown) setTimeShown(timeError(e.target.value, to));
                }}
                onBlur={() => {
                  const v = tidyUtcInput(from);
                  setFrom(v);
                  if (to.trim()) setTimeShown(timeError(v, to));
                }}
              />
              <TimeFieldError id={ids.fromError} error={timeShown} field="from" />
            </div>
            <div>
              <label htmlFor={ids.to} className="label">
                Recorded before (UTC)
              </label>
              <input
                id={ids.to}
                className="input num"
                inputMode="numeric"
                autoComplete="off"
                placeholder="YYYY-MM-DD HH:MM"
                aria-describedby={`${ids.when} ${ids.held} ${ids.toError}`}
                aria-invalid={fieldInvalid('to')}
                value={to}
                onChange={(e) => {
                  setTo(e.target.value);
                  if (timeShown) setTimeShown(timeError(from, e.target.value));
                }}
                onBlur={() => {
                  const v = tidyUtcInput(to);
                  setTo(v);
                  setTimeShown(timeError(from, v));
                }}
              />
              <TimeFieldError id={ids.toError} error={timeShown} field="to" />
            </div>
            <p className="hint span" id={ids.when}>
              {preview ? (
                outside ? (
                  <>
                    Read as {preview}. <b>Ear Witness has no grid record for that window</b>, so it
                    cannot time the recording.
                  </>
                ) : (
                  `Read as ${preview}. Only this window is searched, so the whole recording must fall inside it.`
                )
              ) : (
                'Use UTC, not local time, for example 2026-10-15 13:20. UTC is the same as GMT, London winter time. Only this window is searched, so the whole recording must fall inside it.'
              )}
            </p>
            {coverage && (
              <p className="hint span" id={ids.held}>
                {coverage}
              </p>
            )}
            {config?.connectors.pushover && (
              <label className="check span">
                <input
                  type="checkbox"
                  checked={notify}
                  onChange={(e) => setNotify(e.target.checked)}
                />
                Tell the site&rsquo;s operator when the report is ready
              </label>
            )}
          </div>
        </fieldset>
      </details>

      <div className="intake__go">
        <button type="submit" className="btn" disabled={busy} ref={submitRef}>
          {uploading ? 'Uploading…' : busy ? 'Opening…' : 'Check the recording'}
        </button>
        {uploading ? (
          <div className="progress">
            <div className="progress__bar" aria-hidden="true">
              <span style={{ width: `${pct}%` }} />
            </div>
            <span aria-hidden="true" className="num">
              {pct}%
            </span>
            <span className="sr-only" aria-live="polite">
              {announced !== null ? `Uploaded ${announced}%` : ''}
            </span>
            <button type="button" className="linkbtn" onClick={() => abort.current?.abort()}>
              Cancel
            </button>
          </div>
        ) : (
          <p className="small">
            Anyone with a report&rsquo;s link can open it; reports are not listed publicly.
          </p>
        )}
      </div>
    </form>
  );
}
