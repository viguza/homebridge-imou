import { describe, expect, it, jest } from '@jest/globals';
import { readCamera } from '../src/config.js';
import { CameraAddress } from '../src/utils/camera-address.js';
import { buildSearch, parseAnswer } from '../src/utils/discovery.js';

const answer = (deviceInfo: object) =>
  Buffer.concat([Buffer.alloc(32), Buffer.from(`${JSON.stringify({ method: 'client.notifyDevInfo', params: { deviceInfo } })}\n\0`)]);

describe('search', () => {
  it('declares its real length', () => {
    const search = buildSearch();
    expect(search.toString('ascii', 4, 8)).toBe('DHIP');
    expect(search.readUInt32LE(16)).toBe(search.length - 32);
  });

  it('reads an answer', () => {
    expect(parseAnswer(answer({ SerialNo: 'abc1234567', DeviceType: 'IPC-A42P' }), '10.0.0.2'))
      .toEqual({ serial: 'ABC1234567', ip: '10.0.0.2', model: 'IPC-A42P' });
  });

  it.each([
    ['another protocol', Buffer.from('hello')],
    ['our own search', buildSearch()],
    ['an answer without a serial number', answer({})],
    ['a suspicious serial number', answer({ SerialNo: 'a\nfake log line' })],
  ])('ignores %s', (_name, message) => {
    expect(parseAnswer(message, '10.0.0.2')).toBeNull();
  });
});

describe('CameraAddress', () => {
  const camera = { name: 'Garage', serial: 'ABC1234567', code: 'x' };
  const log = { info: jest.fn(), debug: jest.fn() };
  const create = (find: () => Promise<unknown>, known?: string, config: object = {}) => {
    const onFound = jest.fn();
    return { onFound, address: new CameraAddress(readCamera({ ...camera, ...config }), { find } as never, log as never, known, onFound) };
  };

  it('searches once, and again after a failed connection', async () => {
    const find = jest.fn<() => Promise<unknown>>()
      .mockResolvedValueOnce({ serial: camera.serial, ip: '10.0.0.2' })
      .mockResolvedValueOnce({ serial: camera.serial, ip: '10.0.0.3' });
    const { address, onFound } = create(find);
    expect(await address.getUrl()).toContain('@10.0.0.2:554');
    expect(await address.getUrl()).toContain('@10.0.0.2:554');
    address.recheck();
    expect(await address.getUrl()).toContain('@10.0.0.3:554');
    expect(find).toHaveBeenCalledTimes(2);
    expect(onFound).toHaveBeenLastCalledWith(expect.objectContaining({ ip: '10.0.0.3' }));
  });

  it('uses the last address if the camera doesn\'t answer', async () => {
    const find = () => Promise.reject(new Error('no answer'));
    expect(await create(find, '10.0.0.2').address.getUrl()).toContain('@10.0.0.2:554');
    await expect(create(find).address.getUrl()).rejects.toThrow('no answer');
  });

  it('doesn\'t search if the user set the address', async () => {
    const find = jest.fn<() => Promise<unknown>>();
    expect(await create(find, undefined, { ip: '10.0.0.9' }).address.getUrl()).toContain('@10.0.0.9:554');
    expect(find).not.toHaveBeenCalled();
  });
});
