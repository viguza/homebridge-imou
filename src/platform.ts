import type { API, Characteristic, DynamicPlatformPlugin, Logging, PlatformAccessory, Service } from 'homebridge';
import { IPCamera } from './accessories/ip-camera.js';
import { checkFfmpegAvailability } from './utils/ffmpeg.js';
import { PLATFORM_NAME, PLUGIN_NAME } from './settings.js';
import { ImouConfig, Camera, CameraConfig } from './types/config.js';
import { Discovery } from './utils/discovery.js';
import { MotionEvents } from './utils/motion-events.js';
import { getRtspUrl, getUsername } from './utils/rtsp-url.js';
import type { CameraAddress } from './utils/camera-address.js';

const LABELS = { serial: 'serial number', code: 'safety code' };

/** Each lens of a dual camera is named like in homebridge-ezviz: "Garage - Camera 2". */
const lensName = (name: string, lens?: number) => lens ? `${name} - Camera ${lens}` : name;

/**
 * Imou Platform for Homebridge
 * Finds each configured camera on the local network and manages its accessory
 */
export class ImouPlatform implements DynamicPlatformPlugin {
  public readonly Service: typeof Service;
  public readonly Characteristic: typeof Characteristic;

  public readonly accessories: Map<string, PlatformAccessory> = new Map();
  public readonly discovery = new Discovery();
  private readonly cameras: IPCamera[] = [];
  private readonly motionEvents = new Map<string, MotionEvents>();

  constructor(
    public readonly log: Logging,
    public readonly config: ImouConfig,
    public readonly api: API,
  ) {
    this.Service = api.hap.Service;
    this.Characteristic = api.hap.Characteristic;
    this.api.on('didFinishLaunching', () => this.didFinishLaunching());
    this.api.on('shutdown', () => {
      this.cameras.forEach((camera) => camera.stop());
      this.motionEvents.forEach((events) => events.stop());
    });
  }

  /** Called by Homebridge for each accessory it remembers from the last run. */
  configureAccessory(accessory: PlatformAccessory): void {
    this.accessories.set(accessory.UUID, accessory);
  }

  /** The motion alerts of a camera. Its lenses share them, as the camera only allows a few connections. */
  getMotionEvents(camera: Camera, address: CameraAddress): MotionEvents {
    let events = this.motionEvents.get(camera.serial);
    if (!events) {
      events = new MotionEvents(camera.name, camera, () => address.getIp(), () => address.recheck(), this.log);
      this.motionEvents.set(camera.serial, events);
    }
    return events;
  }

  private didFinishLaunching(): void {
    const configs: CameraConfig[] = Array.isArray(this.config.cameras) ? this.config.cameras : [];
    if (!configs.length) {
      this.log.warn('No cameras yet. Add them in the plugin settings.');
    } else {
      void checkFfmpegAvailability(this.log);
    }

    const inConfig = new Set<string>();
    let unidentified = false;
    for (const [index, config] of configs.entries()) {
      const serial = this.readSerial(config);
      const label = config?.deviceName?.trim() || serial || `number ${index + 1}`;
      unidentified ||= !serial;
      // One accessory per lens, named after its channel. A camera with one lens is ":1", so turning
      // dualCamera on or off keeps the first lens, and its room in Home.
      const lenses = config?.dualCamera === true ? [1, 2] : [1];
      const uuids = lenses.map((lens) => this.api.hap.uuid.generate(`imou:${serial}:${lens}`));
      if (serial && inConfig.has(uuids[0])) {
        this.log.error(`Camera ${label} skipped: another one has the same serial number`);
        continue;
      }
      // Before checking the rest, so a typo doesn't remove the camera and its room from Home.
      uuids.forEach((uuid) => inConfig.add(uuid));
      const error = this.cameraConfigErrors(config ?? {});
      if (error) {
        this.log.error(`Camera ${label} skipped: ${error}`);
        continue;
      }
      lenses.forEach((lens, i) => void this.setUpCamera(uuids[i], this.readCamera(config, lenses.length > 1 ? lens : undefined)));
    }

    const removed = [...this.accessories.values()].filter((accessory) => !inConfig.has(accessory.UUID));
    // Don't guess which one lost its serial number: removing it would also lose its room and automations.
    if (removed.length && !unidentified) {
      this.log.info(`Removing: ${removed.map((accessory) => accessory.displayName).join(', ')}`);
      this.api.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, removed);
    }
  }

  /** A known camera is set up at once, so HomeKit can reach it as soon as Homebridge starts. */
  private async setUpCamera(uuid: string, camera: Camera): Promise<void> {
    const cached = this.accessories.get(uuid);
    if (cached) {
      this.cameras.push(new IPCamera(this, cached, { ...camera, name: camera.name || cached.displayName }));
      return;
    }
    if (!camera.name) {
      // Without a name from the user, the camera is named after its model, like in the Imou Life app.
      const found = await this.discovery.find(camera.serial).catch(() => undefined);
      camera = { ...camera, name: lensName(found?.model ? `Imou ${found.model}` : `Imou ${camera.serial}`, camera.lens) };
    }
    const accessory = new this.api.platformAccessory(camera.name, uuid, this.api.hap.Categories.IP_CAMERA);
    this.cameras.push(new IPCamera(this, accessory, camera));
    this.log.info(`Adding ${camera.name}`);
    this.api.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [accessory]);
  }

  /** Serial numbers are written in uppercase, and never have spaces. */
  private readSerial(camera: CameraConfig | null): string {
    return String(camera?.serial ?? '').replace(/\s/g, '').toUpperCase();
  }

  /** What is wrong with a camera's settings, written for the user, or '' if nothing is. */
  cameraConfigErrors(camera: CameraConfig): string {
    const missing = (['serial', 'code'] as const).filter((key) => typeof camera[key] !== 'string' || !camera[key].trim());
    if (missing.length) {
      return `missing ${missing.map((key) => LABELS[key]).join(', ')}`;
    }
    if (!/^\w{6,40}$/.test(this.readSerial(camera))) {
      return 'the serial number should only have letters and numbers, like the one on the camera\'s label';
    }
    const ip = camera.ip?.trim();
    if (ip && !/^[\w.-]+$/.test(ip)) {
      return 'the IP address should look like 192.168.1.50, without rtsp:// or a port';
    }
    return '';
  }

  /** A camera's settings with their defaults filled in, for one lens of a dual camera if given. Only for settings without errors. */
  readCamera(camera: CameraConfig, lens?: number): Camera {
    const name = camera.deviceName?.trim();
    return {
      name: name ? lensName(name, lens) : '',
      serial: this.readSerial(camera),
      username: getUsername(camera),
      code: camera.code.trim(),
      lens,
      ip: camera.ip?.trim() || undefined,
      urlAt: (ip) => getRtspUrl(camera, ip, lens),
      batteryPowered: camera.batteryPowered === true,
    };
  }
}
