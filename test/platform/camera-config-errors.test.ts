// The camera accessory opens connections to the camera, which these tests don't need.
jest.mock('../../src/accessories/ip-camera.js', () => ({ IPCamera: class {} }));

import type { API, Logging } from 'homebridge';
import { ImouPlatform } from '../../src/platform.js';
import { CameraConfig, ImouConfig } from '../../src/types/config.js';

function buildPlatform(): ImouPlatform {
  const log = { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() } as unknown as Logging;
  const api = {
    hap: { Service: {}, Characteristic: {} },
    on: jest.fn(),
  } as unknown as API;
  const config = { name: 'Imou' } as unknown as ImouConfig;

  return new ImouPlatform(log, config, api);
}

const base: CameraConfig = { deviceName: 'Garage', serial: 'ABC1234567890XY', username: 'admin', code: 'L2AB34CD' };

describe('cameraConfigErrors', () => {
  const platform = buildPlatform();

  test('returns no error for a complete camera', () => {
    expect(platform.cameraConfigErrors(base)).toBe('');
  });

  test('says everything that is missing', () => {
    expect(platform.cameraConfigErrors({ code: ' ' } as CameraConfig)).toBe('missing serial number, safety code');
  });

  test.each([
    [{ serial: 'ABC-123/45' }, 'serial number'],
    [{ ip: 'rtsp://192.168.1.50' }, 'IP address'],
    [{ ip: '192.168.1.50:554' }, 'IP address'],
  ])('rejects %j', (wrong, message) => {
    expect(platform.cameraConfigErrors({ ...base, ...wrong })).toContain(message);
  });
});

describe('readCamera', () => {
  const platform = buildPlatform();

  test('fills in the defaults', () => {
    expect(platform.readCamera(base)).toMatchObject({ name: 'Garage', serial: 'ABC1234567890XY', batteryPowered: false });
    expect(platform.readCamera(base).ip).toBeUndefined();
  });

  test('uses every setting', () => {
    expect(platform.readCamera({ ...base, batteryPowered: true, ip: '10.0.0.2' })).toMatchObject({ batteryPowered: true, ip: '10.0.0.2' });
    expect(platform.readCamera(base).urlAt('192.168.1.50')).toContain('@192.168.1.50:554/');
  });

  test('leaves the name empty when there is none', () => {
    expect(platform.readCamera({ ...base, deviceName: ' ' }).name).toBe('');
    expect(platform.readCamera({ ...base, deviceName: undefined }).name).toBe('');
  });

  test('ignores stray spaces and settings left empty', () => {
    expect(platform.readCamera({ ...base, serial: ' abc1234 567890xy', ip: '' })).toMatchObject({ serial: base.serial, ip: undefined });
  });
});
