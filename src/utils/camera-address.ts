import type { Logging } from 'homebridge';
import type { Camera } from '../types/config.js';
import type { Discovery, FoundCamera } from './discovery.js';

/** Knows a camera's current address, and looks for it again when the camera stops responding there. */
export class CameraAddress {
  private confirmed = false;

  /**
   * @param known - the address from the last run, for a camera that doesn't answer, like a sleeping one
   * @param onFound - called when the camera has been found, to remember its address
   */
  constructor(
    private readonly camera: Camera,
    private readonly discovery: Discovery,
    private readonly log: Logging,
    private known: string | undefined,
    private readonly onFound: (camera: FoundCamera) => void,
  ) {}

  /** The URL of the camera's video. Fails if the camera has never been found. */
  async getUrl(): Promise<string> {
    return this.camera.urlAt(await this.getIp());
  }

  /** The camera's address. Fails if the camera has never been found. */
  async getIp(): Promise<string> {
    if (this.camera.ip) {
      return this.camera.ip;
    }
    if (!this.confirmed) {
      try {
        const found = await this.discovery.find(this.camera.serial, this.known);
        if (found.ip !== this.known) {
          this.log.info(`Found ${this.camera.name} at ${found.ip}`);
        }
        this.known = found.ip;
        this.confirmed = true;
        this.onFound(found);
      } catch (error) {
        if (!this.known) {
          throw error;
        }
        this.log.debug(`${this.camera.name}: ${(error as Error).message}. Trying its last address, ${this.known}`);
      }
    }
    return this.known!;
  }

  /** Call when connecting has failed: the router may have given the camera another address. */
  recheck(): void {
    this.confirmed = false;
  }
}
