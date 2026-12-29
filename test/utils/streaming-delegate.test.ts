// homebridge is ESM-only; the streaming code only needs these values from it.
jest.mock('homebridge', () => ({
  StreamRequestTypes: { START: 'start', STOP: 'stop', RECONFIGURE: 'reconfigure' },
  H264Profile: { BASELINE: 0, MAIN: 1, HIGH: 2 },
  H264Level: { LEVEL3_1: 0, LEVEL3_2: 1, LEVEL4_0: 2 },
}));
jest.mock('../../src/utils/run.js', () => ({ run: jest.fn() }));
// These tests don't need real sockets.
jest.mock('../../src/utils/rtp.js', () => ({
  reservePorts: async (count = 1) => Array.from({ length: count }, (_, i) => 40000 + i),
  RtpSplitter: jest.fn().mockImplementation(() => ({ close: jest.fn() })),
}));

import { run } from '../../src/utils/run.js';
import { HAP, Logging, PrepareStreamRequest, SnapshotRequest, StreamingRequest, VideoInfo, AudioInfo } from 'homebridge';
import { StreamingDelegate } from '../../src/utils/streaming-delegate.js';
import { HksvPrebuffer } from '../../src/utils/hksv-prebuffer.js';
import type { CameraAddress } from '../../src/utils/camera-address.js';

const URL = 'rtsp://admin:ABCDEF@192.168.1.50:554/cam/realmonitor?channel=1&subtype=0';
const address = () => ({ getUrl: jest.fn(async () => URL), recheck: jest.fn() }) as unknown as CameraAddress;

const hap = { CameraController: { generateSynchronisationSource: () => 1234 } } as unknown as HAP;

const prepareRequest = {
  sessionID: 'session',
  targetAddress: '10.0.0.2',
  video: { port: 50000, srtpCryptoSuite: 0, srtp_key: Buffer.alloc(16), srtp_salt: Buffer.alloc(14) },
  audio: { port: 50002, srtp_key: Buffer.alloc(16), srtp_salt: Buffer.alloc(14) },
} as unknown as PrepareStreamRequest;

const videoInfo = {
  pt: 99, mtu: 1378, width: 1920, height: 1080, fps: 30, max_bit_rate: 802, profile: 2, level: 2,
} as unknown as VideoInfo;
const audioInfo = { pt: 110, max_bit_rate: 24, sample_rate: 16 } as unknown as AudioInfo;

type Internals = { getCommand(video: VideoInfo, audio: AudioInfo, sessionId: string): string[] };

/** Fakes ffmpeg: `-codecs` for the capability checks, and the probe's input summary. */
function mockFfmpeg(probeStderr: string): void {
  (run as jest.Mock).mockImplementation(async (_path: string, args: string[]) =>
    args.includes('-codecs') ? { stdout: '' } : { exitCode: 1, stderr: probeStderr });
}

async function streamCommand(log: Logging): Promise<string[]> {
  const delegate = new StreamingDelegate(hap, 'Garage', address(), log);
  await delegate.prepareStream(prepareRequest, () => undefined);
  const command = (delegate as unknown as Internals).getCommand(videoInfo, audioInfo, 'session');
  delegate.stopStream('session');
  return command;
}

function videoArgs(command: string[]): string[] {
  return command.slice(command.indexOf('0:v:0') + 1, command.indexOf('-an'));
}

describe('StreamingDelegate live view codec', () => {
  const createLog = () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }) as unknown as Logging;

  beforeEach(() => {
    (run as jest.Mock).mockReset();
  });

  test('passes an H264 camera through unchanged', async () => {
    mockFfmpeg('  Stream #0:0: Video: h264 (Main), yuvj420p(pc, bt709), 1920x1080');
    const log = createLog();

    expect(videoArgs(await streamCommand(log))).toEqual(['-c:v', 'copy', '-pix_fmt', 'yuv420p']);
    expect(log.warn).not.toHaveBeenCalled();
  });

  test('converts an H265 camera to the H264 stream HomeKit asked for (issue #51)', async () => {
    mockFfmpeg('  Stream #0:0: Video: hevc (Main), yuvj420p(pc, bt709), 2880x1620');
    const log = createLog();

    const args = videoArgs(await streamCommand(log));
    expect(args).toEqual(expect.arrayContaining(['-c:v', 'libx264', '-pix_fmt', 'yuv420p']));
    expect(args).toEqual(expect.arrayContaining(['-profile:v', 'high', '-level:v', '4.0']));
    expect(args).toEqual(expect.arrayContaining(['-r', '30', '-b:v', '802k', '-maxrate', '802k']));
    expect(args).toEqual(expect.arrayContaining([
      '-vf', 'scale=1920:1080:force_original_aspect_ratio=decrease:force_divisible_by=2',
    ]));
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('HEVC'));
  });

  test('warns about the conversion only once per camera', async () => {
    mockFfmpeg('  Stream #0:0: Video: hevc (Main)');
    const log = createLog();
    const delegate = new StreamingDelegate(hap, 'Garage', address(), log);
    const internals = delegate as unknown as Internals;

    for (let i = 0; i < 2; i++) {
      await delegate.prepareStream(prepareRequest, () => undefined);
      internals.getCommand(videoInfo, audioInfo, 'session');
      delegate.stopStream('session');
    }

    expect(log.warn).toHaveBeenCalledTimes(1);
  });

  test('converts when the codec could not be determined, and probes again next time', async () => {
    mockFfmpeg('rtsp://***:***@192.168.1.50/: Connection timed out');
    const log = createLog();
    const delegate = new StreamingDelegate(hap, 'Garage', address(), log);

    await delegate.prepareStream(prepareRequest, () => undefined);
    const args = videoArgs((delegate as unknown as Internals).getCommand(videoInfo, audioInfo, 'session'));
    delegate.stopStream('session');
    expect(args).toEqual(expect.arrayContaining(['-c:v', 'libx264']));
    expect(log.warn).not.toHaveBeenCalled();

    mockFfmpeg('  Stream #0:0: Video: h264 (Main)');
    await delegate.prepareStream(prepareRequest, () => undefined);
    expect(videoArgs((delegate as unknown as Internals).getCommand(videoInfo, audioInfo, 'session')))
      .toEqual(['-c:v', 'copy', '-pix_fmt', 'yuv420p']);
    delegate.stopStream('session');
  });
});

describe('StreamingDelegate with a stream buffer', () => {
  const createLog = () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }) as unknown as Logging;
  const bufferedInput = ['-f', 'mp4', '-i', 'tcp://127.0.0.1:5000'];

  test('live view reads from the buffer and carries the parameter sets with the video', async () => {
    mockFfmpeg('  Stream #0:0: Video: h264 (Main)');
    const delegate = new StreamingDelegate(hap, 'Garage', address(), createLog());
    await delegate.prepareStream(prepareRequest, () => undefined);
    const command = (delegate as unknown as {
      getCommand(video: VideoInfo, audio: AudioInfo, sessionId: string, input: string[]): string[];
    }).getCommand(videoInfo, audioInfo, 'session', bufferedInput);
    delegate.stopStream('session');

    expect(command.join(' ')).toContain('-use_wallclock_as_timestamps 1 -f mp4 -i tcp://127.0.0.1:5000');
    expect(command.join(' ')).not.toContain('rtsp://');
    expect(videoArgs(command)).toEqual(expect.arrayContaining(['-c:v', 'copy', '-bsf:v', 'h264_mp4toannexb']));
  });

  test('does not start ffmpeg for a stream HomeKit stopped while it was starting', async () => {
    mockFfmpeg('  Stream #0:0: Video: h264 (Main)');
    const buffer = { videoCodec: 'h264', getInput: jest.fn(async () => bufferedInput) } as unknown as HksvPrebuffer;
    const delegate = new StreamingDelegate(hap, 'Garage', address(), createLog(), buffer);
    await delegate.prepareStream(prepareRequest, () => undefined);
    await new Promise((resolve) => setImmediate(resolve));
    (run as jest.Mock).mockClear();

    const callback = jest.fn();
    delegate.handleStreamRequest({ type: 'start', sessionID: 'session', video: videoInfo, audio: audioInfo } as unknown as StreamingRequest, callback);
    delegate.stopStream('session');
    await new Promise((resolve) => setImmediate(resolve));

    expect(callback).toHaveBeenCalledWith(expect.any(Error));
    expect(run).not.toHaveBeenCalled();
  });
});

describe('StreamingDelegate snapshots', () => {
  const live = Buffer.from('live');
  const createLog = () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }) as unknown as Logging;

  /** Fakes ffmpeg's snapshot output, counting how many times the camera was opened. */
  function mockSnapshots(grab: () => Promise<{ stdout: Buffer }>): { grabs: () => number } {
    let grabs = 0;
    (run as jest.Mock).mockReset().mockImplementation(async (_path: string, args: string[]) => {
      if (args.includes('-codecs')) {
        return { stdout: '' };
      }
      if (args.includes('pipe:0')) {
        return { stdout: Buffer.from('buffered') };
      }
      if (args.includes('mjpeg')) {
        grabs++;
        return grab();
      }
      return { exitCode: 1, stderr: '' };
    });
    return { grabs: () => grabs };
  }

  const request = (delegate: StreamingDelegate) => new Promise<Buffer>((resolve, reject) =>
    delegate.handleSnapshotRequest({ width: 640, height: 360 } as SnapshotRequest,
      (error, image) => error ? reject(error) : resolve(image!)));

  test('uses the buffered keyframe without opening the camera', async () => {
    const { grabs } = mockSnapshots(async () => ({ stdout: live }));
    const buffer = { videoCodec: 'h264', isReady: () => true, waitUntilReady: async () => true, getLatestKeyframe: () => Buffer.from('keyframe'),
    } as unknown as HksvPrebuffer;
    const delegate = new StreamingDelegate(hap, 'Garage', address(), createLog(), buffer);

    expect(String(await request(delegate))).toBe('buffered');
    expect(grabs()).toBe(0);
  });

  test('simultaneous requests share one connection to the camera', async () => {
    const { grabs } = mockSnapshots(async () => ({ stdout: live }));
    const delegate = new StreamingDelegate(hap, 'Garage', address(), createLog());

    await Promise.all([request(delegate), request(delegate)]);
    expect(grabs()).toBe(1);
    await request(delegate);
    expect(grabs()).toBe(2);
  });

  test('reports the live grab\'s error, redacted, when nothing works', async () => {
    mockSnapshots(async () => {
      throw new Error('Command failed: ffmpeg -i rtsp://admin:s3cr3t@1.2.3.4/\nrtsp://admin:s3cr3t@1.2.3.4/: timed out');
    });
    const cameraAddress = address();
    const delegate = new StreamingDelegate(hap, 'Garage', cameraAddress, createLog());

    await expect(request(delegate)).rejects.toThrow('rtsp://***:***@1.2.3.4/: timed out. Check that the camera is on');
    // The camera may have another address now.
    expect(cameraAddress.recheck).toHaveBeenCalled();
  });
});

describe('StreamingDelegate with what the camera reports now', () => {
  const log = () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }) as unknown as Logging;
  const start = async (buffer: Record<string, unknown>) => {
    (run as jest.Mock).mockImplementation(async (_path: string, args: string[]) =>
      ({ stdout: args.includes('-codecs') ? Buffer.from('libfdk_aac') : Buffer.from('black'), stderr: '' }));
    const streamBuffer = { alwaysOn: true, isReady: () => false, ...buffer };
    const delegate = new StreamingDelegate(hap, 'Garage', address(), log(), streamBuffer as unknown as HksvPrebuffer);
    await delegate.prepareStream(prepareRequest, () => undefined);
    return { delegate, streamBuffer };
  };
  const command = (delegate: StreamingDelegate) => (delegate as unknown as Internals).getCommand(videoInfo, audioInfo, 'session');

  test('asks for sound only when the camera sends it', async () => {
    const silent = await start({ videoCodec: 'h264', hasAudio: false });
    expect(command(silent.delegate)).not.toContain('0:a:0');
    const loud = await start({ videoCodec: 'h264', hasAudio: true });
    expect(command(loud.delegate)).toContain('0:a:0');
  });

  test('follows a change of video encoding made in the Imou Life app', async () => {
    const { delegate, streamBuffer } = await start({ videoCodec: 'hevc', hasAudio: false });
    expect(command(delegate)).toContain('libx264');
    (streamBuffer as Record<string, unknown>).videoCodec = 'h264';
    await delegate.prepareStream(prepareRequest, () => undefined);
    expect(command(delegate)).not.toContain('libx264');
  });

  test('reads from the camera directly, at its current address, without a buffer', async () => {
    (run as jest.Mock).mockImplementation(async (_path: string, args: string[]) =>
      ({ stdout: args.includes('-codecs') ? Buffer.from('libfdk_aac') : Buffer.alloc(0), stderr: '  Stream #0:0: Video: h264' }));
    const delegate = new StreamingDelegate(hap, 'Garage', address(), log());
    await delegate.prepareStream(prepareRequest, () => undefined);
    const command = (delegate as unknown as {
      getCommand(video: VideoInfo, audio: AudioInfo, sessionId: string, input: null, url: string): string[];
    }).getCommand(videoInfo, audioInfo, 'session', null, URL);
    delegate.stopStream('session');
    expect(command.join(' ')).toContain(`-rtsp_transport tcp -timeout 10000000 -probesize 32768 -analyzeduration 500000 -i ${URL}`);
  });
});
