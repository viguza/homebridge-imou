import type { API, DynamicPlatformPlugin, Logging, PlatformAccessory, PlatformConfig } from 'homebridge';
import { ImouCamera } from './camera.js';
import { readCamera, readSerial, type Camera, type CameraConfig } from './config.js';
import { PLATFORM_NAME, PLUGIN_NAME } from './settings.js';
import { Discovery } from './utils/discovery.js';
import { checkFfmpegAvailability } from './utils/ffmpeg.js';

export class ImouPlatform implements DynamicPlatformPlugin {
  private readonly cached = new Map<string, PlatformAccessory>();
  private readonly cameras: ImouCamera[] = [];
  private readonly discovery = new Discovery();

  constructor(
    private readonly log: Logging,
    private readonly config: PlatformConfig,
    private readonly api: API,
  ) {
    api.on('didFinishLaunching', () => this.setUpCameras());
    api.on('shutdown', () => this.cameras.forEach((camera) => camera.stop()));
  }

  /** Called by Homebridge for each accessory it remembers from the last run. */
  configureAccessory(accessory: PlatformAccessory): void {
    this.cached.set(accessory.UUID, accessory);
  }

  private setUpCameras(): void {
    const configs: CameraConfig[] = Array.isArray(this.config.cameras) ? this.config.cameras : [];
    if (!configs.length) {
      this.log.warn('No cameras yet. Add them in the plugin settings.');
    } else {
      void checkFfmpegAvailability(this.log);
    }

    const inConfig = new Set<string>();
    let unidentified = false;
    for (const [index, config] of configs.entries()) {
      const label = config?.name || `number ${index + 1}`;
      const serial = readSerial(config);
      unidentified ||= !serial;
      // A recorder, or a camera with several lenses, has one serial number for all of them.
      const uuid = this.api.hap.uuid.generate(`imou:${serial}:${config?.channel || 1}`);
      if (serial && inConfig.has(uuid)) {
        this.log.error(`Camera ${label} skipped: another one has the same serial number and channel`);
        continue;
      }
      // Before checking the rest, so a typo doesn't remove the camera and its room from Home.
      inConfig.add(uuid);
      try {
        this.setUpCamera(uuid, readCamera(config ?? {}));
      } catch (error) {
        this.log.error(`Camera ${label} skipped: ${(error as Error).message}`);
      }
    }

    const removed = [...this.cached.values()].filter((accessory) => !inConfig.has(accessory.UUID));
    // Don't guess which one lost its serial number: removing it would also lose its room and automations.
    if (removed.length && !unidentified) {
      this.log.info(`Removing: ${removed.map((accessory) => accessory.displayName).join(', ')}`);
      this.api.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, removed);
    }
  }

  private setUpCamera(uuid: string, camera: Camera): void {
    const cached = this.cached.get(uuid);
    const accessory = cached ?? new this.api.platformAccessory(camera.name, uuid, this.api.hap.Categories.IP_CAMERA);
    this.cameras.push(new ImouCamera(this.api, this.log, accessory, camera, this.discovery));
    if (!cached) {
      this.log.info(`Adding ${camera.name}`);
      this.api.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [accessory]);
    }
  }
}
