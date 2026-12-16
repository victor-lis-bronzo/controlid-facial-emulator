/**
 * DeviceIdentity: the single, mutable source of the reader's device id and serial.
 *
 * Both values are resolved once at startup (`bootstrap.ts`) but can be edited at runtime from
 * the control panel (`/api/device/identity`). Every service that reports them (system
 * information, AFD export, Monitor, Push, Online, redirect, ...) holds this object and reads
 * `deviceId` / `deviceSerial` on each use, so an edit takes effect without a restart.
 *
 * Rules:
 *   - the device id is a positive integer; the serial is 1 to 17 letters or digits (the AFD
 *     code pads and truncates it to 17 characters);
 *   - the generated serial is the model/firmware prefix plus the device id padded to 10 digits;
 *     while the serial was never typed by hand it follows the device id, a typed one is kept;
 *   - a field fixed by `EMULATOR_DEVICE_ID` / `EMULATOR_DEVICE_SERIAL` is read-only and never stored;
 *   - persistent mode stores the edit in Device State; ephemeral mode keeps it in memory only.
 */
import type { DeviceStateRepository } from '../repositories/device-state-repository.js';
import type { DeviceModel } from '../shared/config-catalog.js';
import { serialPrefix, type FirmwareLine } from '../shared/firmware-line.js';
import { BadRequestError, ConflictError } from '../routes/errors.js';

/** Device State keys. */
export const DEVICE_ID_STATE_KEY = 'device_id';
export const DEVICE_SERIAL_STATE_KEY = 'device_serial';
/** `1` when the serial was typed by hand (so it no longer follows the device id). */
export const DEVICE_SERIAL_CUSTOM_STATE_KEY = 'device_serial_custom';

export const ENV_DEVICE_ID = 'EMULATOR_DEVICE_ID';
export const ENV_DEVICE_SERIAL = 'EMULATOR_DEVICE_SERIAL';

const SERIAL_PATTERN = /^[A-Za-z0-9]{1,17}$/;

/** What the services read. */
export interface DeviceIdentityView {
  readonly deviceId: number;
  readonly deviceSerial: string;
}

/** The generated serial: the docs' prefix for the model/line plus the id padded to 10 digits. */
export function generatedSerial(model: DeviceModel, line: FirmwareLine, deviceId: number): string {
  return `${serialPrefix(model, line)}${String(deviceId).padStart(10, '0')}`;
}

export interface DeviceIdentityInit {
  deviceId: number;
  deviceSerial: string;
  deviceModel: DeviceModel;
  firmwareLine: FirmwareLine;
  firmwareVersion: string;
  /** Fixed by `EMULATOR_DEVICE_ID`. */
  deviceIdLocked?: boolean;
  /** Fixed by `EMULATOR_DEVICE_SERIAL`. */
  deviceSerialLocked?: boolean;
  /** The serial was typed by hand (restored from Device State). */
  deviceSerialCustom?: boolean;
  /** Persistent mode stores edits in Device State. */
  persistent: boolean;
}

/** What `GET /api/device/identity` returns. */
export interface DeviceIdentitySnapshot {
  deviceId: number;
  deviceSerial: string;
  /** The serial the emulator would generate for the current device id. */
  generatedSerial: string;
  /** True when the serial follows the device id (never typed by hand). */
  serialIsGenerated: boolean;
  deviceModel: DeviceModel;
  firmwareVersion: string;
  firmwareLine: FirmwareLine;
  /** Fields fixed by an environment variable, with the variable's name. */
  locked: { deviceId?: string; deviceSerial?: string };
  /** Where an edit is kept. */
  persistence: 'persistent' | 'ephemeral';
}

/** An edit: `deviceSerial: null` restores the generated serial. */
export interface DeviceIdentityUpdate {
  deviceId?: number;
  deviceSerial?: string | null;
}

export class DeviceIdentity implements DeviceIdentityView {
  private id: number;
  private serial: string;
  private serialCustom: boolean;

  constructor(
    private readonly state: DeviceStateRepository,
    private readonly init: DeviceIdentityInit,
  ) {
    this.id = init.deviceId;
    this.serial = init.deviceSerial;
    this.serialCustom = init.deviceSerialCustom === true;
  }

  get deviceId(): number {
    return this.id;
  }

  get deviceSerial(): string {
    return this.serial;
  }

  snapshot(): DeviceIdentitySnapshot {
    const { init } = this;
    return {
      deviceId: this.id,
      deviceSerial: this.serial,
      generatedSerial: generatedSerial(init.deviceModel, init.firmwareLine, this.id),
      serialIsGenerated: !this.serialCustom,
      deviceModel: init.deviceModel,
      firmwareVersion: init.firmwareVersion,
      firmwareLine: init.firmwareLine,
      locked: {
        ...(init.deviceIdLocked === true ? { deviceId: ENV_DEVICE_ID } : {}),
        ...(init.deviceSerialLocked === true ? { deviceSerial: ENV_DEVICE_SERIAL } : {}),
      },
      persistence: init.persistent ? 'persistent' : 'ephemeral',
    };
  }

  /**
   * Validate and apply an edit. Nothing changes when any part is invalid or locked.
   *
   * @throws BadRequestError on an invalid value, ConflictError on a field fixed by an env variable.
   */
  update(input: DeviceIdentityUpdate): DeviceIdentitySnapshot {
    const { init } = this;
    if (input.deviceId === undefined && input.deviceSerial === undefined) {
      throw new BadRequestError("Provide 'deviceId' and/or 'deviceSerial'.");
    }
    if (input.deviceId !== undefined) {
      if (init.deviceIdLocked === true) {
        throw new ConflictError(`The device id is fixed by ${ENV_DEVICE_ID} and cannot be changed.`);
      }
      if (!Number.isSafeInteger(input.deviceId) || input.deviceId <= 0) {
        throw new BadRequestError("Field 'deviceId' must be a positive integer.");
      }
    }
    if (input.deviceSerial !== undefined) {
      if (init.deviceSerialLocked === true) {
        throw new ConflictError(`The serial is fixed by ${ENV_DEVICE_SERIAL} and cannot be changed.`);
      }
      if (input.deviceSerial !== null && !SERIAL_PATTERN.test(input.deviceSerial)) {
        throw new BadRequestError("Field 'deviceSerial' must be 1 to 17 letters or digits.");
      }
    }

    if (input.deviceId !== undefined) {
      this.id = input.deviceId;
    }
    if (input.deviceSerial === null) {
      this.serialCustom = false;
    } else if (input.deviceSerial !== undefined) {
      this.serial = input.deviceSerial;
      this.serialCustom = true;
    }
    // A serial fixed by the environment never follows the id; a typed one is kept.
    if (!this.serialCustom && init.deviceSerialLocked !== true) {
      this.serial = generatedSerial(init.deviceModel, init.firmwareLine, this.id);
    }
    this.persist();
    return this.snapshot();
  }

  private persist(): void {
    const { init, state } = this;
    if (!init.persistent) {
      return;
    }
    if (init.deviceIdLocked !== true) {
      state.set(DEVICE_ID_STATE_KEY, String(this.id));
    }
    if (init.deviceSerialLocked !== true) {
      if (this.serialCustom) {
        state.set(DEVICE_SERIAL_STATE_KEY, this.serial);
        state.set(DEVICE_SERIAL_CUSTOM_STATE_KEY, '1');
      } else {
        state.delete(DEVICE_SERIAL_STATE_KEY);
        state.delete(DEVICE_SERIAL_CUSTOM_STATE_KEY);
      }
    }
  }
}

/** Validates a stored/typed serial (used by bootstrap when reading Device State). */
export function isValidSerial(value: string): boolean {
  return SERIAL_PATTERN.test(value);
}
