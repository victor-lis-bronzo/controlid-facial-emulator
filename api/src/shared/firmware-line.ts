/**
 * Firmware lines of the Control iD facial readers (docs: "Versões de firmware").
 *
 * V6 = iDFace (serial 0M01–0M04), V7 = iDFace Max (0X01–0X04) and V8 = both models
 * (0M05–0M08 / 0X05–0X08). Many endpoints and fields are gated by line, so the emulator
 * derives the line from the configured firmware version's major number (default: V6 for
 * `idface`, V7 for `idface-max`). Data only: no service/DB imports.
 */
import type { DeviceModel } from './config-catalog.js';

export const FIRMWARE_LINES = ['V6', 'V7', 'V8'] as const;
export type FirmwareLine = (typeof FIRMWARE_LINES)[number];

/** The line a model ships with when no firmware version is configured. */
export const DEFAULT_LINE: Record<DeviceModel, FirmwareLine> = {
  idface: 'V6',
  'idface-max': 'V7',
};

/**
 * The line for a `major.minor.patch` firmware version. A major that is not 6/7/8 falls back
 * to the model default; a V7 version on an `idface` (never shipped) is kept as is.
 */
export function firmwareLineOf(version: string, model: DeviceModel): FirmwareLine {
  const major = Number(version.split('.')[0]);
  if (major === 6) {
    return 'V6';
  }
  if (major === 7) {
    return 'V7';
  }
  if (major === 8) {
    return 'V8';
  }
  return DEFAULT_LINE[model];
}

/** Serial prefix by model and line, from the docs' serial-number table. */
export function serialPrefix(model: DeviceModel, line: FirmwareLine): string {
  const family = model === 'idface-max' ? '0X' : '0M';
  return `${family}${line === 'V8' ? '05' : '01'}`;
}
