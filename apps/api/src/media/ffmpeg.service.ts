import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import { APP_CONFIG, type AppConfig } from '../config/config';
import { AppError } from '../common/errors';
import { lastLine, runProcess } from '../common/process';

const ProbeOutput = z.object({
  streams: z
    .array(
      z.looseObject({
        codec_type: z.string().optional(),
        codec_name: z.string().optional(),
        sample_rate: z.string().optional(),
        duration: z.string().optional(),
      }),
    )
    .default([]),
  format: z
    .looseObject({ format_name: z.string().optional(), duration: z.string().optional() })
    .optional(),
});

export interface ProbeResult {
  format: string | null;
  durationSec: number;
  originalSampleRate: number | null;
}

export interface ExtractResult {
  durationSec: number;
  truncated: boolean;
}

const PROBE_TIMEOUT_MS = 60_000;

/**
 * Untrusted input may only be read from the local file and only by ordinary media demuxers, so
 * playlist-style formats (HLS, concat, DASH manifests) cannot make ffmpeg fetch URLs or read
 * other local files.
 */
const INPUT_GUARD = [
  '-protocol_whitelist',
  'file',
  '-format_whitelist',
  'wav,w64,aiff,caf,flac,mp3,aac,ac3,eac3,amr,amrnb,amrwb,ogg,wv,asf,avi,flv,matroska,webm,mov,mp4,m4a,3gp,3g2,mj2,mpeg,mpegts',
];

@Injectable()
export class FfmpegService {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  async probe(input: string, signal?: AbortSignal): Promise<ProbeResult> {
    const res = await runProcess(
      this.config.ffprobeBin,
      [
        '-v',
        'error',
        ...INPUT_GUARD,
        '-print_format',
        'json',
        '-show_format',
        '-show_streams',
        '--',
        input,
      ],
      { timeoutMs: PROBE_TIMEOUT_MS, signal },
    );
    if (res.timedOut) throw new AppError('probe_timeout', 'ffprobe timed out', 500);
    if (res.code !== 0) {
      throw new AppError(
        'unsupported_media',
        `Not a readable audio or video file (${lastLine(res.stderr) || 'ffprobe failed'})`,
        415,
      );
    }
    let json: unknown;
    try {
      json = JSON.parse(res.stdout);
    } catch {
      throw new AppError('unsupported_media', 'The file could not be read as audio or video', 415);
    }
    const parsed = ProbeOutput.safeParse(json);
    if (!parsed.success)
      throw new AppError('unsupported_media', 'The file could not be read as audio or video', 415);
    const audio = parsed.data.streams.find((s) => s.codec_type === 'audio');
    if (!audio) throw new AppError('no_audio', 'The file has no audio track', 422);
    const duration = Number(parsed.data.format?.duration ?? audio.duration);
    const sampleRate = Number(audio.sample_rate);
    const formatName = parsed.data.format?.format_name;
    return {
      format: [formatName, audio.codec_name].filter(Boolean).join(' / ') || null,
      durationSec: Number.isFinite(duration) && duration > 0 ? duration : 0,
      originalSampleRate: Number.isInteger(sampleRate) && sampleRate > 0 ? sampleRate : null,
    };
  }

  /** Decodes the first audio stream to mono 16-bit PCM WAV at EXTRACT_SAMPLE_RATE. */
  async extract(
    input: string,
    output: string,
    probedDurationSec: number,
    signal?: AbortSignal,
  ): Promise<ExtractResult> {
    const max = this.config.maxDurationSec;
    const timeoutMs = Math.max(120_000, Math.min(this.config.engineTimeoutMs, max * 1000));
    const res = await runProcess(
      this.config.ffmpegBin,
      [
        '-nostdin',
        '-hide_banner',
        '-loglevel',
        'error',
        '-y',
        ...INPUT_GUARD,
        '-i',
        input,
        '-map',
        '0:a:0',
        '-vn',
        '-sn',
        '-dn',
        '-ac',
        '1',
        '-ar',
        String(this.config.extractSampleRate),
        '-c:a',
        'pcm_s16le',
        '-t',
        String(max),
        '-f',
        'wav',
        output,
      ],
      { timeoutMs, signal },
    );
    if (res.timedOut) throw new AppError('extract_timeout', 'Audio extraction timed out', 500);
    if (res.code !== 0) {
      throw new AppError(
        'extract_failed',
        `The audio could not be decoded: ${lastLine(res.stderr) || `exit ${res.code}`}`,
        422,
      );
    }
    if (probedDurationSec <= 0) {
      // Streamed containers (a browser recording in WebM, for one) carry no duration, so measure
      // the decoded audio instead.
      const decoded = (await this.probe(output, signal)).durationSec;
      return { durationSec: decoded, truncated: false };
    }
    const truncated = probedDurationSec > max;
    return { durationSec: truncated ? max : probedDurationSec, truncated };
  }

  /** Cuts [fromSec, fromSec + durSec) of the stored recording to a mono WAV for listening. */
  async excerpt(input: string, output: string, fromSec: number, durSec: number): Promise<void> {
    const res = await runProcess(
      this.config.ffmpegBin,
      [
        '-nostdin',
        '-hide_banner',
        '-loglevel',
        'error',
        '-y',
        ...INPUT_GUARD,
        '-ss',
        fromSec.toFixed(1),
        '-t',
        durSec.toFixed(1),
        '-i',
        input,
        '-map',
        '0:a:0',
        '-vn',
        '-ac',
        '1',
        '-ar',
        '22050',
        '-c:a',
        'pcm_s16le',
        '-f',
        'wav',
        output,
      ],
      { timeoutMs: 60_000 },
    );
    if (res.code !== 0 || res.timedOut) {
      throw new AppError(
        'excerpt_failed',
        'The excerpt could not be cut from the stored recording',
        422,
      );
    }
  }

  /**
   * Encodes the stored recording, up to the analysis length limit, to AAC in an MP4 container
   * with the index up front, so every browser can play and seek it.
   */
  async listenable(input: string, output: string): Promise<void> {
    const max = this.config.maxDurationSec;
    const res = await runProcess(
      this.config.ffmpegBin,
      [
        '-nostdin',
        '-hide_banner',
        '-loglevel',
        'error',
        '-y',
        ...INPUT_GUARD,
        '-i',
        input,
        '-map',
        '0:a:0',
        '-vn',
        '-sn',
        '-dn',
        '-ac',
        '1',
        '-c:a',
        'aac',
        '-b:a',
        '96k',
        '-t',
        String(max),
        '-movflags',
        '+faststart',
        '-f',
        'mp4',
        output,
      ],
      { timeoutMs: Math.max(120_000, Math.min(this.config.engineTimeoutMs, max * 1000)) },
    );
    if (res.code !== 0 || res.timedOut) {
      throw new AppError('listen_failed', 'The recording could not be prepared for listening', 422);
    }
  }

  async available(): Promise<boolean> {
    try {
      const res = await runProcess(this.config.ffmpegBin, ['-version'], { timeoutMs: 10_000 });
      return res.code === 0;
    } catch {
      return false;
    }
  }
}
