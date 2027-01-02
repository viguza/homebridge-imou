import { createSocket, type Socket } from 'dgram';
import { networkInterfaces } from 'os';

/** A camera that answered a search. */
export interface FoundCamera {
  serial: string;
  ip: string;
  model?: string;
}

// Imou cameras answer the search that Dahua, who makes them, uses in its own tools.
const PORT = 37810;
const ADDRESSES = ['239.255.255.251', '255.255.255.255'];
// Wi-Fi drops this kind of packet often, so the question is repeated.
const ATTEMPTS = 4;
const ATTEMPT_INTERVAL_MS = 1_000;
// How long a camera gets to answer from its last address once another device claims to be it.
// Long enough for the question to be repeated.
const KNOWN_ADDRESS_GRACE_MS = 1_500;

/** The search packet: a 32-byte header, then JSON. */
export function buildSearch(): Buffer {
  const body = Buffer.from(JSON.stringify({ method: 'DHDiscover.search', params: { mac: '', uni: 1 } }));
  const header = Buffer.alloc(32);
  header.writeUInt32LE(header.length, 0);
  header.write('DHIP', 4, 'ascii');
  header.writeUInt32LE(body.length, 16);
  header.writeUInt32LE(body.length, 24);
  return Buffer.concat([header, body]);
}

/** Reads a camera's answer. Returns null for anything else: any device on the network can send one. */
export function parseAnswer(message: Buffer, ip: string): FoundCamera | null {
  try {
    const text = message.toString('utf8');
    const info = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)).params.deviceInfo;
    if (typeof info.SerialNo !== 'string' || !/^\w{6,40}$/.test(info.SerialNo)) {
      return null;
    }
    const model = typeof info.DeviceType === 'string' && /^[\w .()/-]{1,60}$/.test(info.DeviceType) ? info.DeviceType : undefined;
    return { serial: info.SerialNo.toUpperCase(), ip, model };
  } catch {
    return null;
  }
}

/** Opens a socket on each of this computer's networks. */
async function openSockets(): Promise<Socket[]> {
  const addresses = Object.values(networkInterfaces()).flatMap((items) => items ?? [])
    .filter(({ family, internal }) => family === 'IPv4' && !internal)
    .map(({ address }) => address);
  const sockets = await Promise.all(addresses.map((address) => new Promise<Socket | null>((resolve) => {
    const socket = createSocket('udp4');
    socket.on('error', () => resolve(null));
    socket.bind(0, address, () => {
      try {
        socket.setBroadcast(true);
        socket.setMulticastInterface(address);
      } catch {
        // Not every kind of network supports both.
      }
      resolve(socket);
    });
  })));
  return sockets.filter((socket) => socket !== null);
}

interface Waiter {
  knownIp?: string;
  /** An answer from another address than the known one. */
  other?: FoundCamera;
  timer?: NodeJS.Timeout;
  resolve: (camera: FoundCamera | null) => void;
}

/** One search of the network, shared by every camera being looked for at the time. */
class Search {
  /** Every answer, by serial number and then address. */
  readonly found = new Map<string, Map<string, FoundCamera>>();
  private readonly waiting = new Map<string, Set<Waiter>>();
  private sockets: Socket[] = [];
  private timer?: NodeJS.Timeout;
  private finished = false;

  constructor(private readonly onFinish: () => void) {
    openSockets().then((sockets) => {
      this.sockets = sockets;
      sockets.forEach((socket) => socket.on('message', (message, { address }) => this.receive(message, address)));
      this.ask(ATTEMPTS);
    }, () => this.finish());
  }

  waitFor(serial: string, knownIp?: string): Promise<FoundCamera | null> {
    return new Promise((resolve) => {
      const waiter: Waiter = { knownIp, resolve };
      this.waiting.set(serial, (this.waiting.get(serial) ?? new Set()).add(waiter));
      this.found.get(serial)?.forEach((camera) => this.offer(waiter, camera));
    });
  }

  /**
   * Any device can claim to be a camera, and would then be sent its login. So a camera that
   * still answers from its last address is always preferred over another device.
   */
  private offer(waiter: Waiter, camera: FoundCamera): void {
    if (!waiter.knownIp || camera.ip === waiter.knownIp) {
      this.settle(camera.serial, waiter, camera);
    } else if (!waiter.other) {
      waiter.other = camera;
      waiter.timer = setTimeout(() => this.settle(camera.serial, waiter, camera), KNOWN_ADDRESS_GRACE_MS);
    }
  }

  private settle(serial: string, waiter: Waiter, camera: FoundCamera | null): void {
    const waiters = this.waiting.get(serial);
    if (!waiters?.delete(waiter)) {
      return; // already has its answer
    }
    clearTimeout(waiter.timer);
    waiter.resolve(camera);
    if (!waiters.size) {
      this.waiting.delete(serial);
    }
    if (!this.waiting.size) {
      this.finish();
    }
  }

  private ask(attemptsLeft: number): void {
    if (this.finished || !attemptsLeft) {
      this.finish();
      return;
    }
    for (const socket of this.sockets) {
      // Errors are ignored: a network may be down, or not allow this.
      ADDRESSES.forEach((address) => socket.send(buildSearch(), PORT, address, () => {}));
    }
    this.timer = setTimeout(() => this.ask(attemptsLeft - 1), ATTEMPT_INTERVAL_MS);
  }

  private receive(message: Buffer, ip: string): void {
    const camera = parseAnswer(message, ip);
    if (!camera || this.finished) {
      return;
    }
    this.found.set(camera.serial, (this.found.get(camera.serial) ?? new Map()).set(ip, camera));
    this.waiting.get(camera.serial)?.forEach((waiter) => this.offer(waiter, camera));
  }

  private finish(): void {
    if (this.finished) {
      return;
    }
    this.finished = true;
    clearTimeout(this.timer);
    this.sockets.forEach((socket) => socket.close());
    this.onFinish();
    this.waiting.forEach((waiters, serial) => waiters.forEach((waiter) => this.settle(serial, waiter, waiter.other ?? null)));
  }
}

/** Finds cameras on the local network by their serial number. */
export class Discovery {
  private search: Search | null = null;

  /**
   * Returns the camera, or fails saying which other ones answered, which helps to spot a typo.
   * @param knownIp - the address it had the last time, preferred if several devices claim to be it
   */
  async find(serial: string, knownIp?: string): Promise<FoundCamera> {
    this.search ??= new Search(() => {
      this.search = null;
    });
    const search = this.search;
    const camera = await search.waitFor(serial, knownIp);
    if (!camera) {
      const others = [...search.found.keys()];
      throw new Error(`no camera with serial number ${serial} answered on this network. ` +
        (others.length ? `These did: ${others.join(', ')}` : 'Check that it\'s on and connected to the same network as Homebridge'));
    }
    return camera;
  }
}
