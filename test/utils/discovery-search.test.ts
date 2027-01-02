import { EventEmitter } from 'events';

const sockets: EventEmitter[] = [];
jest.mock('os', () => ({
  ...jest.requireActual('os'),
  networkInterfaces: () => ({ en0: [{ family: 'IPv4', internal: false, address: '10.0.0.1' }] }),
}));
jest.mock('dgram', () => ({
  createSocket: () => {
    const socket = Object.assign(new EventEmitter(), {
      bind: (_port: number, _address: string, done: () => void) => done(),
      setBroadcast: jest.fn(), setMulticastInterface: jest.fn(), send: jest.fn(), close: jest.fn(),
    });
    sockets.push(socket);
    return socket;
  },
}));

import { Discovery } from '../../src/utils/discovery.js';

const SERIAL = 'ABC1234567';
const REAL = '10.0.0.2';
const OTHER = '10.0.0.66';
const answerFrom = (address: string, SerialNo = SERIAL) =>
  sockets.at(-1)!.emit('message', Buffer.from(JSON.stringify({ params: { deviceInfo: { SerialNo } } })), { address });

describe('Discovery', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  // Returned in an array, so waiting for the search to start doesn't wait for it to end.
  async function start(knownIp?: string) {
    const discovery = new Discovery();
    const result = discovery.find(SERIAL, knownIp).then(({ ip }) => ip, (error: Error) => error.message);
    await jest.advanceTimersByTimeAsync(0);
    return [result] as const;
  }

  test('uses the first answer for a camera that has never been found', async () => {
    const [result] = await start();
    answerFrom(REAL);
    answerFrom(OTHER);
    expect(await result).toBe(REAL);
  });

  test('stays with the camera when another device claims its serial number first', async () => {
    const [result] = await start(REAL);
    answerFrom(OTHER);
    await jest.advanceTimersByTimeAsync(1_000);
    answerFrom(REAL);
    expect(await result).toBe(REAL);
  });

  test('accepts a new address once the last one has stopped answering', async () => {
    const [result] = await start(REAL);
    answerFrom(OTHER);
    await jest.advanceTimersByTimeAsync(1_500);
    expect(await result).toBe(OTHER);
  });

  test('accepts a new address that only answers at the very end', async () => {
    const [result] = await start(REAL);
    await jest.advanceTimersByTimeAsync(3_900);
    answerFrom(OTHER);
    await jest.advanceTimersByTimeAsync(100);
    expect(await result).toBe(OTHER);
  });

  test('says which other cameras answered when it finds none', async () => {
    const [result] = await start();
    answerFrom(OTHER, 'XYZ7654321');
    await jest.advanceTimersByTimeAsync(4_000);
    expect(await result).toContain('XYZ7654321');
  });
});
