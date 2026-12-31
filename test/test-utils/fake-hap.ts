/**
 * A minimal fake HAP layer for driving accessory classes (IPCamera) directly — capturing the onSet/onGet handlers they register so tests can
 * invoke them like HomeKit would, and recording updateCharacteristic pushes for assertions.
 */

export type FakeCharacteristic = {
  onSetHandler?: (value: unknown) => unknown;
  onGetHandler?: () => unknown;
  props?: Record<string, unknown>;
  setProps(props: Record<string, unknown>): FakeCharacteristic;
  onSet(handler: (value: unknown) => unknown): FakeCharacteristic;
  onGet(handler: () => unknown): FakeCharacteristic;
};

export function makeFakeCharacteristic(): FakeCharacteristic {
  const characteristic: FakeCharacteristic = {
    setProps(props) {
      characteristic.props = { ...characteristic.props, ...props };
      return characteristic;
    },
    onSet(handler) {
      characteristic.onSetHandler = handler;
      return characteristic;
    },
    onGet(handler) {
      characteristic.onGetHandler = handler;
      return characteristic;
    },
  };
  return characteristic;
}

export type FakeService = {
  name: string;
  updates: Array<[string, unknown]>;
  values: Record<string, unknown>;
  setCharacteristic(name: string, value: unknown): FakeService;
  getCharacteristic(name: string): FakeCharacteristic;
  updateCharacteristic(name: string, value: unknown): void;
};

export function makeFakeService(name: string): FakeService {
  const characteristics = new Map<string, FakeCharacteristic>();
  const service: FakeService = {
    name,
    updates: [],
    values: {},
    setCharacteristic(charName, value) {
      service.values[charName] = value;
      return service;
    },
    getCharacteristic(charName) {
      if (!characteristics.has(charName)) {
        characteristics.set(charName, makeFakeCharacteristic());
      }
      return characteristics.get(charName)!;
    },
    updateCharacteristic(charName, value) {
      service.updates.push([charName, value]);
    },
  };
  return service;
}

export class FakeAccessory {
  context: Record<string, unknown> = {};
  private services = new Map<string, FakeService>();

  constructor(public displayName = 'Test Accessory') {
    this.services.set('AccessoryInformation', makeFakeService('AccessoryInformation'));
  }

  getService(name: string): FakeService | undefined {
    return this.services.get(name);
  }

  addService(name: string): FakeService {
    const service = makeFakeService(name);
    this.services.set(name, service);
    return service;
  }

  removeService(service: FakeService): void {
    this.services.delete(service.name);
  }

  configureController(controller: unknown): void {
    this.controller = controller;
  }

  controller?: unknown;
}

export class FakeHapStatusError extends Error {
  constructor(public status: number) {
    super(`HapStatusError: ${status}`);
  }
}

/** Records the options HomeKit's camera controller was created with. */
export class FakeCameraController {
  constructor(public options: unknown) {}
}

export function makeFakePlatform() {
  return {
    log: { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() },
    Service: {
      AccessoryInformation: 'AccessoryInformation',
      MotionSensor: 'MotionSensor',
    },
    Characteristic: {
      Manufacturer: 'Manufacturer',
      Model: 'Model',
      SerialNumber: 'SerialNumber',
      Name: 'Name',
      MotionDetected: 'MotionDetected',
    },
    api: {
      updatePlatformAccessories: jest.fn(),
      hap: {
        HapStatusError: FakeHapStatusError,
        HAPStatus: { SERVICE_COMMUNICATION_FAILURE: -70402 },
        CameraController: FakeCameraController,
        SRTPCryptoSuites: { AES_CM_128_HMAC_SHA1_80: 0 },
        H264Profile: { BASELINE: 0, MAIN: 1, HIGH: 2 },
        H264Level: { LEVEL3_1: 0, LEVEL3_2: 1, LEVEL4_0: 2 },
      },
    },
    config: {} as { enableHksv?: unknown },
    discovery: {},
    getMotionEvents: jest.fn(() => ({ listen: jest.fn() })),
  };
}
