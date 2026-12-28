import {
  AudioStreamingCodecType,
  AudioStreamingSamplerate,
  type API,
  type Logging,
  type PlatformAccessory,
} from 'homebridge';
import type { Camera } from './config.js';
import { StreamBuffer } from './utils/stream-buffer.js';
import { StreamingDelegate } from './utils/streaming-delegate.js';

/** An Imou camera in HomeKit: live view and snapshots. */
export class ImouCamera {
  private readonly buffer?: StreamBuffer;
  private readonly delegate: StreamingDelegate;

  constructor(api: API, log: Logging, accessory: PlatformAccessory, camera: Camera) {
    const { hap } = api;
    accessory.getService(hap.Service.AccessoryInformation)!
      .setCharacteristic(hap.Characteristic.Manufacturer, 'Imou')
      .setCharacteristic(hap.Characteristic.Model, 'Camera')
      .setCharacteristic(hap.Characteristic.SerialNumber, accessory.UUID.slice(0, 8));

    // A permanent connection would drain a battery.
    this.buffer = camera.batteryPowered ? undefined : new StreamBuffer(camera.url, camera.name, log);
    this.buffer?.start();

    this.delegate = new StreamingDelegate(hap, camera, log, this.buffer);
    const { H264Profile, H264Level, SRTPCryptoSuites } = hap;
    const controller = new hap.CameraController({
      cameraStreamCount: 2, // the fewest HomeKit accepts
      delegate: this.delegate,
      streamingOptions: {
        supportedCryptoSuites: [SRTPCryptoSuites.AES_CM_128_HMAC_SHA1_80],
        video: {
          resolutions: [
            [320, 180, 30],
            [320, 240, 15], // required by Apple Watch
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
            profiles: [H264Profile.BASELINE, H264Profile.MAIN, H264Profile.HIGH],
            levels: [H264Level.LEVEL3_1, H264Level.LEVEL3_2, H264Level.LEVEL4_0],
          },
        },
        audio: {
          twoWayAudio: false,
          codecs: [{ type: AudioStreamingCodecType.AAC_ELD, samplerate: AudioStreamingSamplerate.KHZ_16 }],
        },
      },
    });
    this.delegate.controller = controller;
    accessory.configureController(controller);
  }

  /** Closes every connection to the camera. */
  stop(): void {
    this.delegate.stop();
    this.buffer?.stop();
  }
}
