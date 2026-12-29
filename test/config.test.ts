import { describe, expect, it } from '@jest/globals';
import { readCamera } from '../src/config.js';

const base = { name: 'Garage', serial: 'ABC1234567890XY', code: 'L2AB34CD' };
const urlOf = (config: object) => readCamera({ ...base, ...config }).urlAt('192.168.1.50');

describe('readCamera', () => {
  it('fills in the defaults', () => {
    expect(readCamera(base)).toMatchObject({ name: 'Garage', serial: 'ABC1234567890XY', channel: 1, batteryPowered: false });
    expect(readCamera(base).ip).toBeUndefined();
    expect(urlOf({})).toBe('rtsp://admin:L2AB34CD@192.168.1.50:554/cam/realmonitor?channel=1&subtype=0');
  });

  it('uses every setting', () => {
    const settings = { username: 'me', port: 8554, channel: 2, stream: 'sub' as const };
    expect(urlOf(settings)).toBe('rtsp://me:L2AB34CD@192.168.1.50:8554/cam/realmonitor?channel=2&subtype=1');
    expect(readCamera({ ...base, batteryPowered: true, ip: '10.0.0.2' })).toMatchObject({ batteryPowered: true, ip: '10.0.0.2' });
  });

  it('escapes characters that would break the URL', () => {
    expect(urlOf({ code: 'a/b@c:d#' })).toContain('admin:a%2Fb%40c%3Ad%23@192.168.1.50');
  });

  it('ignores stray spaces and settings left empty', () => {
    expect(urlOf({ code: 'L2AB34CD ', username: '', port: undefined })).toEqual(urlOf({}));
    expect(readCamera({ ...base, serial: ' abc1234 567890xy', ip: '' })).toMatchObject({ serial: base.serial, ip: undefined });
  });

  it('says everything that is missing', () => {
    expect(() => readCamera({ name: 'Garage', code: ' ' })).toThrow('missing serial number, safety code');
  });

  it.each([
    [{ serial: 'ABC-123/45' }, 'serial number'],
    [{ ip: 'rtsp://192.168.1.50' }, 'IP address'],
    [{ ip: '192.168.1.50:554' }, 'IP address'],
    [{ port: 70000 }, 'port'],
    [{ channel: 1.5 }, 'channel'],
  ])('rejects %j', (wrong, message) => {
    expect(() => readCamera({ ...base, ...wrong })).toThrow(message);
  });
});
