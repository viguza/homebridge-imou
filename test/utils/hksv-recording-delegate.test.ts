// HAP-NodeJS is ESM-only, and only these names are needed from it.
jest.mock('homebridge', () => ({
  AudioRecordingCodecType: { AAC_LC: 0, AAC_ELD: 1 },
  AudioRecordingSamplerate: { KHZ_8: 0, KHZ_16: 1, KHZ_24: 2, KHZ_32: 3, KHZ_44_1: 4, KHZ_48: 5 },
  H264Profile: { BASELINE: 0, MAIN: 1, HIGH: 2 },
  H264Level: { LEVEL3_1: 0, LEVEL3_2: 1, LEVEL4_0: 2 },
}));
import { EventEmitter } from 'events';
import { PassThrough } from 'stream';
import {
  AudioRecordingCodecType,
  AudioRecordingSamplerate,
  CameraRecordingConfiguration,
  H264Level,
  H264Profile,
  Logging,
} from 'homebridge';

class FakeChildProcess extends EventEmitter {
  killed = false;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  stdout = new PassThrough();
  stderr = new PassThrough();

  kill = jest.fn(() => {
    // Mirrors real Node behavior: `killed` flips true as soon as kill() is called,
    // not when the process actually exits.
    this.killed = true;
    return true;
  });

  simulateExit(code: number | null = 0, signal: NodeJS.Signals | null = null): void {
    this.exitCode = code;
    this.signalCode = signal;
    this.emit('exit', code, signal);
  }
}

const spawnedProcesses: FakeChildProcess[] = [];

jest.mock('child_process', () => ({
  spawn: jest.fn(),
}));

jest.mock('../../src/utils/mp4-parser.js', () => ({
  // Never yields or completes on its own for these tests — we only inspect state
  // reached synchronously before this suspension point, then clean up via .return().
  // eslint-disable-next-line require-yield -- intentionally never yields for these tests
  parseMp4Boxes: jest.fn(async function* () {
    await new Promise(() => {});
  }),
}));

import { spawn } from 'child_process';
import { parseMp4Boxes } from '../../src/utils/mp4-parser.js';
import { HksvPrebuffer } from '../../src/utils/hksv-prebuffer.js';
import { HksvRecordingDelegate } from '../../src/utils/hksv-recording-delegate.js';

const testConfiguration: CameraRecordingConfiguration = {
  prebufferLength: 4000,
  eventTriggerTypes: [],
  mediaContainerConfiguration: {} as CameraRecordingConfiguration['mediaContainerConfiguration'],
  videoCodec: {
    type: 0, // VideoCodecType.H264 — not re-exported by the `homebridge` package; it's the only member
    parameters: {
      profile: H264Profile.MAIN,
      level: H264Level.LEVEL3_1,
      bitRate: 2000,
      iFrameInterval: 4000,
    },
    resolution: [1920, 1080, 30],
  },
  audioCodec: {
    type: AudioRecordingCodecType.AAC_LC,
    samplerate: AudioRecordingSamplerate.KHZ_16,
    bitrate: 32,
    audioChannels: 1,
  },
};

function createLogger(): Logging {
  return {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    log: jest.fn(),
  } as unknown as Logging;
}

const noBuffer = () => ({ getInput: jest.fn(async () => null) }) as unknown as HksvPrebuffer;

describe('HksvRecordingDelegate', () => {
  beforeEach(() => {
    spawnedProcesses.length = 0;
    (spawn as unknown as jest.Mock).mockReset();
    (spawn as unknown as jest.Mock).mockImplementation(() => {
      const cp = new FakeChildProcess();
      spawnedProcesses.push(cp);
      return cp;
    });
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  async function startStream(delegate: HksvRecordingDelegate, streamId: number) {
    const generator = delegate.handleRecordingStreamRequest(streamId);
    // Drives the generator up to (but not past) the point where it suspends inside
    // the mocked parseMp4Boxes, having asked for the buffer and the camera's address.
    void generator.next();
    for (let i = 0; i < 10; i++) {
      await Promise.resolve();
    }
    // An object, since a generator returned from an async function isn't awaited but reads as if it were.
    return { return: () => void generator.return(undefined) };
  }

  test('closeRecordingStream kills only the process belonging to its own streamId', async () => {
    const delegate = new HksvRecordingDelegate(async () => 'rtsp://user:pass@camera/Streaming/Channels/1/', 'Garage', createLogger(), () => false, noBuffer());
    delegate.updateRecordingConfiguration(testConfiguration);

    const gen1 = await startStream(delegate, 1);
    const gen2 = await startStream(delegate, 2);

    expect(spawnedProcesses).toHaveLength(2);
    const [cp1, cp2] = spawnedProcesses;

    delegate.closeRecordingStream(1, undefined);

    expect(cp1.kill).toHaveBeenCalledWith('SIGTERM');
    expect(cp2.kill).not.toHaveBeenCalled();

    // Cleanup: unwind the still-suspended generators so nothing leaks between tests.
    gen1.return();
    gen2.return();
    cp2.simulateExit();
  });

  test('escalates to SIGKILL if the process ignores SIGTERM, tracking real exit rather than kill() having been called', async () => {
    const delegate = new HksvRecordingDelegate(async () => 'rtsp://user:pass@camera/Streaming/Channels/1/', 'Garage', createLogger(), () => false, noBuffer());
    delegate.updateRecordingConfiguration(testConfiguration);

    const gen = await startStream(delegate, 1);
    const [cp] = spawnedProcesses;

    delegate.closeRecordingStream(1, undefined);
    expect(cp.kill).toHaveBeenCalledWith('SIGTERM');
    // Real Node sets `killed` synchronously on kill(), well before the process exits.
    expect(cp.killed).toBe(true);

    jest.advanceTimersByTime(2000);

    expect(cp.kill).toHaveBeenLastCalledWith('SIGKILL');

    gen.return();
  });

  test('does not escalate to SIGKILL once the process has actually exited', async () => {
    const delegate = new HksvRecordingDelegate(async () => 'rtsp://user:pass@camera/Streaming/Channels/1/', 'Garage', createLogger(), () => false, noBuffer());
    delegate.updateRecordingConfiguration(testConfiguration);

    const gen = await startStream(delegate, 1);
    const [cp] = spawnedProcesses;

    delegate.closeRecordingStream(1, undefined);
    cp.simulateExit(0, null);

    jest.advanceTimersByTime(2000);

    expect(cp.kill).toHaveBeenCalledTimes(1);
    expect(cp.kill).not.toHaveBeenCalledWith('SIGKILL');

    gen.return();
  });

  test('scales to the resolution HomeKit selected', async () => {
    const delegate = new HksvRecordingDelegate(async () => 'rtsp://camera/', 'Garage', createLogger(), () => false, noBuffer());
    delegate.updateRecordingConfiguration(testConfiguration);
    const gen = await startStream(delegate, 1);

    const args = (spawn as unknown as jest.Mock).mock.calls[0][1] as string[];
    expect(args[args.indexOf('-vf') + 1]).toBe('scale=1920:1080:force_original_aspect_ratio=decrease:force_divisible_by=2');
    expect(args).toContain('-an');

    delegate.closeRecordingStream(1, undefined);
    spawnedProcesses[0].simulateExit();
    gen.return();
  });

  test('only the forced keyframes can start a fragment, so none is shorter than HomeKit expects', async () => {
    const delegate = new HksvRecordingDelegate(async () => 'rtsp://camera/', 'Garage', createLogger(), () => false, noBuffer());
    delegate.updateRecordingConfiguration(testConfiguration);
    const gen = await startStream(delegate, 1);

    const args = (spawn as unknown as jest.Mock).mock.calls[0][1] as string[];
    expect(args[args.indexOf('-force_key_frames') + 1]).toBe('expr:gte(t,n_forced*4)');
    // The encoder's own keyframes: far beyond the 120 frames (4s at 30fps) between forced ones.
    expect(Number(args[args.indexOf('-g') + 1])).toBeGreaterThan(120 * 2);
    expect(args[args.indexOf('-sc_threshold') + 1]).toBe('0');

    delegate.closeRecordingStream(1, undefined);
    spawnedProcesses[0].simulateExit();
    gen.return();
  });

  describe('choosing whether to convert the video', () => {
    async function recordingArgs(videoCodec: string | null, keyframeIntervalMs: number | null, input: string[] | null = ['-i', 'tcp://buffer']) {
      const prebuffer = {
        getInput: jest.fn(async () => input), videoCodec, keyframeIntervalMs,
      };
      const delegate = new HksvRecordingDelegate(
        async () => 'rtsp://camera/', 'Garage', createLogger(), () => true, prebuffer as unknown as HksvPrebuffer);
      delegate.updateRecordingConfiguration({
        ...testConfiguration, mediaContainerConfiguration: { type: 0, fragmentLength: 4000 },
      } as CameraRecordingConfiguration);
      const gen = await startStream(delegate, 1);
      const args = (spawn as unknown as jest.Mock).mock.calls[0][1] as string[];
      delegate.closeRecordingStream(1, undefined);
      spawnedProcesses[0].simulateExit();
      gen.return();
      return args;
    }
    const codec = (args: string[]) => args[args.indexOf('-c:v') + 1];

    test('keeps an H264 camera\'s own video, grouped up to the fragment length', async () => {
      const args = await recordingArgs('h264', 2000);
      expect(codec(args)).toBe('copy');
      expect(args[args.indexOf('-min_frag_duration') + 1]).toBe('3500000');
      expect(args).toEqual(expect.arrayContaining(['-c:a', 'aac']));
      expect(args).not.toContain('-vf');
    });

    test('converts anything HomeKit could not split or play', async () => {
      expect(codec(await recordingArgs('hevc', 2000))).toBe('libx264');
    });

    test('converts when keyframes are too far apart', async () => {
      expect(codec(await recordingArgs('h264', 8000))).toBe('libx264');
    });

    test('converts while the keyframe interval is still unknown', async () => {
      expect(codec(await recordingArgs('h264', null))).toBe('libx264');
    });

    test('converts when recording straight from the camera', async () => {
      expect(codec(await recordingArgs('h264', 2000, null))).toBe('libx264');
    });
  });

  test('records from the camera, with audio, while the prebuffer has nothing to offer yet', async () => {
    const prebuffer = { getInput: jest.fn(async () => null) };
    const delegate = new HksvRecordingDelegate(
      async () => 'rtsp://camera/', 'Garage', createLogger(), () => true, prebuffer as unknown as HksvPrebuffer);
    delegate.updateRecordingConfiguration(testConfiguration);
    const gen = await startStream(delegate, 1);

    const args = (spawn as unknown as jest.Mock).mock.calls[0][1] as string[];
    expect(prebuffer.getInput).toHaveBeenCalledWith(4000);
    expect(args[args.indexOf('-i') + 1]).toBe('rtsp://camera/');
    expect(args).toEqual(expect.arrayContaining(['-map', '0:a:0?', '-c:a', 'aac']));
    expect(args).not.toContain('-an');

    delegate.closeRecordingStream(1, undefined);
    spawnedProcesses[0].simulateExit();
    gen.return();
  });

  test('tells HomeKit the clip is complete when the camera drops, but not when HomeKit ended it', async () => {
    const record = async (closedByHomeKit: boolean) => {
      const delegate = new HksvRecordingDelegate(async () => 'rtsp://camera/', 'Garage', createLogger(), () => false, noBuffer());
      delegate.updateRecordingConfiguration(testConfiguration);
      const box = (type: string) => ({ type, header: Buffer.from(type), data: Buffer.alloc(0) });
      (parseMp4Boxes as jest.Mock).mockImplementationOnce(async function* () {
        yield* ['ftyp', 'moov', 'moof', 'mdat'].map(box);
        if (closedByHomeKit) {
          delegate.closeRecordingStream(1, undefined);
        }
        spawnedProcesses[spawnedProcesses.length - 1].simulateExit();
        throw new Error('stream ended before 8 bytes were available');
      });
      const last: boolean[] = [];
      for await (const packet of delegate.handleRecordingStreamRequest(1)) {
        last.push(packet.isLast);
      }
      return last;
    };
    await expect(record(false)).resolves.toEqual([false, false, true]);
    await expect(record(true)).resolves.toEqual([false, false]);
  });

  test('records nothing when the camera can\'t be found', async () => {
    const log = createLogger();
    const delegate = new HksvRecordingDelegate(async () => {
      throw new Error('no camera answered');
    }, 'Garage', log, () => false, noBuffer());
    delegate.updateRecordingConfiguration(testConfiguration);
    expect(await delegate.handleRecordingStreamRequest(1).next()).toEqual({ done: true, value: undefined });
    expect(log.error).toHaveBeenCalledWith('Can\'t record Garage: no camera answered');
    expect(spawnedProcesses).toHaveLength(0);
  });
});
