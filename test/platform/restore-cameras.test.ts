const cameras: { name: string; lens?: number; urlAt: (ip: string) => string }[] = [];
jest.mock('../../src/accessories/ip-camera.js', () => ({
  IPCamera: class {
    constructor(_platform: unknown, _accessory: unknown, camera: (typeof cameras)[number]) {
      cameras.push(camera);
    }

    stop() {}
  },
}));
jest.mock('../../src/utils/ffmpeg.js', () => ({ checkFfmpegAvailability: jest.fn(async () => undefined) }));

import { ImouPlatform } from '../../src/platform.js';
import type { FoundCamera } from '../../src/utils/discovery.js';

const serialOf = (name: string) => `SERIAL${name.toUpperCase()}`;
const camera = (name: string, other: object = {}) => ({ deviceName: name, serial: serialOf(name), username: 'admin', code: 'L2AB34CD', ...other });

const notFound = async (): Promise<FoundCamera> => {
  throw new Error('not found');
};

type Cached = string | { displayName: string; UUID: string };

function launch(config: object, cachedNames: Cached[] = [], find: () => Promise<FoundCamera> = notFound) {
  const handlers: Record<string, () => void> = {};
  const log = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
  const api = {
    on: (event: string, handler: () => void) => {
      handlers[event] = handler;
    },
    hap: { Service: {}, Characteristic: {}, uuid: { generate: (id: string) => id }, Categories: { IP_CAMERA: 17 } },
    platformAccessory: class {
      constructor(public displayName: string, public UUID: string) {}
    },
    registerPlatformAccessories: jest.fn(),
    unregisterPlatformAccessories: jest.fn(),
  };
  const platform = new ImouPlatform(log as never, config as never, api as never);
  Object.assign(platform.discovery, { find });
  cachedNames.forEach((name) => platform.configureAccessory(
    (typeof name === 'string' ? { displayName: name, UUID: `imou:${serialOf(name)}:1` } : name) as never,
  ));
  handlers.didFinishLaunching();
  return { log, api };
}

describe('ImouPlatform', () => {
  beforeEach(() => {
    cameras.length = 0;
  });

  it('adds new cameras and reuses known ones', () => {
    const { api } = launch({ cameras: [camera('Garage'), camera('Door')] }, ['Garage']);
    expect(cameras.map(({ name }) => name)).toEqual(['Garage', 'Door']);
    expect(api.registerPlatformAccessories).toHaveBeenCalledTimes(1);
    expect(api.unregisterPlatformAccessories).not.toHaveBeenCalled();
  });

  it('removes cameras that are no longer in the settings', () => {
    const { api } = launch({ cameras: [camera('Garage')] }, ['Garage', 'Old']);
    expect(api.unregisterPlatformAccessories.mock.calls[0][2]).toMatchObject([{ displayName: 'Old' }]);
  });

  it('keeps a camera in Home when its settings have a mistake', () => {
    const { api, log } = launch({ cameras: [camera('Garage', { code: '' })] }, ['Garage']);
    expect(cameras).toEqual([]);
    expect(log.error).toHaveBeenCalledWith('Camera Garage skipped: missing safety code');
    expect(api.unregisterPlatformAccessories).not.toHaveBeenCalled();
  });

  it('removes nothing while a camera has no serial number', () => {
    const { api } = launch({ cameras: [camera('Garage', { serial: '' }), camera('Door')] }, ['Garage', 'Door']);
    expect(cameras.map(({ name }) => name)).toEqual(['Door']);
    expect(api.unregisterPlatformAccessories).not.toHaveBeenCalled();
  });

  it('keeps a camera that was renamed', () => {
    const { api } = launch({ cameras: [camera('Entrance', { serial: serialOf('Door') })] }, ['Door']);
    expect(api.registerPlatformAccessories).not.toHaveBeenCalled();
    expect(api.unregisterPlatformAccessories).not.toHaveBeenCalled();
  });

  it('skips a repeated camera', () => {
    const { log } = launch({ cameras: [camera('Garage'), camera('Garage')] });
    expect(cameras).toHaveLength(1);
    expect(log.error).toHaveBeenCalledWith('Camera Garage skipped: another one has the same serial number');
  });

  it('names a new camera after its model when it has no name', async () => {
    const find = jest.fn(async () => ({ serial: serialOf('Garage'), ip: '10.0.0.2', model: 'IPC-F42' }));
    const { api } = launch({ cameras: [camera('Garage', { deviceName: '' })] }, [], find);
    await new Promise(process.nextTick);
    expect(cameras.map(({ name }) => name)).toEqual(['Imou IPC-F42']);
    expect(api.registerPlatformAccessories.mock.calls[0][2]).toMatchObject([{ displayName: 'Imou IPC-F42' }]);
  });

  it('names it after its serial number if it can\'t be found', async () => {
    launch({ cameras: [camera('Garage', { deviceName: undefined })] });
    await new Promise(process.nextTick);
    expect(cameras.map(({ name }) => name)).toEqual([`Imou ${serialOf('Garage')}`]);
  });

  it('keeps the name of a known camera that has none in the settings', () => {
    launch({ cameras: [camera('Garage', { deviceName: '' })] }, ['Garage']);
    expect(cameras.map(({ name }) => name)).toEqual(['Garage']);
  });

  it('adds each lens of a dual camera', () => {
    const { api } = launch({ cameras: [camera('Garage', { dualCamera: true })] });
    expect(cameras.map(({ name }) => name)).toEqual(['Garage - Camera 1', 'Garage - Camera 2']);
    expect(cameras.map(({ urlAt }) => urlAt('10.0.0.2'))).toEqual([
      expect.stringContaining('channel=1&'),
      expect.stringContaining('channel=2&'),
    ]);
    expect(api.registerPlatformAccessories.mock.calls.map((call) => call[2][0].UUID))
      .toEqual([`imou:${serialOf('Garage')}:1`, `imou:${serialOf('Garage')}:2`]);
  });

  it('keeps the first lens in Home when a camera becomes dual', () => {
    const { api } = launch({ cameras: [camera('Garage', { dualCamera: true })] }, ['Garage']);
    expect(cameras.map(({ name }) => name)).toEqual(['Garage - Camera 1', 'Garage - Camera 2']);
    expect(api.registerPlatformAccessories).toHaveBeenCalledTimes(1);
    expect(api.unregisterPlatformAccessories).not.toHaveBeenCalled();
  });

  it('removes the second lens when a camera is no longer dual', () => {
    const secondLens = { displayName: 'Garage - Camera 2', UUID: `imou:${serialOf('Garage')}:2` };
    const { api } = launch({ cameras: [camera('Garage')] }, ['Garage', secondLens]);
    expect(cameras.map(({ name }) => name)).toEqual(['Garage']);
    expect(api.unregisterPlatformAccessories.mock.calls[0][2]).toMatchObject([{ displayName: 'Garage - Camera 2' }]);
  });

  it('names each lens after the model when it has no name', async () => {
    const find = jest.fn(async () => ({ serial: serialOf('Garage'), ip: '10.0.0.2', model: 'IPC-S7X' }));
    launch({ cameras: [camera('Garage', { deviceName: '', dualCamera: true })] }, [], find);
    await new Promise(process.nextTick);
    expect(cameras.map(({ name }) => name)).toEqual(['Imou IPC-S7X - Camera 1', 'Imou IPC-S7X - Camera 2']);
  });

  it.each([[{}], [{ cameras: null }], [{ cameras: [null] }]])('survives %j', (config) => {
    expect(() => launch(config)).not.toThrow();
  });
});
