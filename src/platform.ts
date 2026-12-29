import type { API, Characteristic, DynamicPlatformPlugin, Logging, PlatformAccessory, Service } from 'homebridge';
import { IPCamera } from './accessories/ip-camera.js';
import { checkFfmpegAvailability } from './utils/ffmpeg.js';
import { PLATFORM_NAME, PLUGIN_NAME } from './settings.js';
import { ImouConfig, Camera, CameraConfig } from './types/config.js';
import { Discovery } from './utils/discovery.js';
import { getRtspUrl } from './utils/rtsp-url.js';

const LABELS = { serial: 'serial number', code: 'safety code' };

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

  constructor(
    public readonly log: Logging,
    public readonly config: ImouConfig,
    public readonly api: API,
  ) {
    this.Service = api.hap.Service;
    this.Characteristic = api.hap.Characteristic;
    this.api.on('didFinishLaunching', () => this.didFinishLaunching());
    this.api.on('shutdown', () => this.cameras.forEach((camera) => camera.stop()));
  }

  /** Called by Homebridge for each accessory it remembers from the last run. */
  configureAccessory(accessory: PlatformAccessory): void {
    this.accessories.set(accessory.UUID, accessory);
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
      // ":1" is the camera's first channel, kept so cameras added before keep their room in Home.
      const uuid = this.api.hap.uuid.generate(`imou:${serial}:1`);
      if (serial && inConfig.has(uuid)) {
        this.log.error(`Camera ${label} skipped: another one has the same serial number`);
        continue;
      }
      // Before checking the rest, so a typo doesn't remove the camera and its room from Home.
      inConfig.add(uuid);
      const error = this.cameraConfigErrors(config ?? {});
      if (error) {
        this.log.error(`Camera ${label} skipped: ${error}`);
        continue;
      }
      void this.setUpCamera(uuid, this.readCamera(config));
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
      camera = { ...camera, name: found?.model ? `Imou ${found.model}` : `Imou ${camera.serial}` };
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

  /** A camera's settings with their defaults filled in. Only for settings without errors. */
  readCamera(camera: CameraConfig): Camera {
    return {
      name: camera.deviceName?.trim() ?? '',
      serial: this.readSerial(camera),
      ip: camera.ip?.trim() || undefined,
      urlAt: (ip) => getRtspUrl(camera, ip),
      batteryPowered: camera.batteryPowered === true,
    };
  }
}
