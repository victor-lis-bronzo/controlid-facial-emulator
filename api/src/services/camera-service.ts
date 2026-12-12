/**
 * CameraService — the mocked camera (ADR 0002): the remote calibration state
 * machine and the images `get_last_snapshot` / `save_screenshot` return.
 *
 * Calibration runs over the injected device clock and settles lazily on every
 * read: started by `remote_camera_calibration`, it ends successfully
 * {@link CALIBRATION_DURATION_MS} later (always before the call's 10 s minimum
 * timeout), or earlier, recording nothing, when cancelled. State is in
 * memory, like the hardware it mocks: it starts uncalibrated at every process
 * start (documented divergence).
 *
 * Images: nothing is ever captured. The "last snapshot" is the factory JPEG or
 * the one an integrator injected (control panel `/api/camera/snapshot`);
 * `save_screenshot` answers with the injected image for the camera frame and a
 * generated PNG otherwise.
 */
import { ValidationError } from '../repositories/errors.js';
import { BLANK_JPEG, readImageInfo, syntheticPng, type ImageMime } from './image-utils.js';

/** How long the mocked calibration takes (the docs give no duration). */
export const CALIBRATION_DURATION_MS = 5000;
/** The `discrepancy_offset` a finished mock calibration records. */
export const CALIBRATED_OFFSET = 0.0123;
/** Largest injected image (the same cap as user photos). */
export const MAX_SNAPSHOT_BYTES = 5 * 1024 * 1024;

export interface CalibrationStatus {
  calibrated: boolean;
  discrepancy_offset: number;
  running: boolean;
}

export interface CameraImage {
  bytes: Buffer;
  mime: ImageMime;
}

export interface ScreenshotOptions {
  frameType: 'camera' | 'screen' | 'display';
  camera: 'rgb' | 'ir';
  formatType: 'png' | 'base64';
}

function oneOf<T extends string>(
  input: Record<string, unknown>,
  field: string,
  allowed: readonly T[],
  fallback: T,
): T {
  const value = input[field];
  if (value === undefined) {
    return fallback;
  }
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
    throw new ValidationError(`Field '${field}' must be one of: ${allowed.join(', ')}.`, field);
  }
  return value as T;
}

export class CameraService {
  private calibrated = false;
  private offset = 0;
  private run: { startedAt: number } | null = null;
  private snapshot: CameraImage | null = null;
  private readonly generated = new Map<string, Buffer>();

  /** @param now device clock, epoch ms */
  constructor(private readonly now: () => number) {}

  // --- calibration ------------------------------------------------------------

  /** Apply the end of a calibration that is due. */
  private settle(): void {
    if (this.run === null) {
      return;
    }
    // The timeout is at least 10 s, longer than the mock duration: it always succeeds first.
    if (this.now() - this.run.startedAt >= CALIBRATION_DURATION_MS) {
      this.calibrated = true;
      this.offset = CALIBRATED_OFFSET;
      this.run = null;
    }
  }

  /** `remote_camera_calibration.fcgi`: (re)starts the calibration. */
  startCalibration(input: Record<string, unknown>): void {
    const timeout = input.timeout;
    if (
      timeout !== undefined &&
      (typeof timeout !== 'number' || !Number.isInteger(timeout) || timeout < 10 || timeout > 600)
    ) {
      throw new ValidationError('Invalid timeout (10 to 600 seconds expected)', 'timeout');
    }
    this.run = { startedAt: this.now() };
  }

  /** `cancel_remote_camera_calibration.fcgi`: no effect when none is running. */
  cancelCalibration(): void {
    this.settle();
    this.run = null;
  }

  /** `camera_calibration_status.fcgi`. */
  status(): CalibrationStatus {
    this.settle();
    return {
      calibrated: this.calibrated,
      discrepancy_offset: this.calibrated ? this.offset : 0,
      running: this.run !== null,
    };
  }

  /** A reboot closes the calibration screen. */
  onReboot(): void {
    this.run = null;
  }

  /** Factory reset: no calibration, no injected snapshot. */
  reset(): void {
    this.run = null;
    this.calibrated = false;
    this.offset = 0;
    this.snapshot = null;
  }

  // --- images -----------------------------------------------------------------

  /** Control panel: the image the camera "captured" last (JPEG or PNG). */
  setSnapshot(bytes: Buffer): CameraImage {
    if (bytes.length > MAX_SNAPSHOT_BYTES) {
      throw new ValidationError('Snapshot must not exceed 5 MB.', 'image');
    }
    const info = readImageInfo(bytes);
    if (info === null) {
      throw new ValidationError('Snapshot must be a JPEG or PNG image.', 'image');
    }
    this.snapshot = { bytes, mime: info.mime };
    return this.snapshot;
  }

  /** Control panel: back to the factory snapshot. */
  clearSnapshot(): void {
    this.snapshot = null;
  }

  /** `get_last_snapshot.fcgi`: the injected snapshot, else the factory JPEG. */
  lastSnapshot(): CameraImage {
    return this.snapshot ?? { bytes: BLANK_JPEG, mime: 'image/jpeg' };
  }

  /** The photo taken at an identification (`access_photo` is always a JPEG). */
  accessPhoto(): Buffer {
    return this.snapshot?.mime === 'image/jpeg' ? this.snapshot.bytes : BLANK_JPEG;
  }

  /** `save_screenshot.fcgi`: the image plus how to deliver it. */
  screenshot(input: Record<string, unknown>): CameraImage & { formatType: 'png' | 'base64' } {
    const options: ScreenshotOptions = {
      frameType: oneOf(input, 'frame_type', ['camera', 'screen', 'display'], 'camera'),
      camera: oneOf(input, 'camera', ['rgb', 'ir'], 'rgb'),
      formatType: oneOf(input, 'format_type', ['png', 'base64'], 'png'),
    };
    if (options.frameType === 'camera' && options.camera === 'rgb' && this.snapshot !== null) {
      return { ...this.snapshot, formatType: options.formatType };
    }
    const key = `${options.frameType}/${options.camera}`;
    let bytes = this.generated.get(key);
    if (bytes === undefined) {
      const seed = ['camera/rgb', 'camera/ir', 'screen/rgb', 'screen/ir', 'display/rgb', 'display/ir'].indexOf(key);
      bytes = syntheticPng(320, 240, seed + 1);
      this.generated.set(key, bytes);
    }
    return { bytes, mime: 'image/png', formatType: options.formatType };
  }
}
