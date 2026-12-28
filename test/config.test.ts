import { describe, expect, it } from '@jest/globals';
import { readCamera } from '../src/config.js';

const base = { name: 'Garage', ip: '192.168.1.50', code: 'L2AB34CD' };

describe('readCamera', () => {
  it('fills in the defaults', () => {
    expect(readCamera(base)).toEqual({
      name: 'Garage',
      url: 'rtsp://admin:L2AB34CD@192.168.1.50:554/cam/realmonitor?channel=1&subtype=0',
      batteryPowered: false,
    });
  });

  it('uses every setting', () => {
    const camera = readCamera({ ...base, username: 'me', port: 8554, channel: 2, stream: 'sub', batteryPowered: true });
    expect(camera.url).toBe('rtsp://me:L2AB34CD@192.168.1.50:8554/cam/realmonitor?channel=2&subtype=1');
    expect(camera.batteryPowered).toBe(true);
  });

  it('escapes characters that would break the URL', () => {
    expect(readCamera({ ...base, code: 'a/b@c:d#' }).url).toContain('admin:a%2Fb%40c%3Ad%23@192.168.1.50');
  });

  it('ignores stray spaces and settings left empty', () => {
    expect(readCamera({ ...base, ip: ' 192.168.1.50 ', code: 'L2AB34CD ', username: '', port: undefined })).toEqual(readCamera(base));
  });

  it('says everything that is missing', () => {
    expect(() => readCamera({ name: 'Garage', code: ' ' })).toThrow('missing IP address, safety code');
  });

  it.each([
    [{ ip: 'rtsp://192.168.1.50' }, 'IP address'],
    [{ ip: '192.168.1.50:554' }, 'IP address'],
    [{ port: 70000 }, 'port'],
    [{ channel: 1.5 }, 'channel'],
  ])('rejects %j', (wrong, message) => {
    expect(() => readCamera({ ...base, ...wrong })).toThrow(message);
  });
});
