import { buildSearch, parseAnswer } from '../../src/utils/discovery.js';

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
