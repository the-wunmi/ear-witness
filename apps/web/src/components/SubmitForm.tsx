import type { CaseDetail, GridRequest, PublicConfig } from '@ear-witness/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useId, useState, type DragEvent, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { api, describeError, uploadCase } from '../api/client';
import { queryKeys } from '../api/queries';
import { fmtBytes, fmtDuration, localInputToIso } from '../lib/format';

type Mode = 'url' | 'upload';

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

interface Props {
  config: PublicConfig | undefined;
}

export function SubmitForm({ config }: Props) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const ids = {
    url: useId(),
    file: useId(),
    title: useId(),
    grid: useId(),
    from: useId(),
    to: useId(),
    notify: useId(),
  };

  const [mode, setMode] = useState<Mode>('url');
  const [url, setUrl] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [dragging, setDragging] = useState(false);
  const [title, setTitle] = useState('');
  const [grid, setGrid] = useState<GridRequest>('auto');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [notify, setNotify] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const maxBytes = config?.limits.maxUploadBytes;

  const mutation = useMutation<CaseDetail, Error>({
    mutationFn: async () => {
      const fromIso = localInputToIso(from) ?? undefined;
      const toIso = localInputToIso(to) ?? undefined;
      const timeHint = fromIso && toIso ? { from: fromIso, to: toIso } : undefined;
      const trimmedTitle = title.trim() || undefined;
      if (mode === 'url') {
        return api.createFromUrl({ url: url.trim(), title: trimmedTitle, grid, timeHint, notify });
      }
      if (!file) throw new Error('Choose a recording to upload.');
      setProgress(0);
      return uploadCase(
        file,
        {
          title: trimmedTitle,
          grid,
          timeHintFrom: timeHint?.from,
          timeHintTo: timeHint?.to,
          notify,
        },
        setProgress,
      );
    },
    onSuccess: (created) => {
      queryClient.setQueryData(queryKeys.case(created.slug), created);
      void queryClient.invalidateQueries({ queryKey: queryKeys.cases });
      void navigate(`/cases/${created.slug}`);
    },
    onSettled: () => setProgress(null),
  });

  const validate = (): string | null => {
    if (mode === 'url') {
      if (!url.trim()) return 'Paste a link to a recording.';
      if (!isHttpUrl(url)) return 'The link must start with http:// or https://.';
    } else {
      if (!file) return 'Choose or drop a recording to upload.';
      if (maxBytes && file.size > maxBytes)
        return `That file is ${fmtBytes(file.size)}; this station accepts up to ${fmtBytes(maxBytes)}.`;
    }
    if ((from && !to) || (!from && to)) return 'Give both ends of the time window, or neither.';
    if (from && to) {
      const a = localInputToIso(from);
      const b = localInputToIso(to);
      if (!a || !b || Date.parse(a) >= Date.parse(b))
        return 'The time window must start before it ends.';
    }
    return null;
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    const err = validate();
    setFormError(err);
    if (!err) mutation.mutate();
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    const dropped = e.dataTransfer.files[0];
    if (dropped) {
      setFile(dropped);
      setFormError(null);
    }
  };

  const busy = mutation.isPending;
  const shownError = formError ?? (mutation.isError ? describeError(mutation.error) : null);
  const apify = config?.connectors.apify ?? false;

  return (
    <form
      className="intake"
      onSubmit={onSubmit}
      noValidate
      aria-describedby={shownError ? 'intake-error' : undefined}
    >
      <div className="intake__tabs" role="tablist" aria-label="How to provide the recording">
        {(['url', 'upload'] as const).map((m) => (
          <button
            key={m}
            type="button"
            role="tab"
            id={`tab-${m}`}
            aria-selected={mode === m}
            aria-controls={`pane-${m}`}
            tabIndex={mode === m ? 0 : -1}
            className="intake__tab"
            onClick={() => {
              setMode(m);
              setFormError(null);
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
                const next = m === 'url' ? 'upload' : 'url';
                setMode(next);
                document.getElementById(`tab-${next}`)?.focus();
              }
            }}
          >
            {m === 'url' ? 'Paste a link' : 'Upload a file'}
          </button>
        ))}
      </div>

      {mode === 'url' ? (
        <div className="intake__pane" role="tabpanel" id="pane-url" aria-labelledby="tab-url">
          <label htmlFor={ids.url} className="field__label">
            Recording link
          </label>
          <input
            id={ids.url}
            className="field__input field__input--big"
            type="url"
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
            placeholder="https://…"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            disabled={busy}
          />
          <p className="field__hint">
            {apify
              ? 'Direct audio or video file links, and pages on social and video sites (fetched through the Apify connector).'
              : 'A direct link to an audio or video file. Pages on social or video sites need the Apify connector, which is off on this station: download the file and upload it instead.'}
          </p>
        </div>
      ) : (
        <div className="intake__pane" role="tabpanel" id="pane-upload" aria-labelledby="tab-upload">
          <label
            htmlFor={ids.file}
            className={`drop ${dragging ? 'drop--over' : ''} ${file ? 'drop--has' : ''}`}
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={onDrop}
          >
            <input
              id={ids.file}
              type="file"
              accept={MEDIA_ACCEPT}
              className="sr-only"
              disabled={busy}
              onChange={(e) => {
                setFile(e.target.files?.[0] ?? null);
                setFormError(null);
              }}
            />
            {file ? (
              <>
                <span className="drop__name">{file.name}</span>
                <span className="drop__meta">
                  {fmtBytes(file.size)} · choose another file to replace it
                </span>
              </>
            ) : (
              <>
                <span className="drop__name">Drop a recording here, or choose a file</span>
                <span className="drop__meta">
                  Audio or video
                  {maxBytes ? ` · up to ${fmtBytes(maxBytes)}` : ''}
                  {config ? ` · first ${fmtDuration(config.limits.maxDurationSec)} analysed` : ''}
                </span>
              </>
            )}
          </label>
          {progress !== null && (
            <div className="upload-progress">
              <progress max={1} value={progress} aria-label="Upload progress" />
              <span>{Math.round(progress * 100)}%</span>
            </div>
          )}
        </div>
      )}

      <div className="field">
        <label htmlFor={ids.title} className="field__label">
          Case title <span className="muted">(optional)</span>
        </label>
        <input
          id={ids.title}
          className="field__input"
          maxLength={200}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="What is this recording claimed to be?"
          disabled={busy}
        />
      </div>

      <details className="advanced">
        <summary>Advanced</summary>
        <div className="advanced__grid">
          <div className="field">
            <label htmlFor={ids.grid} className="field__label">
              Grid
            </label>
            <select
              id={ids.grid}
              className="field__input"
              value={grid}
              onChange={(e) => setGrid(e.target.value as GridRequest)}
              disabled={busy}
            >
              <option value="auto">Detect automatically</option>
              <option value="50">Force 50 Hz</option>
              <option value="60">Force 60 Hz</option>
            </select>
          </div>
          <fieldset className="field field--range">
            <legend className="field__label">Search window for time matching</legend>
            <div className="range">
              <label htmlFor={ids.from} className="sr-only">
                From
              </label>
              <input
                id={ids.from}
                type="datetime-local"
                className="field__input"
                value={from}
                onChange={(e) => setFrom(e.target.value)}
                disabled={busy}
              />
              <span aria-hidden="true">→</span>
              <label htmlFor={ids.to} className="sr-only">
                To
              </label>
              <input
                id={ids.to}
                type="datetime-local"
                className="field__input"
                value={to}
                onChange={(e) => setTo(e.target.value)}
                disabled={busy}
              />
            </div>
            <p className="field__hint">
              Your local time; sent as UTC. Leave empty to search every archive on the station.
            </p>
          </fieldset>
          {config?.connectors.pushover && (
            <label htmlFor={ids.notify} className="check">
              <input
                id={ids.notify}
                type="checkbox"
                checked={notify}
                onChange={(e) => setNotify(e.target.checked)}
                disabled={busy}
              />
              Send a Pushover notification when the case finishes
            </label>
          )}
        </div>
      </details>

      {shownError && (
        <p id="intake-error" className="intake__error" role="alert">
          {shownError}
        </p>
      )}

      <button type="submit" className="btn btn--primary" disabled={busy}>
        {busy ? (mode === 'upload' ? 'Uploading…' : 'Opening case…') : 'Open case'}
      </button>
    </form>
  );
}
