// HAP-NodeJS is ESM-only, and no real connection to a camera is needed here.
jest.mock('homebridge', () => ({
  AudioBitrate: { VARIABLE: 0 },
  AudioRecordingCodecType: { AAC_LC: 0 },
  AudioRecordingSamplerate: { KHZ_32: 3 },
  MediaContainerType: { FRAGMENTED_MP4: 0 },
  AudioStreamingCodecType: { AAC_ELD: 'AAC-eld' },
  AudioStreamingSamplerate: { KHZ_16: 16 },
  StreamRequestTypes: { START: 'start', STOP: 'stop' },
}));
// ffmpeg isn't run here.
jest.mock('../../src/utils/run.js', () => ({ run: jest.fn(async () => ({ stdout: Buffer.alloc(0), stderr: '' })) }));
const buffers: Array<{ start: jest.Mock; close: jest.Mock }> = [];
jest.mock('../../src/utils/hksv-prebuffer.js', () => ({
  HKSV_PREBUFFER_LENGTH_MS: 4000,
  HksvPrebuffer: jest.fn().mockImplementation(() => {
    const buffer = { start: jest.fn(async () => undefined), close: jest.fn() };
    buffers.push(buffer);
    return buffer;
  }),
}));
const addresses: Array<{ known?: string; onFound: (found: { ip: string; model?: string }) => void }> = [];
jest.mock('../../src/utils/camera-address.js', () => ({
  CameraAddress: jest.fn().mockImplementation((_camera, _discovery, _log, known, onFound) => {
    addresses.push({ known, onFound });
    return { getUrl: async () => 'rtsp://camera/', recheck: jest.fn() };
  }),
}));

import type { ImouPlatform } from '../../src/platform.js';
import type { Camera } from '../../src/types/config.js';
import { IPCamera } from '../../src/accessories/ip-camera.js';
import { FakeAccessory, FakeCameraController, makeFakePlatform } from '../test-utils/fake-hap.js';

const camera: Camera = {
  name: 'Garage', serial: 'ABC1234567', username: 'admin', code: 'x', batteryPowered: false, urlAt: (ip) => `rtsp://${ip}`,
};

function configure(accessory: FakeAccessory, settings: Partial<Camera> = {}, platform = makeFakePlatform()): IPCamera {
  return new IPCamera(platform as unknown as ImouPlatform, accessory as never, { ...camera, ...settings });
}

const newCamera = (context: Record<string, unknown> = {}) => Object.assign(new FakeAccessory('Garage'), { context });
const information = (accessory: FakeAccessory) => accessory.getService('AccessoryInformation')!;

beforeEach(() => {
  buffers.length = 0;
  addresses.length = 0;
});

test('describes the camera to HomeKit', () => {
  const accessory = newCamera();
  configure(accessory);

  expect(information(accessory).values).toEqual({ Manufacturer: 'Imou', Model: 'Camera', SerialNumber: 'ABC1234567' });
  expect(accessory.controller).toBeInstanceOf(FakeCameraController);
});

test('shows the model saved from the last run', () => {
  const accessory = newCamera({ model: 'IPC-A42P' });
  configure(accessory);

  expect(information(accessory).values.Model).toBe('IPC-A42P');
});

test('remembers where the camera was found, and its model', () => {
  const accessory = newCamera({ ip: '10.0.0.1' });
  configure(accessory);
  expect(addresses[0].known).toBe('10.0.0.1');

  addresses[0].onFound({ ip: '10.0.0.2', model: 'IPC-F42' });
  expect(accessory.context).toEqual({ ip: '10.0.0.2', model: 'IPC-F42' });
  expect(information(accessory).updates).toContainEqual(['Model', 'IPC-F42']);
});

test('keeps a plug-in camera connected, but not a battery one', () => {
  configure(newCamera());
  expect(buffers).toHaveLength(1);
  expect(buffers[0].start).toHaveBeenCalled();

  buffers.length = 0;
  configure(newCamera(), { batteryPowered: true });
  expect(buffers).toHaveLength(0);
});

test('closes the connection when stopped', () => {
  const ipCamera = configure(newCamera());
  ipCamera.stop();
  expect(buffers[0].close).toHaveBeenCalled();
});

describe('motion', () => {
  test('tells HomeKit about motion in front of its own lens', () => {
    const accessory = newCamera();
    const platform = makeFakePlatform();
    const listen = jest.fn();
    platform.getMotionEvents.mockReturnValue({ listen });
    configure(accessory, { lens: 2 }, platform);

    const [lens, onChange] = listen.mock.calls[0];
    expect(lens).toBe(2);
    onChange(true);
    onChange(false);
    const sensor = accessory.getService('MotionSensor')!;
    expect(sensor.updates).toEqual([['MotionDetected', true], ['MotionDetected', false]]);
    expect(sensor.values.Name).toMatch(/. Motion$/);
    expect((accessory.controller as FakeCameraController).options).toMatchObject({ sensors: { motion: sensor } });
  });

  test('is left out for a battery camera, even if it had it before', () => {
    const accessory = newCamera();
    accessory.addService('MotionSensor');
    const platform = makeFakePlatform();
    configure(accessory, { batteryPowered: true }, platform);

    expect(accessory.getService('MotionSensor')).toBeUndefined();
    expect(platform.getMotionEvents).not.toHaveBeenCalled();
  });
});

test.each([
  ['records when it is turned on', true, {}, true],
  ['doesn\'t record unless asked to', undefined, {}, false],
  ['doesn\'t record a battery camera', true, { batteryPowered: true }, false],
])('%s', (_name, enableHksv, settings, records) => {
  const accessory = newCamera();
  const platform = makeFakePlatform();
  platform.config.enableHksv = enableHksv;
  configure(accessory, settings, platform);
  const { recording } = (accessory.controller as FakeCameraController).options as { recording?: object };
  expect(Boolean(recording)).toBe(records);
});
