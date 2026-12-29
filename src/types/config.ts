import { PlatformConfig } from 'homebridge';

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

export interface ImouConfig extends PlatformConfig {
  cameras?: Array<CameraConfig>;
}
