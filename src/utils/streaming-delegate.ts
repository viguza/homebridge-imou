import {
  CameraController,
  CameraStreamingDelegate,
  HAP,
  Logging,
  PrepareStreamCallback,
  PrepareStreamRequest,
  PrepareStreamResponse,
  SnapshotRequest,
  SnapshotRequestCallback,
  SRTPCryptoSuites,
  StreamingRequest,
  StreamRequestCallback,
  StreamRequestTypes,
  StreamSessionIdentifier,
  VideoInfo,
  AudioInfo,
} from 'homebridge';
import { RtpSplitter, reservePorts } from './rtp.js';
import { FfmpegProcess, isFfmpegInstalled, getSnapshot, decodeKeyframe, getCodecsOutput, probeStream, explain, lastLine } from './ffmpeg.js';
import { h264LevelName, h264ProfileName } from './h264.js';
import pathToFfmpeg from 'ffmpeg-for-homebridge';
import { redactCredentials } from './sanitize.js';
import { HksvPrebuffer } from './hksv-prebuffer.js';
import type { CameraAddress } from './camera-address.js';

type SessionInfo = {
  address: string; // address of the HAP controller

  videoPort: number;
  returnVideoPort: number;
  videoCryptoSuite: SRTPCryptoSuites; // should be saved if multiple suites are supported
  videoSRTP: Buffer; // key and salt concatenated
  videoSSRC: number; // rtp synchronisation source

  audioPort: number;
  returnAudioPort: number;
  twoWayAudioPort: number;
  rtpSplitter: RtpSplitter;
  audioCryptoSuite: SRTPCryptoSuites;
  audioSRTP: Buffer;
  audioSSRC: number;
};

export class StreamingDelegate implements CameraStreamingDelegate {
  private readonly hap: HAP;
  private readonly log: Logging;
  private videoProcessor: string;
  private ffmpegInstalled = true;
  private ffmpegSupportsLibfdk_acc = true;
  // HomeKit live view only plays H264. Cameras that already send it are remuxed as-is;
  // anything else (e.g. H265 on newer Imou models) has to be transcoded.
  private videoCodec: string | null = null;
  private probedAudio: boolean | null = null;
  private videoCodecProbe: Promise<string | null> | null = null;
  private warnedAboutTranscoding = false;
  private liveGrab: Promise<Buffer> | null = null;
  controller?: CameraController;

  // keep track of sessions
  private pendingSessions: Record<string, SessionInfo> = {};
  private ongoingSessions: Record<string, FfmpegProcess | undefined> = {};

  constructor(
    hap: HAP,
    private readonly cameraName: string,
    // Knows the camera's address, and looks for it again when connecting fails.
    private readonly address: CameraAddress,
    log: Logging,
    private readonly streamBuffer?: HksvPrebuffer,
  ) {
    this.hap = hap;
    this.log = log;
    this.videoProcessor = pathToFfmpeg as unknown as string || 'ffmpeg';

    // Check if ffmpeg is installed
    isFfmpegInstalled(this.videoProcessor)
      .then((installed) => {
        this.ffmpegInstalled = installed;
      })
      .catch(() => {
        // skip
      });

    // Learn the camera's codec up front so the first live view doesn't wait on it.
    // An always-on stream buffer reports it without a second connection to the camera.
    if (!streamBuffer?.alwaysOn) {
      this.detectVideoCodec().catch(() => {
        // skip: prepareStream retries the probe
      });
    }

    // Check which audio codecs this ffmpeg supports
    getCodecsOutput(this.videoProcessor)
      .then((output) => {
        this.ffmpegSupportsLibfdk_acc = output.includes('libfdk_aac');
      })
      .catch(() => {
        // skip
      });
  }

  /**
   * Resolves the camera's video codec, probing the RTSP stream once and caching the
   * answer. A failed probe isn't cached, so the next live view tries again.
   */
  private detectVideoCodec(): Promise<string | null> {
    // The buffer always knows the current one: it can be changed in the Imou Life app.
    this.videoCodec = this.streamBuffer?.videoCodec ?? this.videoCodec;
    if (this.videoCodec) {
      return Promise.resolve(this.videoCodec);
    }
    if (!this.videoCodecProbe) {
      this.videoCodecProbe = this.address.getUrl()
        .then((url) => probeStream(url, this.videoProcessor))
        .catch(() => ({ videoCodec: null, hasAudio: true }))
        .then(({ videoCodec: codec, hasAudio }) => {
          this.videoCodecProbe = null;
          if (codec) {
            this.videoCodec = codec;
            this.probedAudio = hasAudio;
            this.log.debug(`${this.cameraName} streams ${codec} video`);
          }
          return codec;
        });
    }
    return this.videoCodecProbe;
  }

  /** Whether the camera has sound. Assumed so when it couldn't be checked. */
  private get hasAudio(): boolean {
    return this.streamBuffer?.hasAudio ?? this.probedAudio ?? true;
  }

  /** Grabs a frame over RTSP, sharing one connection between simultaneous requests. */
  private grabLiveSnapshot(): Promise<Buffer> {
    this.liveGrab ??= this.address.getUrl()
      .then((url) => getSnapshot(url).catch((error) => {
        // The router may have given the camera another address.
        this.address.recheck();
        throw new Error(explain(redactCredentials(lastLine((error as Error).message)) || 'the camera isn\'t responding'));
      }))
      .then((image) => {
        this.streamBuffer?.retryNow();
        return image;
      })
      .finally(() => {
        this.liveGrab = null;
      });
    return this.liveGrab;
  }

  /** Decodes the stream buffer's latest keyframe, or returns null if that isn't possible. */
  private async getBufferedSnapshot(request: SnapshotRequest): Promise<Buffer | null> {
    if (!await this.streamBuffer?.waitUntilReady()) {
      return null;
    }
    const keyframe = this.streamBuffer?.getLatestKeyframe();
    if (!keyframe) {
      return null;
    }
    try {
      return await decodeKeyframe(keyframe, request.width, request.height);
    } catch (error) {
      this.log.debug(`Buffered snapshot failed for ${this.cameraName}:`, (error as Error).message);
      return null;
    }
  }

  /** Finds a snapshot the fastest way available. */
  private async takeSnapshot(request: SnapshotRequest): Promise<{ image: Buffer; source: string }> {
    const buffered = await this.getBufferedSnapshot(request);
    return buffered
      ? { image: buffered, source: 'stream buffer' }
      : { image: await this.grabLiveSnapshot(), source: 'live grab' };
  }

  handleSnapshotRequest(request: SnapshotRequest, callback: SnapshotRequestCallback): void {
    const startedAt = Date.now();
    this.log.debug(`Snapshot requested for ${this.cameraName} (${request.width}x${request.height})`);

    this.takeSnapshot(request).then(
      ({ image, source }) => {
        this.log.debug(`Snapshot for ${this.cameraName} served from ${source} in ${Date.now() - startedAt}ms`);
        callback(undefined, image);
      },
      (error) => {
        const message = redactCredentials(error instanceof Error ? error.message : String(error));
        this.log.error(`Error fetching snapshot for ${this.cameraName} after ${Date.now() - startedAt}ms: ${message}`);
        callback(new Error(message));
      },
    );
  }

  async prepareStream(request: PrepareStreamRequest, callback: PrepareStreamCallback): Promise<void> {
    const sessionId: StreamSessionIdentifier = request.sessionID;
    const targetAddress = request.targetAddress;

    //video setup
    const video = request.video;
    const videoPort = video.port;
    const videoCryptoSuite = video.srtpCryptoSuite;
    const videoSrtpKey = video.srtp_key;
    const videoSrtpSalt = video.srtp_salt;
    const videoSSRC = this.hap.CameraController.generateSynchronisationSource();

    //audio setup
    const audio = request.audio;
    const audioPort = audio.port;
    const audioCryptoSuite = video.srtpCryptoSuite;
    const audioSrtpKey = audio.srtp_key;
    const audioSrtpSalt = audio.srtp_salt;
    const audioSSRC = this.hap.CameraController.generateSynchronisationSource();

    // These four reservations are independent of each other (the "must be sequential"
    // constraint in reservePorts only applies to getting consecutive ports *within* a
    // single call, e.g. the twoWayAudioPort pair) — running them in parallel instead of
    // one after another shaves the sum of their round-trips off stream startup time.
    // The codec probe (normally already cached from startup) runs alongside them too.
    const [
      [returnVideoPort],
      [returnAudioPort],
      [twoWayAudioPort],
      [audioServerPort],
    ] = await Promise.all([
      reservePorts(),
      reservePorts(),
      reservePorts(2),
      reservePorts(),
      this.detectVideoCodec(),
    ]);

    const sessionInfo: SessionInfo = {
      address: targetAddress,

      videoPort: videoPort,
      returnVideoPort: returnVideoPort,
      videoCryptoSuite: videoCryptoSuite,
      videoSRTP: Buffer.concat([videoSrtpKey, videoSrtpSalt]),
      videoSSRC: videoSSRC,

      audioPort: audioPort,
      returnAudioPort: returnAudioPort,
      twoWayAudioPort: twoWayAudioPort,
      rtpSplitter: new RtpSplitter(audioServerPort, returnAudioPort, twoWayAudioPort, targetAddress),
      audioCryptoSuite: audioCryptoSuite,
      audioSRTP: Buffer.concat([audioSrtpKey, audioSrtpSalt]),
      audioSSRC: audioSSRC,
    };

    const response: PrepareStreamResponse = {
      video: {
        port: returnVideoPort,
        ssrc: videoSSRC,

        srtp_key: videoSrtpKey,
        srtp_salt: videoSrtpSalt,
      },
      audio: {
        port: audioServerPort,
        ssrc: audioSSRC,

        srtp_key: audioSrtpKey,
        srtp_salt: audioSrtpSalt,
      },
    };
    this.pendingSessions[sessionId] = sessionInfo;
    callback(undefined, response);
  }

  /**
   * @param bufferedInput - ffmpeg input args from the stream buffer, or null to read from
   *   the camera directly
   * @param url - the camera's RTSP URL, for reading from it directly
   */
  private getCommand(
    videoInfo: VideoInfo,
    audioInfo: AudioInfo,
    sessionId: string,
    bufferedInput: string[] | null = null,
    url = '',
  ): Array<string> {
    const sessionInfo = this.pendingSessions[sessionId];
    const videoPort = sessionInfo.videoPort;
    const returnVideoPort = sessionInfo.returnVideoPort;
    const videoSsrc = sessionInfo.videoSSRC;
    const videoSRTP = sessionInfo.videoSRTP.toString('base64');
    const address = sessionInfo.address;

    const videoPayloadType = videoInfo.pt;
    const mtu = videoInfo.mtu; // maximum transmission unit

    const audioPort = sessionInfo.audioPort;
    const returnAudioPort = sessionInfo.returnAudioPort;
    const audioSsrc = sessionInfo.audioSSRC;
    const audioSRTP = sessionInfo.audioSRTP.toString('base64');

    const videoCodecArgs = this.getVideoCodecArgs(videoInfo, bufferedInput !== null);

    const audioPayloadType = audioInfo.pt;
    const audioMaxBitrate = audioInfo.max_bit_rate;
    const sampleRate = audioInfo.sample_rate;

    const input = bufferedInput ?? [
      '-rtsp_transport', 'tcp',
      // Give up on a camera that accepts the connection but never answers.
      '-timeout', '10000000',
      // ffmpeg's defaults (5s analyzeduration, multi-MB probesize) spend real time
      // analyzing the input before producing any output, which is unnecessary for an
      // RTSP source whose codec is already known from its SDP. Trimmed, not zeroed —
      // an earlier attempt at -probesize 32 -analyzeduration 0 was too aggressive for a
      // live network source and broke stream start entirely rather than just speeding
      // it up. This is still a large reduction from the 5s/multi-MB defaults.
      '-probesize', '32768',
      '-analyzeduration', '500000',
      '-i', url,
    ];

    let command = [
      // For buffered input this also makes the frames since the last keyframe play at
      // once, so live view catches up instead of staying behind by that much.
      '-use_wallclock_as_timestamps', '1',
      ...input,
      '-map', '0:v:0',
      ...videoCodecArgs,
      '-an',
      '-payload_type', videoPayloadType.toString(),
      '-ssrc', videoSsrc.toString(),
      '-f', 'rtp',
      '-srtp_out_suite', 'AES_CM_128_HMAC_SHA1_80',
      '-srtp_out_params', videoSRTP,
      `srtp://${address}:${videoPort}?rtcpport=${videoPort}&localrtcpport=${returnVideoPort}&pkt_size=${mtu}`,
    ];

    if (this.ffmpegSupportsLibfdk_acc) {
      if (this.hasAudio) {
        command = command.concat([
          '-map',
          '0:a:0',
          '-c:a',
          'libfdk_aac',
          '-profile:a',
          'aac_eld',
          '-ac',
          '1',
          '-vn',
          '-af',
          'aresample=async=1:min_hard_comp=0.100000:first_pts=0',
          '-ar',
          `${sampleRate}k`,
          '-b:a',
          `${audioMaxBitrate}k`,
          '-flags',
          '+global_header',
          '-payload_type',
          audioPayloadType.toString(),
          '-ssrc',
          audioSsrc.toString(),
          '-f',
          'rtp',
          '-srtp_out_suite',
          'AES_CM_128_HMAC_SHA1_80',
          '-srtp_out_params',
          audioSRTP,
          `srtp://${address}:${audioPort}?rtcpport=${audioPort}&localrtcpport=${returnAudioPort}&pkt_size=188`,
        ]);
      }
    } else {
      this.log.error(
        'This version of FFMPEG does not support the audio codec \'libfdk_aac\'. ' +
        'You may need to recompile FFMPEG using \'--enable-libfdk_aac\' and restart homebridge.',
      );
    }

    return command;
  }

  private getVideoCodecArgs(videoInfo: VideoInfo, buffered: boolean): Array<string> {
    if (this.videoCodec === 'h264') {
      this.log.debug(`Live view for ${this.cameraName}: passing H264 through unchanged`);
      return [
        '-c:v', 'copy', '-pix_fmt', 'yuv420p',
        // mp4 can keep SPS/PPS outside the frames, where HomeKit would never see them.
        ...(buffered ? ['-bsf:v', 'h264_mp4toannexb'] : []),
      ];
    }

    if (this.videoCodec && !this.warnedAboutTranscoding) {
      this.warnedAboutTranscoding = true;
      this.log.warn(
        `${this.cameraName} streams ${this.videoCodec.toUpperCase()} video, which HomeKit can't play, ` +
        'so live view is being converted to H264. This uses noticeably more CPU. If the Imou Life app lets you ' +
        'switch this camera\'s video encoding to H.264, doing so avoids the conversion.',
      );
    }

    const { width, height, fps, max_bit_rate: bitrate } = videoInfo;
    this.log.debug(
      `Live view for ${this.cameraName}: converting ${this.videoCodec ?? 'unknown codec'} ` +
      `to H264 ${width}x${height}@${fps}fps, ${bitrate}kbps`,
    );
    return [
      '-c:v', 'libx264',
      '-pix_fmt', 'yuv420p',
      '-profile:v', h264ProfileName(videoInfo.profile),
      '-level:v', h264LevelName(videoInfo.level),
      '-preset', 'ultrafast',
      '-tune', 'zerolatency',
      // Fit within what HomeKit asked for (Imou main streams can be 2K+), keeping aspect.
      '-vf', `scale=${width}:${height}:force_original_aspect_ratio=decrease:force_divisible_by=2`,
      '-r', `${fps}`,
      '-b:v', `${bitrate}k`,
      '-bufsize', `${bitrate * 2}k`,
      '-maxrate', `${bitrate}k`,
    ];
  }

  handleStreamRequest(request: StreamingRequest, callback: StreamRequestCallback): void {
    const sessionId = request.sessionID;

    switch (request.type) {
    case StreamRequestTypes.START:
    { const video: VideoInfo = request.video;
      const audio: AudioInfo = request.audio;

      if (!this.ffmpegInstalled) {
        this.log.error('FFMPEG is not installed. Please install it and restart homebridge.');
        callback(new Error('FFmpeg not installed'));
        break;
      }

      this.startStream(video, audio, sessionId, callback).catch((error) => {
        this.log.error(`Failed to start streaming for ${this.cameraName}:`, (error as Error).message);
        callback(error as Error);
      });
      break; }
    case StreamRequestTypes.RECONFIGURE:
      // not implemented
      this.log.debug('(Not implemented) Received request to reconfigure to: ' + JSON.stringify(request.video));
      callback();
      break;
    case StreamRequestTypes.STOP:
      this.stopStream(sessionId);
      callback();
      break;
    }
  }

  private async startStream(
    video: VideoInfo,
    audio: AudioInfo,
    sessionId: string,
    callback: StreamRequestCallback,
  ): Promise<void> {
    const bufferedInput = await this.streamBuffer?.getInput(0) ?? null;
    const url = bufferedInput ? '' : await this.address.getUrl();
    if (!this.pendingSessions[sessionId]) {
      // HomeKit stopped the stream while the input was being set up.
      callback(new Error('Stream was stopped before it started'));
      return;
    }
    const ffmpegCommand = this.getCommand(video, audio, sessionId, bufferedInput, url);
    this.ongoingSessions[sessionId] = new FfmpegProcess(
      'STREAM',
      ffmpegCommand,
      this.log,
      callback,
      this,
      sessionId,
      false,
    );
    this.log.info(`Streaming started for ${this.cameraName}${bufferedInput ? ' (from buffer)' : ''}`);
  }

  public stopStream(sessionId: string): void {
    try {
      if (this.ongoingSessions[sessionId]) {
        const ffmpegVideoProcess = this.ongoingSessions[sessionId];
        ffmpegVideoProcess?.stop();
        this.log.info(`Streaming stopped for ${this.cameraName}`);
      }

      const sessionInfo = this.pendingSessions[sessionId];
      if (sessionInfo) {
        sessionInfo.rtpSplitter.close();
      }

      delete this.pendingSessions[sessionId];
      delete this.ongoingSessions[sessionId];
    } catch (error) {
      this.log.error('Error occurred terminating the video process!', error);
    }
  }
}