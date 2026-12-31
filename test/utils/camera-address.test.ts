import type { Camera, CameraConfig } from '../../src/types/config.js';
import { CameraAddress } from '../../src/utils/camera-address.js';
import { getRtspUrl } from '../../src/utils/rtsp-url.js';

const cameraOf = (config: CameraConfig & { name: string }): Camera => ({
  name: config.name, serial: config.serial, username: config.username, code: config.code,
  ip: config.ip, batteryPowered: false, urlAt: (ip) => getRtspUrl(config, ip),
});

describe('CameraAddress', () => {
  const camera = { name: 'Garage', serial: 'ABC1234567', username: 'admin', code: 'x' };
  const log = { info: jest.fn(), debug: jest.fn() };
  const create = (find: () => Promise<unknown>, known?: string, config: object = {}) => {
    const onFound = jest.fn();
    return { onFound, address: new CameraAddress(cameraOf({ ...camera, ...config }), { find } as never, log as never, known, onFound) };
  };

  it('searches once, and again after a failed connection', async () => {
    const find = jest.fn()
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
    const find = jest.fn();
    expect(await create(find, undefined, { ip: '10.0.0.9' }).address.getUrl()).toContain('@10.0.0.9:554');
    expect(find).not.toHaveBeenCalled();
  });
});
