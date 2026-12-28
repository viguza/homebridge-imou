import { beforeEach, describe, expect, it, jest } from '@jest/globals';

const cameras: { name: string }[] = [];
jest.unstable_mockModule('../src/camera.js', () => ({
  ImouCamera: class {
    constructor(_api: unknown, _log: unknown, _accessory: unknown, camera: { name: string }) {
      cameras.push(camera);
    }

    stop() {}
  },
}));
jest.unstable_mockModule('../src/utils/ffmpeg.js', () => ({ checkFfmpegAvailability: async () => undefined }));
const { ImouPlatform } = await import('../src/platform.js');

const camera = (name: string, ip = '192.168.1.50') => ({ name, ip, code: 'L2AB34CD' });

function launch(config: object, cachedNames: string[] = []) {
  const handlers: Record<string, () => void> = {};
  const log = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
  const api = {
    on: (event: string, handler: () => void) => {
      handlers[event] = handler;
    },
    hap: { uuid: { generate: (id: string) => id }, Categories: { IP_CAMERA: 17 } },
    platformAccessory: class {
      constructor(public displayName: string, public UUID: string) {}
    },
    registerPlatformAccessories: jest.fn(),
    unregisterPlatformAccessories: jest.fn(),
  };
  const platform = new ImouPlatform(log as never, config as never, api as never);
  cachedNames.forEach((name) => platform.configureAccessory({ displayName: name, UUID: `imou:${name}` } as never));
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
    const { api, log } = launch({ cameras: [camera('Garage', '')] }, ['Garage']);
    expect(cameras).toEqual([]);
    expect(log.error).toHaveBeenCalledWith('Camera Garage skipped: missing IP address');
    expect(api.unregisterPlatformAccessories).not.toHaveBeenCalled();
  });

  it('skips a repeated name', () => {
    const { log } = launch({ cameras: [camera('Garage'), camera('Garage')] });
    expect(cameras).toHaveLength(1);
    expect(log.error).toHaveBeenCalledTimes(1);
  });

  it.each([[{}], [{ cameras: null }], [{ cameras: [null] }]])('survives %j', (config) => {
    expect(() => launch(config)).not.toThrow();
  });
});
