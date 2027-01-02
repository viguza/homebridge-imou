import { createHash } from 'crypto';
import { createServer, type Server } from 'http';
import type { AddressInfo } from 'net';
import { MotionEvents, parseEvents, parseTime } from '../../src/utils/motion-events.js';

const message = (topic: string, source: string, data: string) => `<wsnt:NotificationMessage><wsnt:Topic Dialect="x">${topic}</wsnt:Topic>` +
  `<wsnt:Message><tt:Message PropertyOperation="Changed"><tt:Source>${source}</tt:Source><tt:Data>${data}</tt:Data></tt:Message></wsnt:Message>` +
  '</wsnt:NotificationMessage>';
const motion = (token: string, active: boolean) => message('tns1:VideoSource/MotionAlarm',
  `<tt:SimpleItem Name="Source" Value="${token}"/>`, `<tt:SimpleItem Name="State" Value="${active}"/>`);
const TIME = '<tt:UTCDateTime><tt:Time><tt:Hour>1</tt:Hour><tt:Minute>2</tt:Minute><tt:Second>3</tt:Second></tt:Time>' +
  '<tt:Date><tt:Year>2020</tt:Year><tt:Month>5</tt:Month><tt:Day>6</tt:Day></tt:Date></tt:UTCDateTime>';

test('reads the camera\'s clock', () => {
  expect(parseTime(TIME)).toEqual(new Date('2020-05-06T01:02:03Z'));
  expect(parseTime('<nothing/>')).toBeNull();
});

test('reads events, and ignores those without a state', () => {
  const xml = motion('00001', true) + motion('VideoSource000', true) + motion('VideoSource100', true) +
    message('tns1:Other', '', '<tt:SimpleItem Name="Text" Value="hello"/>') +
    message('tns1:RuleEngine/CellMotionDetector/Motion', '<tt:SimpleItem Name="Rule" Value="R1"/>', '<tt:SimpleItem Name="IsMotion" Value="0"/>');
  expect(parseEvents(xml)).toEqual([
    { topic: 'tns1:VideoSource/MotionAlarm', source: 'Source=00001', lens: 2, active: true },
    { topic: 'tns1:VideoSource/MotionAlarm', source: 'Source=VideoSource000', lens: 1, active: true },
    { topic: 'tns1:VideoSource/MotionAlarm', source: 'Source=VideoSource100', lens: 2, active: true },
    { topic: 'tns1:RuleEngine/CellMotionDetector/Motion', source: 'Rule=R1', lens: undefined, active: false },
  ]);
  expect(parseEvents('not xml')).toEqual([]);
});

test.each([
  '<a:NotificationMessage>', '<a:NotificationMessage', '<a:NotificationMessage><a:Topic ', '<a:Topic ',
  '<a:Data>', '<a:SimpleItem ', 'UTCDateTime>', 'UTCDateTime>Year>', '<',
])('a malformed answer made of %s is read quickly', (part) => {
  const xml = '<a:NotificationMessage>' + part.repeat(256 * 1024 / part.length);
  const startedAt = performance.now();
  parseEvents(xml);
  parseTime(xml);
  expect(performance.now() - startedAt).toBeLessThan(1_000);
});

describe('MotionEvents', () => {
  const CODE = 'SECRET';
  let server: Server;
  let events: MotionEvents;
  let pulls: string[];
  let requests: string[];
  const log = { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() };
  const onUnreachable = jest.fn();

  beforeEach(async () => {
    jest.clearAllMocks();
    pulls = [];
    requests = [];
    server = createServer((request, response) => {
      let body = '';
      request.on('data', (chunk) => body += chunk);
      request.on('end', () => {
        requests.push(/<s:Body><(\w+)/.exec(body)![1]);
        if (body.includes('GetSystemDateAndTime')) {
          response.end(TIME);
          return;
        }
        const read = (name: string) => new RegExp(`<${name}\\b[^>]*>([^<]*)`).exec(body)![1];
        const created = read('Created');
        const digest = createHash('sha1').update(Buffer.from(read('Nonce'), 'base64')).update(created + CODE).digest('base64');
        // Real cameras reject a login that isn't from their present.
        if (digest !== read('Password') || !created.startsWith('2020-05-06T01:02')) {
          response.writeHead(400).end('<s:Value>ter:NotAuthorized</s:Value>');
        } else if (body.includes('CreatePullPointSubscription')) {
          response.end('<wsa5:Address>http://203.0.113.9/onvif/sub?id=1&amp;x=2</wsa5:Address>');
        } else if (request.url !== '/onvif/sub?id=1&x=2') {
          response.writeHead(404).end();
        } else if (pulls.length) {
          response.end(pulls.shift());
        } else if (body.includes('Unsubscribe')) {
          response.end();
        }
        // Otherwise nothing happens yet, and the camera holds the request.
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  });

  afterEach(async () => {
    events.stop();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  const create = (code = CODE) => {
    events = new MotionEvents('Garage', { username: 'admin', code }, async () => '127.0.0.1', onUnreachable, log as never,
      (server.address() as AddressInfo).port);
    return events;
  };
  const until = async (check: () => boolean) => {
    for (let i = 0; i < 200 && !check(); i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(check()).toBe(true);
  };

  it('tells each lens about its own motion', async () => {
    pulls = [motion('00000', false) + motion('00001', false), motion('00001', true), motion('00001', false) + motion('00000', true)];
    const seen: string[] = [];
    create().listen(1, (active) => seen.push(`1 ${active}`));
    events.listen(2, (active) => seen.push(`2 ${active}`));
    await until(() => seen.length === 3);
    expect(seen).toEqual(['2 true', '2 false', '1 true']);
    expect(requests.filter((name) => name === 'CreatePullPointSubscription')).toHaveLength(1);
  });

  it('tells every lens when the camera doesn\'t say which one', async () => {
    pulls = [message('tns1:RuleEngine/CellMotionDetector/Motion', '', '<tt:SimpleItem Name="IsMotion" Value="true"/>')];
    const seen: string[] = [];
    create().listen(1, () => seen.push('1'));
    events.listen(2, () => seen.push('2'));
    await until(() => seen.length === 2);
  });

  it('tells every lens when the camera only ever names the first', async () => {
    pulls = [motion('VideoSource000', false), motion('VideoSource000', true), motion('VideoSource000', false)];
    const seen: string[] = [];
    create().listen(1, (active) => seen.push(`1 ${active}`));
    events.listen(2, (active) => seen.push(`2 ${active}`));
    await until(() => seen.length === 4);
    expect(seen).toEqual(['1 true', '2 true', '1 false', '2 false']);
  });

  it('ends the motion and looks for the camera again when the connection fails', async () => {
    pulls = [motion('00000', true)];
    const seen: boolean[] = [];
    create().listen(1, (active) => seen.push(active));
    // The next request has to be there to be cut off.
    await until(() => requests.filter((name) => name === 'PullMessages').length === 2);
    server.closeAllConnections();
    await until(() => seen.length === 2);
    expect(seen).toEqual([true, false]);
    expect(onUnreachable).toHaveBeenCalled();
    expect(log.warn).toHaveBeenCalledTimes(1);
  });

  it('tries a rejected safety code only once', async () => {
    create('WRONG').listen(1, jest.fn());
    await until(() => log.error.mock.calls.length === 1);
    expect(log.error.mock.calls[0][0]).toContain('rejected the safety code');
    expect(requests).toEqual(['GetSystemDateAndTime', 'CreatePullPointSubscription']);
  });

  it('closes its subscription when stopped', async () => {
    create().listen(1, jest.fn());
    await until(() => requests.includes('PullMessages'));
    events.stop();
    await until(() => requests.includes('Unsubscribe'));
    expect(log.warn).not.toHaveBeenCalled();
  });
});
