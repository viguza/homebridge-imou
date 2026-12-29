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

/** One search of the network, shared by every camera being looked for at the time. */
class Search {
  readonly found = new Map<string, FoundCamera>();
  private readonly waiting = new Map<string, Set<(camera: FoundCamera | null) => void>>();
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

  waitFor(serial: string): Promise<FoundCamera | null> {
    const camera = this.found.get(serial);
    if (camera) {
      return Promise.resolve(camera);
    }
    return new Promise((resolve) => {
      this.waiting.set(serial, (this.waiting.get(serial) ?? new Set()).add(resolve));
    });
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
    this.found.set(camera.serial, camera);
    this.waiting.get(camera.serial)?.forEach((resolve) => resolve(camera));
    this.waiting.delete(camera.serial);
    if (!this.waiting.size) {
      this.finish();
    }
  }

  private finish(): void {
    if (this.finished) {
      return;
    }
    this.finished = true;
    clearTimeout(this.timer);
    this.sockets.forEach((socket) => socket.close());
    this.onFinish();
    this.waiting.forEach((resolvers) => resolvers.forEach((resolve) => resolve(null)));
  }
}

/** Finds cameras on the local network by their serial number. */
export class Discovery {
  private search: Search | null = null;

  /** Returns the camera, or fails saying which other ones answered, which helps to spot a typo. */
  async find(serial: string): Promise<FoundCamera> {
    this.search ??= new Search(() => {
      this.search = null;
    });
    const search = this.search;
    const camera = await search.waitFor(serial);
    if (!camera) {
      const others = [...search.found.keys()];
      throw new Error(`no camera with serial number ${serial} answered on this network. ` +
        (others.length ? `These did: ${others.join(', ')}` : 'Check that it\'s on and connected to the same network as Homebridge'));
    }
    return camera;
  }
}
