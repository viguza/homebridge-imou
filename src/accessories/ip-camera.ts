import {
  AudioStreamingCodecType, AudioStreamingSamplerate,
  type CameraControllerOptions, type PlatformAccessory,
} from 'homebridge';
import { StreamingDelegate } from '../utils/streaming-delegate.js';
import { HksvPrebuffer } from '../utils/hksv-prebuffer.js';
import { CameraAddress } from '../utils/camera-address.js';
import type { ImouPlatform } from '../platform.js';
import type { Camera } from '../types/config.js';

/**
 * IP Camera accessory for Imou devices
 * Handles video streaming and camera functionality
 */
export class IPCamera {
  private readonly streamingDelegate: StreamingDelegate;
  private readonly streamBuffer?: HksvPrebuffer;

  constructor(
    private readonly platform: ImouPlatform,
    private readonly accessory: PlatformAccessory,
    camera: Camera,
  ) {
    // Set accessory information
    const information = this.accessory.getService(this.platform.Service.AccessoryInformation)!
      .setCharacteristic(this.platform.Characteristic.Manufacturer, 'Imou')
      .setCharacteristic(this.platform.Characteristic.Model, accessory.context.model ?? 'Camera')
      .setCharacteristic(this.platform.Characteristic.SerialNumber, camera.serial);

    // Homebridge saves the context, so both are known right away after a restart.
    const address = new CameraAddress(camera, this.platform.discovery, this.platform.log, accessory.context.ip, ({ ip, model }) => {
      accessory.context.ip = ip;
      if (model) {
        accessory.context.model = model;
        information.updateCharacteristic(this.platform.Characteristic.Model, model);
      }
    });

    // A permanent connection would drain a battery, so only plug-in cameras keep one open.
    // One connection per camera, shared by live view and snapshots.
    const alwaysOn = !camera.batteryPowered;
    const streamBuffer = alwaysOn
      ? new HksvPrebuffer(() => address.getUrl(), camera.name, this.platform.log, alwaysOn, () => address.recheck())
      : undefined;
    this.streamBuffer = streamBuffer;
    streamBuffer?.start().catch((error) => {
      this.platform.log.error(`Failed to start the stream buffer for ${camera.name}:`, error);
    });

    // Following the alerts needs a permanent connection too.
    const { MotionSensor } = this.platform.Service;
    let motionService = this.accessory.getService(MotionSensor);
    if (alwaysOn) {
      motionService ??= this.accessory.addService(MotionSensor);
      const { MotionDetected } = this.platform.Characteristic;
      const service = motionService.setCharacteristic(MotionDetected, false);
      this.platform.getMotionEvents(camera, address).listen(camera.lens ?? 1, (active) => {
        this.platform.log.info(`${camera.name}: motion ${active ? 'detected' : 'ended'}`);
        service.updateCharacteristic(MotionDetected, active);
      });
    } else if (motionService) {
      this.accessory.removeService(motionService);
      motionService = undefined;
    }

    // Create streaming delegate
    const streamingDelegate = new StreamingDelegate(this.platform.api.hap, camera.name, address, this.platform.log, this.streamBuffer);
    this.streamingDelegate = streamingDelegate;

    // Configure camera controller options
    const options: CameraControllerOptions = {
      cameraStreamCount: 2, // HomeKit requires at least 2 streams, but 1 is also just fine
      delegate: streamingDelegate,
      streamingOptions: {
        supportedCryptoSuites: [this.platform.api.hap.SRTPCryptoSuites.AES_CM_128_HMAC_SHA1_80],
        video: {
          resolutions: [
            [320, 180, 30],
            [320, 240, 15], // Apple Watch requires this configuration
            [320, 240, 30],
            [480, 270, 30],
            [480, 360, 30],
            [640, 360, 30],
            [640, 480, 30],
            [1280, 720, 30],
            [1280, 960, 30],
            [1920, 1080, 30],
            [1600, 1200, 30],
          ],
          codec: {
            profiles: [this.platform.api.hap.H264Profile.BASELINE, this.platform.api.hap.H264Profile.MAIN, this.platform.api.hap.H264Profile.HIGH],
            levels: [this.platform.api.hap.H264Level.LEVEL3_1, this.platform.api.hap.H264Level.LEVEL3_2, this.platform.api.hap.H264Level.LEVEL4_0],
          },
        },
        audio: {
          twoWayAudio: false,
          codecs: [
            {
              type: AudioStreamingCodecType.AAC_ELD,
              samplerate: AudioStreamingSamplerate.KHZ_16,
            },
          ],
        },
      },
      // Links the sensor to the camera, so its notifications come with a picture.
      sensors: motionService && { motion: motionService },
    };

    // Create and configure camera controller
    const cameraController = new this.platform.api.hap.CameraController(options);
    streamingDelegate.controller = cameraController;
    accessory.configureController(cameraController);
  }

  /** Closes everything the camera keeps open, for one that is being removed. */
  stop(): void {
    this.streamBuffer?.close();
  }

  /**
   * Gets the accessory instance
   * @returns The platform accessory
   */
  getAccessory() {
    return this.accessory;
  }
}
