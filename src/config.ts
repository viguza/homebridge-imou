/** A camera as written in config.json. Hand-edited, so nothing in it can be trusted. */
export interface CameraConfig {
  name?: string;
  serial?: string;
  code?: string;
  ip?: string;
  batteryPowered?: boolean;
  username?: string;
  port?: number;
  channel?: number;
  stream?: 'main' | 'sub';
}

/** A camera that has been checked, with its defaults filled in. */
export interface Camera {
  name: string;
  serial: string;
  channel: number;
  /** Set only if the user chose to; otherwise the camera is found by its serial number. */
  ip?: string;
  /** The URL of its video when it's at this address. */
  urlAt: (ip: string) => string;
  batteryPowered: boolean;
}

/** Imou uses Dahua's URL format. `subtype` 0 is full quality and 1 the low resolution stream. */
function rtspUrl(config: CameraConfig, ip: string): string {
  const username = encodeURIComponent(config.username?.trim() || 'admin');
  const code = encodeURIComponent(config.code!.trim());
  const subtype = config.stream === 'sub' ? 1 : 0;
  return `rtsp://${username}:${code}@${ip}:${config.port || 554}` +
    `/cam/realmonitor?channel=${config.channel || 1}&subtype=${subtype}`;
}

/** Serial numbers are written in uppercase, and never have spaces. */
export function readSerial(config: CameraConfig | null): string {
  return String(config?.serial ?? '').replace(/\s/g, '').toUpperCase();
}

/** Checks a camera's settings. Throws an error meant for the user if something is wrong. */
export function readCamera(config: CameraConfig): Camera {
  const missing = (['name', 'serial', 'code'] as const).filter((key) => typeof config[key] !== 'string' || !config[key].trim());
  if (missing.length) {
    const labels = { name: 'name', serial: 'serial number', code: 'safety code' };
    throw new Error(`missing ${missing.map((key) => labels[key]).join(', ')}`);
  }
  const serial = readSerial(config);
  if (!/^\w{6,40}$/.test(serial)) {
    throw new Error('the serial number should only have letters and numbers, like the one on the camera\'s label');
  }
  const ip = config.ip?.trim() || undefined;
  if (ip && !/^[\w.-]+$/.test(ip)) {
    throw new Error('the IP address should look like 192.168.1.50, without rtsp:// or a port');
  }
  for (const [key, max] of [['port', 65535], ['channel', 256]] as const) {
    const value = config[key];
    if (value && !(Number.isInteger(value) && value > 0 && value <= max)) {
      throw new Error(`the ${key} should be a whole number from 1 to ${max}`);
    }
  }
  return {
    name: config.name!.trim(),
    serial,
    channel: config.channel || 1,
    ip,
    urlAt: (address) => rtspUrl(config, address),
    batteryPowered: config.batteryPowered === true,
  };
}
