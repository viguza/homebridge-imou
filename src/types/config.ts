import { PlatformConfig } from 'homebridge';

export interface DeviceConfig {
  deviceName?: string;
  serial: string;
  code: string;
}

/** A camera as written in config.json. Hand-edited, so nothing in it can be trusted. */
export interface CameraConfig extends DeviceConfig {
  username: string;
  /** The camera has two lenses, and each one gets its own accessory. */
  dualCamera?: boolean;
  /** Set only if the camera can't be found by its serial number, for example on another network. */
  ip?: string;
  /** Connect only while someone is watching, so the battery isn't drained. */
  batteryPowered?: boolean;
}

/** A camera that has been checked, with its defaults filled in. */
export interface Camera {
  /** The user's choice, or else the camera's model, or else "Imou" and its serial number. A lens adds " - Camera 2". */
  name: string;
  serial: string;
  username: string;
  code: string;
  /** Which lens of a dual camera this is, 1 or 2. Unset for a camera with one lens. */
  lens?: number;
  /** Set only if the user chose to; otherwise the camera is found by its serial number. */
  ip?: string;
  /** The URL of its video when it's at this address. */
  urlAt: (ip: string) => string;
  batteryPowered: boolean;
}

export interface ImouConfig extends PlatformConfig {
  cameras?: Array<CameraConfig>;
  /** Records plug-in cameras with HomeKit Secure Video. */
  enableHksv?: boolean;
}
