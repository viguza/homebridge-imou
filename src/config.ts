/** A camera as written in config.json. Hand-edited, so nothing in it can be trusted. */
export interface CameraConfig {
  name?: string;
  ip?: string;
  code?: string;
  batteryPowered?: boolean;
  username?: string;
  port?: number;
  channel?: number;
  stream?: 'main' | 'sub';
}

/** A camera that has been checked, with its defaults filled in. */
export interface Camera {
  name: string;
  url: string;
  batteryPowered: boolean;
}

/** Imou uses Dahua's URL format. `subtype` 0 is full quality and 1 the low resolution stream. */
function rtspUrl(config: CameraConfig): string {
  const username = encodeURIComponent(config.username?.trim() || 'admin');
  const code = encodeURIComponent(config.code!.trim());
  const subtype = config.stream === 'sub' ? 1 : 0;
  return `rtsp://${username}:${code}@${config.ip!.trim()}:${config.port || 554}` +
    `/cam/realmonitor?channel=${config.channel || 1}&subtype=${subtype}`;
}

/** Checks a camera's settings. Throws an error meant for the user if something is wrong. */
export function readCamera(config: CameraConfig): Camera {
  const missing = (['name', 'ip', 'code'] as const).filter((key) => typeof config[key] !== 'string' || !config[key].trim());
  if (missing.length) {
    const labels = { name: 'name', ip: 'IP address', code: 'safety code' };
    throw new Error(`missing ${missing.map((key) => labels[key]).join(', ')}`);
  }
  if (!/^[\w.-]+$/.test(config.ip!.trim())) {
    throw new Error('the IP address should look like 192.168.1.50, without rtsp:// or a port');
  }
  for (const [key, max] of [['port', 65535], ['channel', 256]] as const) {
    const value = config[key];
    if (value && !(Number.isInteger(value) && value > 0 && value <= max)) {
      throw new Error(`the ${key} should be a whole number from 1 to ${max}`);
    }
  }
  return { name: config.name!.trim(), url: rtspUrl(config), batteryPowered: config.batteryPowered === true };
}
