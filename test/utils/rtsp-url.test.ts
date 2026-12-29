import { getRtspUrl } from '../../src/utils/rtsp-url.js';

const base = { serial: 'ABC1234567890XY', username: 'admin', code: 'L2AB34CD' };
const urlOf = (config: object) => getRtspUrl({ ...base, ...config }, '192.168.1.50');

describe('getRtspUrl', () => {
  test('fills in the defaults', () => {
    expect(urlOf({})).toBe('rtsp://admin:L2AB34CD@192.168.1.50:554/cam/realmonitor?channel=1&subtype=0');
  });

  test('uses the lens of a dual camera', () => {
    expect(getRtspUrl(base, '192.168.1.50', 2)).toBe('rtsp://admin:L2AB34CD@192.168.1.50:554/cam/realmonitor?channel=2&subtype=0');
  });

  test('uses the username', () => {
    expect(urlOf({ username: 'me' })).toBe('rtsp://me:L2AB34CD@192.168.1.50:554/cam/realmonitor?channel=1&subtype=0');
  });

  test('escapes characters that would break the URL', () => {
    expect(urlOf({ code: 'a/b@c:d#' })).toContain('admin:a%2Fb%40c%3Ad%23@192.168.1.50');
  });

  test('ignores stray spaces and settings left empty', () => {
    expect(urlOf({ code: 'L2AB34CD ', username: '' })).toEqual(urlOf({}));
  });
});
