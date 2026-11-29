import {
  CLAIM_PLACES,
  type CaseDetail,
  type GridRequest,
  type PublicConfig,
} from '@ear-witness/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useId, useRef, useState, type DragEvent, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { api, describeError, uploadCase } from '../api/client';
import { queryKeys } from '../api/queries';
import {
  fmtBytes,
  fmtDateTime,
  fmtDuration,
  fmtTime,
  sameUtcDay,
  utcInputToIso,
} from '../lib/format';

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
  return sameUtcDay(a, b)
    ? `${fmtDateTime(a)} to ${fmtTime(b, false)}`
    : `${fmtDateTime(a)} to ${fmtDateTime(b)}`;
}

export function IntakeForm({ config }: { config: PublicConfig | undefined }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const id = useId();
  const ids = {
    link: `${id}-link`,
    file: `${id}-file`,
    hint: `${id}-hint`,
    title: `${id}-title`,
    place: `${id}-place`,
    from: `${id}-from`,
    to: `${id}-to`,
    grid: `${id}-grid`,
    error: `${id}-error`,
  };

  const [link, setLink] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [dragging, setDragging] = useState(false);
  const [title, setTitle] = useState('');
  const [place, setPlace] = useState('');
  const [unedited, setUnedited] = useState(false);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [grid, setGrid] = useState<GridRequest>('auto');
  const [notify, setNotify] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  const errorRef = useRef<HTMLParagraphElement>(null);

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

  const validate = (): string | null => {
    if (!file) {
      if (!link.trim()) return 'Paste a link to a recording, or choose a file.';
      if (!isHttpUrl(link)) return 'The link must start with http:// or https://.';
    } else if (maxBytes && file.size > maxBytes) {
      return `That file is ${fmtBytes(file.size)}; this station accepts up to ${fmtBytes(maxBytes)}.`;
    }
    if ((from && !to) || (!from && to)) return 'Give both ends of the claimed time, or neither.';
    if (from && to && !windowPreview(from, to))
      return 'The claimed time must start before it ends.';
    return null;
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    mutation.reset();
    const err = validate();
    setFormError(err);
    if (err) requestAnimationFrame(() => errorRef.current?.focus());
    else mutation.mutate();
  };

  const choose = (f: File | null) => {
    setFile(f);
    clearErrors();
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    const dropped = e.dataTransfer.files[0];
    if (dropped) choose(dropped);
  };

  const busy = mutation.isPending;
  const uploading = busy && progress !== null;
  const shownError = formError ?? (mutation.isError ? describeError(mutation.error) : null);
  const preview = windowPreview(from, to);
  const pct = progress === null ? null : Math.round(progress * 100);
  const announced = pct === null ? null : Math.floor(pct / 10) * 10;

  return (
    <form className="intake" onSubmit={onSubmit} noValidate>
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
            <div
              className="input"
              aria-live="polite"
              style={{ display: 'flex', alignItems: 'center' }}
            >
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
              placeholder="Link to an audio or video file, or drop a file here"
              value={link}
              aria-describedby={ids.hint}
              aria-invalid={formError !== null && !file ? true : undefined}
              onChange={(e) => {
                setLink(e.target.value);
                clearErrors();
              }}
              disabled={busy}
            />
          )}
          <button type="submit" className="btn" disabled={busy}>
            {uploading ? 'Uploading…' : busy ? 'Opening…' : 'Analyse'}
          </button>
        </div>
        <div className="source__file">
          {file ? (
            <>
              <span>
                {fmtBytes(file.size)}
                {config
                  ? `; the first ${fmtDuration(config.limits.maxDurationSec)} is analysed`
                  : ''}
              </span>
              <button
                type="button"
                className="linkbtn"
                onClick={() => choose(null)}
                disabled={busy}
              >
                Use a link instead
              </button>
            </>
          ) : (
            <>
              <label htmlFor={ids.file} className="linkbtn" style={{ cursor: 'pointer' }}>
                Choose a file
              </label>
              <input
                id={ids.file}
                type="file"
                accept={MEDIA_ACCEPT}
                className="sr-only"
                disabled={busy}
                onChange={(e) => choose(e.target.files?.[0] ?? null)}
              />
              <span id={ids.hint}>
                {config?.connectors.apify
                  ? 'Links to posts on social and video sites work too.'
                  : 'Paste a direct link to an audio or video file. For a post on a social site, download the file and upload it.'}
              </span>
            </>
          )}
        </div>
        {uploading && (
          <div className="progress">
            <div className="progress__bar" aria-hidden="true">
              <span style={{ width: `${pct}%` }} />
            </div>
            <span aria-hidden="true">{pct}%</span>
            <span className="sr-only" aria-live="polite">
              {announced !== null ? `Uploaded ${announced}%` : ''}
            </span>
            <button type="button" className="linkbtn" onClick={() => abort.current?.abort()}>
              Cancel
            </button>
          </div>
        )}
      </div>

      {shownError && (
        <p
          id={ids.error}
          className="error"
          role="alert"
          tabIndex={-1}
          ref={errorRef}
          style={{ marginTop: 16 }}
        >
          {shownError}
        </p>
      )}

      <fieldset className="claim" disabled={busy}>
        <legend>What is the recording claimed to be?</legend>
        <p className="claim__intro">
          Optional. Each part you enter is checked against the hum and marked consistent,
          contradicts or can&rsquo;t tell. Nothing is read from the title.
        </p>
        <div className="claim__grid">
          <div className="span">
            <label htmlFor={ids.title} className="label">
              Title
            </label>
            <input
              id={ids.title}
              className="input"
              maxLength={200}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Interview recording, said to be unedited"
            />
          </div>
          <div>
            <label htmlFor={ids.place} className="label">
              Claimed place
            </label>
            <select
              id={ids.place}
              className="input"
              value={place}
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
          <div style={{ alignSelf: 'end', paddingBottom: 12 }}>
            <label className="check">
              <input
                type="checkbox"
                checked={unedited}
                onChange={(e) => setUnedited(e.target.checked)}
              />
              Presented as one unedited recording
            </label>
          </div>
          <div className="span">
            <span className="label" id={`${id}-time`}>
              Claimed time, UTC
            </span>
            <div className="window" role="group" aria-labelledby={`${id}-time`}>
              <div>
                <label htmlFor={ids.from} className="sr-only">
                  From, UTC
                </label>
                <input
                  id={ids.from}
                  type="datetime-local"
                  className="input"
                  value={from}
                  onChange={(e) => {
                    setFrom(e.target.value);
                    setFormError(null);
                  }}
                />
              </div>
              <div>
                <label htmlFor={ids.to} className="sr-only">
                  To, UTC
                </label>
                <input
                  id={ids.to}
                  type="datetime-local"
                  className="input"
                  value={to}
                  onChange={(e) => {
                    setTo(e.target.value);
                    setFormError(null);
                  }}
                />
              </div>
            </div>
            <p className="hint" aria-live="polite">
              {preview
                ? `Read as ${preview}. Only this window is searched for a time match.`
                : 'Enter both times in UTC, not your local time. Only this window is then searched.'}
            </p>
          </div>
        </div>
        <details className="more">
          <summary>More options</summary>
          <div className="claim__grid">
            <div>
              <label htmlFor={ids.grid} className="label">
                Grid frequency
              </label>
              <select
                id={ids.grid}
                className="input"
                value={grid}
                onChange={(e) => setGrid(e.target.value as GridRequest)}
              >
                <option value="auto">Detect from the hum</option>
                <option value="50">Assume 50 Hz</option>
                <option value="60">Assume 60 Hz</option>
              </select>
            </div>
            {config?.connectors.pushover && (
              <div style={{ alignSelf: 'end', paddingBottom: 12 }}>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={notify}
                    onChange={(e) => setNotify(e.target.checked)}
                  />
                  Notify the station owner when it finishes
                </label>
              </div>
            )}
          </div>
        </details>
      </fieldset>
    </form>
  );
}
