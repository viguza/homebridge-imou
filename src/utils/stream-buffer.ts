import { spawn, type ChildProcess } from 'child_process';
import { EventEmitter, once } from 'events';
import type { Logging } from 'homebridge';
import { createServer, type Server } from 'net';
import type { Readable } from 'stream';
import type { CameraAddress } from './camera-address.js';
import { bufferInput, cameraInput, explain, FFMPEG, lastLine, type StreamInfo } from './ffmpeg.js';
import { readFragmentInfo, readVideoCodec } from './mp4-fragment.js';
import { parseMp4Boxes, type Mp4Box } from './mp4-parser.js';
import { redactCredentials } from './sanitize.js';

// Attempts that get no video back off: the camera may be off for days, and repeated
// logins with a wrong safety code can make it lock this computer out.
const RETRY_DELAY_MS = 10_000;
const MAX_RETRY_DELAY_MS = 5 * 60_000;
// Cameras drop a working connection now and then, which is worth reopening right away.
const HEALTHY_AFTER_MS = 60_000;
const QUICK_RETRY_DELAY_MS = 1_000;
// Frames arrive many times a second, so a longer gap means the camera has stalled.
const STALE_AFTER_MS = 5_000;
// How long a live view waits for a connection already being made.
const READY_TIMEOUT_MS = 6_000;
// Limits for a camera that stops sending keyframes, and for a reader that stops reading.
const MAX_BUFFERED_BYTES = 64 * 1024 * 1024;
const MAX_READER_BACKLOG_BYTES = 64 * 1024 * 1024;
// Nobody may connect to a live view's server, if HomeKit gives up first.
const READER_TIMEOUT_MS = 60_000;

const boxBytes = (box: Mp4Box) => Buffer.concat([box.header, box.data]);

/** Listens on a free local port. Later errors are ignored: unhandled, they'd crash Homebridge. */
function listen(server: Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => resolve((server.address() as { port: number }).port));
  });
}

/**
 * Keeps one connection to a camera open and remembers its video since the last keyframe,
 * the only kind of frame a picture can start from. Live view and snapshots begin with it
 * immediately, instead of each connecting and waiting for the camera's next one, which can
 * be several seconds away. The video is copied as it is, so this takes little CPU.
 */
export class StreamBuffer {
  private readonly events = new EventEmitter();
  private process: ChildProcess | null = null;
  private connecting = false;
  private stopped = false;
  private retryTimer?: NodeJS.Timeout;
  private retryDelay = RETRY_DELAY_MS;
  private lastProblem = '';

  // The start of the mp4, which describes the video, and the frames since the last keyframe.
  private ftyp: Mp4Box | null = null;
  private moov: Mp4Box | null = null;
  private frames: Buffer[] = [];
  private bufferedBytes = 0;
  private firstFrameAt = 0;
  private lastFrameAt = 0;

  constructor(
    private readonly address: CameraAddress,
    private readonly name: string,
    private readonly log: Logging,
  ) {
    this.events.setMaxListeners(0); // one per live view
  }

  /** What the camera sends, or null while it isn't connected. */
  get info(): StreamInfo | null {
    return this.moov && { videoCodec: readVideoCodec(this.moov), hasAudio: this.moov.data.includes('soun') };
  }

  start(): void {
    this.connecting = true;
    this.connect().catch((error) => {
      if (!this.stopped) {
        this.reconnectLater((error as Error).message);
      }
    });
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.retryTimer);
    this.process?.kill('SIGKILL');
    this.reset();
  }

  /** Reconnects now, for when something else has just reached the camera. */
  retryNow(): void {
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = undefined;
      this.start();
    }
  }

  private isReady(): boolean {
    return this.frames.length > 0 && Date.now() - this.lastFrameAt < STALE_AFTER_MS;
  }

  /**
   * Waits for video if the camera is being connected. Returns false if there's nothing to
   * wait for, and fails if the camera didn't respond: trying it again wouldn't help.
   */
  async waitUntilReady(): Promise<boolean> {
    if (this.isReady() || !this.connecting) {
      return this.isReady();
    }
    const [ready] = await once(this.events, 'settled', { signal: AbortSignal.timeout(READY_TIMEOUT_MS) }).catch(() => [false]);
    if (!ready) {
      throw new Error('the camera isn\'t responding');
    }
    return true;
  }

  /** The latest keyframe as an mp4, or null if there isn't a recent one. */
  getKeyframe(): Buffer | null {
    return this.isReady() ? Buffer.concat([boxBytes(this.ftyp!), boxBytes(this.moov!), this.frames[0]]) : null;
  }

  /** ffmpeg arguments that read from the last keyframe on, or null if there's no video. */
  async getInput(): Promise<string[] | null> {
    if (!await this.waitUntilReady()) {
      return null;
    }
    const server = createServer((socket) => {
      server.close();
      socket.on('error', () => socket.destroy());
      if (!this.ftyp || !this.moov) {
        socket.destroy(); // the camera disconnected in the meantime
        return;
      }
      for (const data of [boxBytes(this.ftyp), boxBytes(this.moov), ...this.frames]) {
        socket.write(data);
      }
      const onFrame = (frame: Buffer) => {
        if (socket.writableLength > MAX_READER_BACKLOG_BYTES) {
          socket.destroy();
        } else {
          socket.write(frame);
        }
      };
      // Video from a new connection can't be appended to this one.
      const onReset = () => socket.end();
      this.events.on('frame', onFrame);
      this.events.on('reset', onReset);
      socket.on('close', () => {
        this.events.off('frame', onFrame);
        this.events.off('reset', onReset);
      });
    });
    const port = await listen(server);
    setTimeout(() => server.close(), READER_TIMEOUT_MS).unref();
    return bufferInput(`tcp://127.0.0.1:${port}`);
  }

  private reset(): void {
    this.process = null;
    this.connecting = false;
    this.ftyp = null;
    this.moov = null;
    this.frames = [];
    this.bufferedBytes = 0;
    this.firstFrameAt = 0;
    this.lastFrameAt = 0;
    this.events.emit('reset');
    this.events.emit('settled', false);
  }

  private async connect(): Promise<void> {
    const url = await this.address.getUrl();
    let ffmpeg: ChildProcess | null = null;
    const server = createServer((socket) => {
      server.close();
      this.read(socket, ffmpeg).catch((error) => {
        this.log.debug(`${this.name}: ${(error as Error).message}`);
      });
    });
    const port = await listen(server);
    if (this.stopped) {
      server.close();
      return;
    }

    const connection = spawn(FFMPEG, [
      '-hide_banner',
      // Time frames by when they arrive: some cameras' clocks jump, and ffmpeg then aborts.
      '-use_wallclock_as_timestamps', '1',
      ...cameraInput(url, 10),
      '-map', '0:v:0', '-c:v', 'copy',
      // Sound can be in a format mp4 doesn't take, and arrives unevenly.
      '-map', '0:a:0?', '-c:a', 'aac', '-ac', '1', '-ar', '16000', '-b:a', '32k', '-af', 'aresample=async=1',
      // Don't hold video back waiting for sound that has stalled.
      '-max_interleave_delta', '500000',
      '-f', 'mp4',
      // Keep the original timing. If sound starts first, ffmpeg would otherwise end up with
      // times below zero and abort. Starting at 10 s leaves room for that.
      '-output_ts_offset', '10', '-avoid_negative_ts', 'disabled',
      // Send every frame as soon as it arrives.
      '-frag_duration', '1', '-movflags', 'empty_moov+default_base_moof+frag_discont',
      `tcp://127.0.0.1:${port}`,
    ], { stdio: ['ignore', 'ignore', 'pipe'] });
    ffmpeg = connection;
    this.process = connection;
    const killOnExit = () => connection.kill('SIGKILL');
    process.once('exit', killOnExit);

    let output = '';
    connection.stderr.on('data', (data) => {
      output = (output + redactCredentials(String(data))).slice(-2_000);
    });
    let ended = false;
    const end = (reason: string) => {
      if (ended) {
        return;
      }
      ended = true;
      process.off('exit', killOnExit);
      server.close();
      if (!this.stopped) {
        this.reconnectLater(reason);
      }
    };
    connection.on('error', (error) => end(error.message));
    connection.on('close', () => end(lastLine(output) || 'the connection ended'));
  }

  private reconnectLater(reason: string): void {
    const wasHealthy = this.lastFrameAt - this.firstFrameAt >= HEALTHY_AFTER_MS;
    this.reset();
    this.address.recheck();
    if (wasHealthy) {
      this.log.debug(`${this.name} disconnected, reconnecting: ${reason}`);
    } else if (reason !== this.lastProblem) {
      // Once per problem, not on every attempt.
      this.lastProblem = reason;
      this.log.warn(`Can't connect to ${this.name}, will keep trying: ${explain(reason)}`);
    }
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      this.start();
    }, wasHealthy ? QUICK_RETRY_DELAY_MS : this.retryDelay);
    if (!wasHealthy) {
      this.retryDelay = Math.min(this.retryDelay * 2, MAX_RETRY_DELAY_MS);
    }
  }

  private async read(source: Readable, owner: ChildProcess | null): Promise<void> {
    let moof: Mp4Box | null = null;
    for await (const box of parseMp4Boxes(source)) {
      if (this.process !== owner) {
        return; // leftovers from a connection that has been replaced
      }
      if (box.type === 'ftyp') {
        this.ftyp = box;
      } else if (box.type === 'moov') {
        this.moov = box;
      } else if (box.type === 'moof') {
        moof = box;
      } else if (box.type === 'mdat' && moof) {
        this.addFrame(moof, box);
        moof = null;
      }
    }
  }

  private addFrame(moof: Mp4Box, mdat: Mp4Box): void {
    const info = readFragmentInfo(moof);
    const frame = Buffer.concat([boxBytes(moof), boxBytes(mdat)]);
    // Video is mapped first, so it's always track 1.
    const isKeyframe = info?.trackId === 1 && info.keyframe;
    if (isKeyframe || this.bufferedBytes + frame.length > MAX_BUFFERED_BYTES) {
      this.frames = [];
      this.bufferedBytes = 0;
    }
    if (isKeyframe || this.frames.length) {
      this.frames.push(frame);
      this.bufferedBytes += frame.length;
      this.lastFrameAt = Date.now();
      if (!this.firstFrameAt) {
        this.firstFrameAt = this.lastFrameAt;
        this.connecting = false;
        this.retryDelay = RETRY_DELAY_MS;
        this.lastProblem = '';
        this.log.info(`Connected to ${this.name}`);
        this.events.emit('settled', true);
      }
    }
    this.events.emit('frame', frame);
  }
}
