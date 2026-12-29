import {
  StreamRequestTypes,
  type AudioInfo,
  type CameraController,
  type CameraStreamingDelegate,
  type HAP,
  type Logging,
  type PrepareStreamCallback,
  type PrepareStreamRequest,
  type SnapshotRequest,
  type SnapshotRequestCallback,
  type StartStreamRequest,
  type StreamingRequest,
  type StreamRequestCallback,
  type VideoInfo,
} from 'homebridge';
import type { CameraAddress } from './camera-address.js';
import { cameraInput, canEncodeAudio, LiveView, probeStream, takePicture, type StreamInfo } from './ffmpeg.js';
import { h264LevelName, h264ProfileName } from './h264.js';
import { reservePort } from './rtp.js';
import type { HksvPrebuffer } from './hksv-prebuffer.js';

/** Where HomeKit wants the video or the sound of a live view, and how to encrypt it. */
interface Target {
  port: number;
  localPort: number;
  ssrc: number;
  srtp: string;
}

interface Session {
  address: string;
  video: Target;
  audio: Target;
  liveView?: LiveView;
}

function outputArgs(address: string, { port, localPort, ssrc, srtp }: Target, payloadType: number, packetSize: number): string[] {
  const host = address.includes(':') ? `[${address}]` : address;
  return [
    '-payload_type', `${payloadType}`, '-ssrc', `${ssrc}`, '-f', 'rtp',
    '-srtp_out_suite', 'AES_CM_128_HMAC_SHA1_80', '-srtp_out_params', srtp,
    `srtp://${host}:${port}?rtcpport=${port}&localrtcpport=${localPort}&pkt_size=${packetSize}`,
  ];
}

/** Answers HomeKit's requests for live view and snapshots. */
export class StreamingDelegate implements CameraStreamingDelegate {
  controller?: CameraController;
  private readonly sessions = new Map<string, Session>();
  private probed: StreamInfo | null = null;
  private picture: Promise<Buffer> | null = null;
  private warnedAboutConversion = false;

  constructor(
    private readonly hap: HAP,
    private readonly name: string,
    private readonly address: CameraAddress,
    private readonly log: Logging,
    private readonly buffer?: HksvPrebuffer,
  ) {}

  /** Ends every live view. */
  stop(): void {
    [...this.sessions.keys()].forEach((id) => this.endSession(id));
  }

  handleSnapshotRequest(request: SnapshotRequest, callback: SnapshotRequestCallback): void {
    const startedAt = Date.now();
    this.takeSnapshot(request.width, request.height).then(
      (image) => {
        this.log.debug(`${this.name} snapshot took ${Date.now() - startedAt} ms`);
        callback(undefined, image);
      },
      (error) => {
        const { message } = error as Error;
        this.log.error(`${this.name} snapshot failed: ${message}`);
        callback(new Error(message));
      },
    );
  }

  private async takeSnapshot(width: number, height: number): Promise<Buffer> {
    await this.buffer?.waitUntilReady();
    const keyframe = this.buffer?.getLatestKeyframe();
    if (keyframe) {
      return takePicture(keyframe, width, height);
    }
    // One connection for requests that arrive together, in a size that suits them all.
    this.picture ??= this.connect((url) => takePicture(url, 1920, 1080)).finally(() => {
      this.picture = null;
    });
    const image = await this.picture;
    this.buffer?.retryNow();
    return image;
  }

  /** Uses the camera's URL, so that it's looked for again next time if that fails. */
  private async connect<T>(use: (url: string) => Promise<T>): Promise<T> {
    const url = await this.address.getUrl();
    try {
      return await use(url);
    } catch (error) {
      this.address.recheck();
      throw error;
    }
  }

  async prepareStream(request: PrepareStreamRequest, callback: PrepareStreamCallback): Promise<void> {
    try {
      const target = async ({ port, srtp_key: key, srtp_salt: salt }: PrepareStreamRequest['video']): Promise<Target> => ({
        port,
        localPort: await reservePort(),
        ssrc: this.hap.CameraController.generateSynchronisationSource(),
        srtp: Buffer.concat([key, salt]).toString('base64'),
      });
      const [video, audio] = await Promise.all([target(request.video), target(request.audio)]);
      this.sessions.set(request.sessionID, { address: request.targetAddress, video, audio });
      const answer = ({ localPort, ssrc }: Target, { srtp_key, srtp_salt }: PrepareStreamRequest['video']) =>
        ({ port: localPort, ssrc, srtp_key, srtp_salt });
      callback(undefined, { video: answer(video, request.video), audio: answer(audio, request.audio) });
    } catch (error) {
      callback(error as Error);
    }
  }

  handleStreamRequest(request: StreamingRequest, callback: StreamRequestCallback): void {
    if (request.type === StreamRequestTypes.START) {
      this.startStream(request, callback).catch((error) => {
        this.log.error(`${this.name} live view failed: ${(error as Error).message}`);
        callback(error as Error);
      });
      return;
    }
    if (request.type === StreamRequestTypes.STOP) {
      this.endSession(request.sessionID);
    }
    // Changing the quality midway isn't supported: HomeKit carries on with what it gets.
    callback();
  }

  private async startStream({ sessionID, video, audio }: StartStreamRequest, callback: StreamRequestCallback): Promise<void> {
    const buffered = await this.buffer?.getInput(0) ?? null;
    const [info, audioEncoder] = await Promise.all([this.getStreamInfo(), canEncodeAudio()]);
    const input = buffered ?? cameraInput(await this.address.getUrl(), 10);
    const session = this.sessions.get(sessionID);
    if (!session) {
      callback(new Error('Live view was closed before it started'));
      return;
    }
    const args = [
      '-hide_banner',
      // From the buffer, this also makes the frames since the last keyframe play at once,
      // so live view catches up instead of staying behind.
      '-use_wallclock_as_timestamps', '1',
      ...input,
      ...this.videoArgs(session, video, info.videoCodec, buffered !== null),
      ...(info.hasAudio && audioEncoder ? this.audioArgs(session, audio) : []),
    ];
    session.liveView = new LiveView(args, this.name, this.log, callback, () => {
      this.address.recheck();
      this.sessions.delete(sessionID);
      this.controller?.forceStopStreamingSession(sessionID);
    });
    this.log.info(`${this.name} live view started`);
  }

  private endSession(id: string): void {
    const session = this.sessions.get(id);
    this.sessions.delete(id);
    if (session?.liveView) {
      session.liveView.stop();
      this.log.info(`${this.name} live view stopped`);
    }
  }

  /** What the camera sends. The buffer knows; otherwise it's looked up once and remembered. */
  private async getStreamInfo(): Promise<StreamInfo> {
    if (this.buffer?.videoCodec) {
      return { videoCodec: this.buffer.videoCodec, hasAudio: this.buffer.hasAudio ?? false };
    }
    if (!this.probed) {
      this.probed = await this.connect(probeStream);
    }
    return this.probed;
  }

  private videoArgs(session: Session, video: VideoInfo, codec: string | null, buffered: boolean): string[] {
    return [
      '-map', '0:v:0', '-an',
      ...(codec === 'h264'
        // HomeKit looks for H.264's parameters next to each keyframe. mp4 keeps them apart,
        // and some cameras only announce them when connecting.
        ? ['-c:v', 'copy', '-bsf:v', buffered ? 'h264_mp4toannexb' : 'dump_extra=freq=keyframe']
        : this.convertArgs(video, codec)),
      ...outputArgs(session.address, session.video, video.pt, video.mtu),
    ];
  }

  /** HomeKit's live view only plays H.264. */
  private convertArgs({ width, height, fps, profile, level, max_bit_rate: bitrate }: VideoInfo, codec: string | null): string[] {
    if (!this.warnedAboutConversion) {
      this.warnedAboutConversion = true;
      this.log.warn(`${this.name} sends ${codec === 'hevc' ? 'H.265' : codec ?? 'unknown'} video, which has to be converted ` +
        'for HomeKit and takes much more CPU. If the Imou Life app lets you, switch the camera to H.264.');
    }
    return [
      '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency', '-pix_fmt', 'yuv420p',
      '-profile:v', h264ProfileName(profile), '-level:v', h264LevelName(level),
      '-vf', `scale=${width}:${height}:force_original_aspect_ratio=decrease:force_divisible_by=2`,
      '-r', `${fps}`, '-g', `${fps * 2}`, '-b:v', `${bitrate}k`, '-maxrate', `${bitrate}k`, '-bufsize', `${bitrate * 2}k`,
    ];
  }

  private audioArgs(session: Session, audio: AudioInfo): string[] {
    return [
      '-map', '0:a:0', '-vn',
      '-c:a', 'libfdk_aac', '-profile:a', 'aac_eld', '-ac', '1',
      '-af', 'aresample=async=1:min_hard_comp=0.100000:first_pts=0',
      '-ar', `${audio.sample_rate}k`, '-b:a', `${audio.max_bit_rate}k`, '-flags', '+global_header',
      ...outputArgs(session.address, session.audio, audio.pt, 188),
    ];
  }
}
