import { PlatformConfig } from 'homebridge';

export interface DeviceConfig {
  deviceName?: string;
  serial: string;
  code: string;
}

/** A camera as written in config.json. Hand-edited, so nothing in it can be trusted. */
export interface CameraConfig extends DeviceConfig {
  username: string;
  /** Set only if the camera can't be found by its serial number, for example on another network. */
  ip?: string;
  /** Connect only while someone is watching, so the battery isn't drained. */
  batteryPowered?: boolean;
}

/** A camera that has been checked, with its defaults filled in. */
export interface Camera {
  /** The user's choice, or else the camera's model, or else "Imou" and its serial number. */
  name: string;
  serial: string;
  /** Set only if the user chose to; otherwise the camera is found by its serial number. */
  ip?: string;
  /** The URL of its video when it's at this address. */
  urlAt: (ip: string) => string;
  batteryPowered: boolean;
}

export interface ImouConfig extends PlatformConfig {
  cameras?: Array<CameraConfig>;
}
