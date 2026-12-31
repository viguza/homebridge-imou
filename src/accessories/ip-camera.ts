import {
  AudioBitrate, AudioRecordingCodecType, AudioRecordingSamplerate,
  AudioStreamingCodecType, AudioStreamingSamplerate, MediaContainerType,
  type CameraController, type CameraControllerOptions, type PlatformAccessory,
} from 'homebridge';
import { StreamingDelegate } from '../utils/streaming-delegate.js';
import { HKSV_PREBUFFER_LENGTH_MS, HksvPrebuffer } from '../utils/hksv-prebuffer.js';
import { HksvRecordingDelegate } from '../utils/hksv-recording-delegate.js';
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
  private cameraController?: CameraController;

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
      const { MotionDetected, Name } = this.platform.Characteristic;
      const service = motionService
        .setCharacteristic(Name, `${camera.name} Motion`)
        .setCharacteristic(MotionDetected, false);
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
      // Recording needs the buffer and the motion alerts, which battery cameras don't have.
      recording: this.platform.config.enableHksv === true && streamBuffer
        ? this.recordingOptions(camera.name, address, streamBuffer)
        : undefined,
    };

    // Create and configure camera controller
    const cameraController = new this.platform.api.hap.CameraController(options);
    this.cameraController = cameraController;
    streamingDelegate.controller = cameraController;
    accessory.configureController(cameraController);
  }

  private recordingOptions(name: string, address: CameraAddress, streamBuffer: HksvPrebuffer): CameraControllerOptions['recording'] {
    const { H264Profile, H264Level } = this.platform.api.hap;
    return {
      options: {
        prebufferLength: HKSV_PREBUFFER_LENGTH_MS,
        mediaContainerConfiguration: {
          type: MediaContainerType.FRAGMENTED_MP4,
          fragmentLength: HKSV_PREBUFFER_LENGTH_MS,
        },
        video: {
          type: 0, // VideoCodecType.H264, which the `homebridge` package doesn't export
          parameters: {
            profiles: [H264Profile.BASELINE, H264Profile.MAIN, H264Profile.HIGH],
            levels: [H264Level.LEVEL3_1, H264Level.LEVEL3_2, H264Level.LEVEL4_0],
          },
          // HAP requires at least 1920x1080 and 1280x720 at 15fps, plus 24 or 30fps.
          resolutions: [
            [1920, 1080, 30],
            [1920, 1080, 15],
            [1280, 720, 30],
            [1280, 720, 15],
          ],
        },
        audio: {
          codecs: [{
            type: AudioRecordingCodecType.AAC_LC,
            audioChannels: 1,
            bitrateMode: AudioBitrate.VARIABLE,
            samplerate: [AudioRecordingSamplerate.KHZ_32],
          }],
        },
      },
      delegate: new HksvRecordingDelegate(
        () => address.getUrl(),
        name,
        this.platform.log,
        () => Boolean(this.cameraController?.recordingManagement?.recordingManagementService
          .getCharacteristic(this.platform.Characteristic.RecordingAudioActive).value),
        streamBuffer,
      ),
    };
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
