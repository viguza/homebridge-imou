import { createSocket } from 'dgram';

// Ports are free again until ffmpeg opens them, so remember the ones just handed out:
// another live view starting at the same time must not get them too.
const RECENT_PORT_MS = 30_000;
const recentPorts = new Map<number, number>();

/** Opens a free UDP port for a moment and returns its number, or null if that failed. */
function tryPort(): Promise<number | null> {
  return new Promise((resolve) => {
    const socket = createSocket('udp4');
    socket.once('error', () => {
      socket.close();
      resolve(null);
    });
    socket.bind(0, () => {
      const free = socket.address().port;
      socket.close(() => resolve(free));
    });
  });
}

/** Finds a free UDP port for ffmpeg to use. */
export async function reservePort(): Promise<number> {
  const now = Date.now();
  for (const [port, time] of recentPorts) {
    if (now - time > RECENT_PORT_MS) {
      recentPorts.delete(port);
    }
  }

  for (let attempt = 0; attempt < 100; attempt++) {
    const port = await tryPort();
    if (port !== null && !recentPorts.has(port)) {
      recentPorts.set(port, now);
      return port;
    }
  }
  throw new Error('No free UDP ports for the live view');
}
