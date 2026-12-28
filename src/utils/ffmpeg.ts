import { spawn, type ChildProcess } from 'child_process';
import pathToFfmpeg from 'ffmpeg-for-homebridge';
import type { Logging } from 'homebridge';
import { run } from './run.js';
import { redactCredentials } from './sanitize.js';

/** The bundled ffmpeg, or the system's when npm skipped the script that downloads it. */
export const FFMPEG = (pathToFfmpeg as unknown as string | undefined) || 'ffmpeg';

// HomeKit gives up on slower snapshots.
const SNAPSHOT_TIMEOUT_MS = 8_000;
const PROBE_TIMEOUT_MS = 8_000;
const START_TIMEOUT_MS = 3_000;
const KILL_TIMEOUT_MS = 5_000;

// ffmpeg's defaults spend seconds studying the stream, whose format RTSP already
// announces. Much smaller values stop some streams from starting at all.
const QUICK_ANALYSIS = ['-probesize', '32768', '-analyzeduration', '500000'];

/** Arguments to read from a camera, giving up after `timeoutSeconds` of silence. */
export function cameraInput(url: string, timeoutSeconds: number): string[] {
  // TCP, since UDP loses packets on Wi-Fi.
  return ['-rtsp_transport', 'tcp', '-timeout', `${timeoutSeconds * 1_000_000}`, ...QUICK_ANALYSIS, '-i', url];
}

/** Arguments to read the stream buffer's mp4 from `source`. */
export function bufferInput(source: string): string[] {
  return [...QUICK_ANALYSIS, '-f', 'mp4', '-i', source];
}

/** Explains at startup what to do about a missing ffmpeg, instead of failing later. */
export async function checkFfmpegAvailability(log: Logging): Promise<void> {
  const codecs = await run(FFMPEG, ['-hide_banner', '-codecs']).catch(() => null);
  if (!codecs) {
    log.error('ffmpeg is missing, so cameras won\'t work. Reinstall the plugin allowing its install script ' +
      '(npm install @viguza/homebridge-imou --allow-scripts=ffmpeg-for-homebridge), or install ffmpeg on this system.');
  } else if (!codecs.stdout.includes('libfdk_aac')) {
    log.warn('This ffmpeg doesn\'t include libfdk_aac, so live view will have no sound.');
  }
}

let fdkAac: Promise<boolean> | undefined;

/** Whether ffmpeg can encode the only sound format HomeKit's live view is offered. */
export function canEncodeAudio(): Promise<boolean> {
  fdkAac ??= run(FFMPEG, ['-hide_banner', '-codecs']).then(({ stdout }) => stdout.includes('libfdk_aac'), () => false);
  return fdkAac;
}

/** The last line of ffmpeg's output that says something, skipping its progress line. */
export function lastLine(output: string): string {
  return output.split(/[\r\n]+/).filter((line) => line.trim() && !line.includes('speed=')).pop()?.trim() ?? '';
}

/** Adds what to check to the errors people are most likely to run into. */
export function explain(reason: string): string {
  if (/401|unauthorized/i.test(reason)) {
    return 'the camera rejected the safety code. Check it in the plugin settings, including uppercase and lowercase';
  }
  if (/refused/i.test(reason)) {
    return `${reason}. The camera is there but isn't offering RTSP. Turn on RTSP or ONVIF in the Imou Life app, if your model has it`;
  }
  if (/timed out|no route|unreachable/i.test(reason)) {
    return `${reason}. Check that the camera is on and that its IP address hasn't changed`;
  }
  return reason;
}

export interface StreamInfo {
  videoCodec: string | null;
  hasAudio: boolean;
}

/** Reads the formats out of ffmpeg's summary, e.g. "Stream #0:0: Video: hevc (Main), ...". */
export function parseStreamInfo(output: string): StreamInfo {
  return {
    videoCodec: output.match(/Stream #\d+:\d+\S*: Video: (\w+)/)?.[1].toLowerCase() ?? null,
    hasAudio: /Stream #\d+:\d+\S*: Audio: /.test(output),
  };
}

/** Connects to the camera just long enough to learn what it sends. Fails if there's no video. */
export async function probeStream(url: string): Promise<StreamInfo> {
  // Without an output ffmpeg prints the summary and then fails, as expected.
  const args = ['-hide_banner', ...cameraInput(url, 5)];
  const { stderr } = await run(FFMPEG, args, { allowFailure: true, timeout: PROBE_TIMEOUT_MS });
  const info = parseStreamInfo(stderr);
  if (!info.videoCodec) {
    throw new Error(explain(redactCredentials(lastLine(stderr)) || 'the camera isn\'t responding'));
  }
  return info;
}

/** Takes a JPEG no larger than requested, from the camera or from a buffered keyframe. */
export async function takePicture(source: string | Buffer, width: number, height: number): Promise<Buffer> {
  const buffered = Buffer.isBuffer(source);
  const args = [
    '-hide_banner', '-loglevel', 'error',
    ...(buffered ? bufferInput('pipe:0') : cameraInput(source, 5)),
    '-map', '0:v:0',
    '-frames:v', '1',
    '-vf', `scale=w='min(iw,${width})':h='min(ih,${height})':force_original_aspect_ratio=decrease:force_divisible_by=2`,
    '-f', 'mjpeg', '-',
  ];
  const input = buffered ? source : undefined;
  const { stdout, stderr } = await run(FFMPEG, args, { input, timeout: SNAPSHOT_TIMEOUT_MS, allowFailure: true });
  if (!stdout.length) {
    throw new Error(explain(redactCredentials(lastLine(stderr)) || 'the camera isn\'t responding'));
  }
  return stdout;
}

/** The ffmpeg behind one live view. */
export class LiveView {
  private readonly process: ChildProcess;
  private stopping = false;

  /**
   * @param onStart - called once, when video starts flowing or it has failed to
   * @param onEnd - called if it ends without having been asked to
   */
  constructor(args: string[], name: string, log: Logging, onStart: (error?: Error) => void, onEnd: () => void) {
    log.debug(`${name} live view: ffmpeg ${redactCredentials(args.join(' '))}`);
    this.process = spawn(FFMPEG, args, { stdio: ['ignore', 'ignore', 'pipe'] });

    let started = false;
    let timer: NodeJS.Timeout | undefined = undefined;
    const start = (error?: Error) => {
      if (!started) {
        started = true;
        clearTimeout(timer);
        onStart(error);
      }
    };
    timer = setTimeout(() => start(), START_TIMEOUT_MS);

    // Otherwise a live view open while Homebridge stops keeps the camera connected.
    const killOnExit = () => this.process.kill('SIGKILL');
    process.once('exit', killOnExit);

    let output = '';
    this.process.stderr!.on('data', (data) => {
      const text = redactCredentials(String(data));
      log.debug(`${name} live view: ${text.trim()}`);
      output = (output + text).slice(-2_000);
      // Printed once the outputs are open and video is about to flow.
      if (/^Output #/m.test(output)) {
        start();
      }
    });

    let ended = false;
    const end = (error: Error) => {
      if (ended) {
        return;
      }
      ended = true;
      process.off('exit', killOnExit);
      if (!this.stopping) {
        log.error(`${name} live view stopped: ${error.message}`);
        onEnd();
      }
      start(error);
    };
    this.process.on('error', end);
    this.process.on('close', (code) => end(new Error(lastLine(output) || `ffmpeg exited with code ${code}`)));
  }

  stop(): void {
    this.stopping = true;
    this.process.kill('SIGTERM');
    const timer = setTimeout(() => this.process.kill('SIGKILL'), KILL_TIMEOUT_MS);
    this.process.once('close', () => clearTimeout(timer));
  }
}
