import { createHash, randomBytes } from 'crypto';
import { request } from 'http';
import { setTimeout as sleep } from 'timers/promises';
import type { Logging } from 'homebridge';

export interface Credentials {
  username: string;
  code: string;
}

/** One change that the camera reports. */
export interface CameraEvent {
  topic: string;
  /** What the event is about, such as which lens. */
  source: string;
  /** Unset if the camera doesn't say which lens. */
  lens?: number;
  active: boolean;
}

const PORT = 80;
const REQUEST_TIMEOUT_MS = 20_000;
// The camera holds each request until something happens, or for this long.
const PULL_SECONDS = 10;
// Subscriptions expire, so each one is replaced well before that.
const SUBSCRIPTION_MINUTES = 10;
const RENEW_AFTER_MS = 8 * 60_000;
const MIN_RETRY_MS = 10_000;
const MAX_RETRY_MS = 5 * 60_000;
const MAX_RESPONSE_BYTES = 256 * 1024;
// Events are about 1 KB. Searching a very long one could keep Homebridge busy for seconds.
const MAX_EVENT_LENGTH = 8 * 1024;

const EVENTS = 'http://www.onvif.org/ver10/events/wsdl';
const WSS = 'http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss';

/** The camera rejected the username or safety code. Trying again could lock the account. */
export class RejectedError extends Error {}

/** ONVIF's login: a hash that is only valid for a moment, so it needs the camera's own time. */
export function buildSecurity({ username, code }: Credentials, now: Date, nonce = randomBytes(16)): string {
  const created = now.toISOString();
  const digest = createHash('sha1').update(nonce).update(created + code).digest('base64');
  const name = username.replace(/[<&]/g, (char) => char === '<' ? '&lt;' : '&amp;');
  return `<Security s:mustUnderstand="1" xmlns="${WSS}-wssecurity-secext-1.0.xsd"><UsernameToken>` +
    `<Username>${name}</Username>` +
    `<Password Type="${WSS}-username-token-profile-1.0#PasswordDigest">${digest}</Password>` +
    `<Nonce EncodingType="${WSS}-soap-message-security-1.0#Base64Binary">${nonce.toString('base64')}</Nonce>` +
    `<Created xmlns="${WSS}-wssecurity-utility-1.0.xsd">${created}</Created></UsernameToken></Security>`;
}

/** Reads the camera's clock. Returns null if it doesn't say. */
export function parseTime(xml: string): Date | null {
  const utc = xml.split('UTCDateTime>', 2)[1]?.slice(0, 1000) ?? '';
  const read = (name: string) => Number(new RegExp(`${name}>(\\d+)<`).exec(utc)?.[1] ?? NaN);
  const time = Date.UTC(read('Year'), read('Month') - 1, read('Day'), read('Hour'), read('Minute'), read('Second'));
  return Number.isNaN(time) ? null : new Date(time);
}

/** Cameras number their second lens 1 (00001) or 100 (VideoSource100). */
const toLens = (source: number) => (source < 100 ? source : Math.floor(source / 100)) + 1;

/** Reads the events in a camera's answer that say whether something is happening. */
export function parseEvents(xml: string): CameraEvent[] {
  // Split rather than matched from start to end, which takes far too long if the ends are missing.
  const messages = xml.split(/<[\w-]{1,40}:NotificationMessage\b/).slice(1)
    .map((message) => message.split(':NotificationMessage>', 1)[0])
    .filter((message) => message.length <= MAX_EVENT_LENGTH);
  return messages.flatMap((message) => {
    const topic = /<[\w-]+:Topic\b[^<>]*>\s*([^<\s]+)/.exec(message)?.[1];
    const itemsIn = (section: string) => {
      const text = new RegExp(`<[\\w-]+:${section}>([\\s\\S]*?)</[\\w-]+:${section}>`).exec(message)?.[1] ?? '';
      return (text.match(/<[\w-]+:SimpleItem\b[^<>]*>/g) ?? []).map((item) => ({
        name: /\bName="([^"]*)"/.exec(item)?.[1] ?? '',
        value: /\bValue="([^"]*)"/.exec(item)?.[1] ?? '',
      }));
    };
    const state = itemsIn('Data').find(({ value }) => /^(true|false|0|1)$/i.test(value));
    if (!topic || !state) {
      return [];
    }
    const sources = itemsIn('Source');
    // Lenses are counted from zero, with names such as "00001" or "VideoSource001".
    const lens = /(\d+)$/.exec(sources.find(({ name }) => /^(VideoSource|Source|Channel)/i.test(name))?.value ?? '')?.[1];
    return [{
      topic,
      source: sources.map(({ name, value }) => `${name}=${value}`).join(','),
      lens: lens === undefined ? undefined : toLens(Number(lens)),
      active: /^(true|1)$/i.test(state.value),
    }];
  });
}

const isMotion = ({ topic }: CameraEvent) => /motion/i.test(topic);

type Listener = { lens: number; active: boolean; onChange: (active: boolean) => void };

/** Follows a camera's motion alerts over ONVIF, on the local network. Shared by the lenses of a dual camera. */
export class MotionEvents {
  private readonly listeners: Listener[] = [];
  /** The alerts going on now. A camera can report the same motion in more than one way. */
  private readonly ongoing = new Map<string, CameraEvent>();
  /** The lenses the camera reports on. It lists them all when subscribing, but some dual cameras only name the first. */
  private readonly reported = new Set<number>();
  private readonly stopping = new AbortController();
  private started = false;
  private clockOffset = 0;
  private retryMs = MIN_RETRY_MS;
  private failing = false;
  private connected = false;

  constructor(
    private readonly name: string,
    private readonly credentials: Credentials,
    private readonly getIp: () => Promise<string>,
    private readonly onUnreachable: () => void,
    private readonly log: Logging,
    private readonly port = PORT,
  ) {}

  /** Calls back when motion starts and stops in front of a lens. */
  listen(lens: number, onChange: (active: boolean) => void): void {
    this.listeners.push({ lens, active: false, onChange });
    if (!this.started) {
      this.started = true;
      void this.run();
    }
  }

  stop(): void {
    this.stopping.abort();
  }

  private get stopped(): boolean {
    return this.stopping.signal.aborted;
  }

  private async run(): Promise<void> {
    while (!this.stopped) {
      try {
        await this.follow();
      } catch (error) {
        if (this.stopped) {
          return;
        }
        // Motion that was going on may have ended without us hearing about it.
        this.ongoing.clear();
        this.update();
        const reason = (error as Error).message;
        if (error instanceof RejectedError) {
          this.log.error(`${this.name}: the camera rejected the safety code, so there are no motion alerts. ` +
            'Check it in the plugin settings and restart Homebridge');
          return;
        }
        if (this.failing) {
          this.log.debug(`${this.name}: still no motion alerts: ${reason}`);
        } else {
          this.log.warn(`${this.name}: can't receive motion alerts, will keep trying: ${reason}`);
        }
        this.failing = true;
        this.connected = false;
        this.onUnreachable();
        await sleep(this.retryMs, undefined, { signal: this.stopping.signal }).catch(() => undefined);
        this.retryMs = Math.min(this.retryMs * 2, MAX_RETRY_MS);
      }
    }
  }

  /** Receives alerts through one subscription, until it's time for a new one. */
  private async follow(): Promise<void> {
    const ip = await this.getIp();
    const time = parseTime(await this.send(ip, '/onvif/device_service',
      '<GetSystemDateAndTime xmlns="http://www.onvif.org/ver10/device/wsdl"/>'));
    this.clockOffset = time ? time.getTime() - Date.now() : 0;

    const answer = await this.send(ip, '/onvif/event_service',
      `<CreatePullPointSubscription xmlns="${EVENTS}"><InitialTerminationTime>PT${SUBSCRIPTION_MINUTES}M</InitialTerminationTime>` +
      '</CreatePullPointSubscription>', `${EVENTS}/EventPortType/CreatePullPointSubscriptionRequest`);
    const address = /<[\w-]+:Address\b[^<>]*>\s*([^<\s]+)/.exec(answer)?.[1].replace(/&amp;/g, '&');
    if (!address) {
      throw new Error('the camera didn\'t accept the subscription');
    }
    // Only the path is used: the login must never go to another device.
    const { pathname, search } = new URL(address, `http://${ip}`);
    const path = pathname + search;

    try {
      const renewAt = Date.now() + RENEW_AFTER_MS;
      while (!this.stopped && Date.now() < renewAt) {
        const xml = await this.send(ip, path,
          `<PullMessages xmlns="${EVENTS}"><Timeout>PT${PULL_SECONDS}S</Timeout><MessageLimit>50</MessageLimit></PullMessages>`,
          `${EVENTS}/PullPointSubscription/PullMessagesRequest`, address);
        if (!this.connected) {
          this.log.info(`${this.name}: receiving motion alerts`);
          this.connected = true;
        }
        this.failing = false;
        this.retryMs = MIN_RETRY_MS;
        this.receive(parseEvents(xml));
      }
    } finally {
      // Cameras only allow a few subscriptions at a time.
      await this.send(ip, path, '<Unsubscribe xmlns="http://docs.oasis-open.org/wsn/b-2"/>',
        'http://docs.oasis-open.org/wsn/bw-2/SubscriptionManager/UnsubscribeRequest', address, 2_000).catch(() => undefined);
    }
  }

  private receive(events: CameraEvent[]): void {
    events.forEach(({ topic, source, active }) => this.log.debug(`${this.name}: event ${topic} [${source}] ${active ? 'on' : 'off'}`));
    const motion = events.filter(isMotion);
    // Before anything else, so the first lens's motion isn't taken for the second's.
    motion.forEach(({ lens }) => lens !== undefined && this.reported.add(lens));
    for (const event of motion) {
      const key = `${event.topic} ${event.source}`;
      if (event.active) {
        this.ongoing.set(key, event);
      } else {
        this.ongoing.delete(key);
      }
      this.update();
    }
  }

  private update(): void {
    const events = [...this.ongoing.values()];
    for (const listener of this.listeners) {
      // A lens the camera never names gets all of its motion, rather than none.
      const unnamed = !this.reported.has(listener.lens);
      const active = events.some(({ lens }) => unnamed || lens === undefined || lens === listener.lens);
      if (active !== listener.active) {
        listener.active = active;
        listener.onChange(active);
      }
    }
  }

  /** Sends a request to the camera. Only those with an action need the login. */
  private send(ip: string, path: string, body: string, action?: string, to?: string, timeout = REQUEST_TIMEOUT_MS): Promise<string> {
    const url = to ?? `http://${ip}${path}`;
    const header = action
      ? `<a:Action s:mustUnderstand="1">${action}</a:Action><a:To s:mustUnderstand="1">${url.replace(/&/g, '&amp;')}</a:To>` +
        buildSecurity(this.credentials, new Date(Date.now() + this.clockOffset))
      : '';
    const xml = '<?xml version="1.0" encoding="utf-8"?><s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope" ' +
      `xmlns:a="http://www.w3.org/2005/08/addressing"><s:Header>${header}</s:Header><s:Body>${body}</s:Body></s:Envelope>`;
    return new Promise((resolve, reject) => {
      const req = request({
        host: ip, port: this.port, path, method: 'POST', agent: false,
        // Unsubscribing is the last thing done, after stopping.
        signal: body.startsWith('<Unsubscribe') ? undefined : this.stopping.signal,
        headers: { 'Content-Type': 'application/soap+xml; charset=utf-8', 'Content-Length': Buffer.byteLength(xml) },
      }, (response) => {
        let text = '';
        response.setEncoding('utf8');
        response.on('data', (chunk: string) => {
          text += chunk;
          if (text.length > MAX_RESPONSE_BYTES) {
            req.destroy(new Error('the camera\'s answer is too long'));
          }
        });
        response.on('error', reject);
        response.on('end', () => {
          if (response.statusCode === 200) {
            resolve(text);
          } else if (response.statusCode === 401 || /NotAuthorized|FailedAuthentication/i.test(text)) {
            reject(new RejectedError('the camera rejected the safety code'));
          } else {
            reject(new Error(`the camera answered with error ${response.statusCode}. Turn on ONVIF in the Imou Life app, if your model has it`));
          }
        });
      });
      const timer = setTimeout(() => req.destroy(new Error('the camera didn\'t answer in time')), timeout);
      req.on('close', () => clearTimeout(timer));
      req.on('error', reject);
      req.end(xml);
    });
  }
}
