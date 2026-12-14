/**
 * Face capacity (licence) tiers of the facial readers (docs: "Atualização iDFace" /
 * "Atualização iDFace Max").
 *
 * - iDFace: Lite 3,000 faces (no SIP intercom); Pro 10k (V6/V8), 15k and 30k (need the 10k licence).
 * - iDFace Max: Lite 10,000 faces (SIP included); Pro 20k (V7 only, the enrolment photo is kept),
 *   50k and 100k (V7/V8, no photo kept).
 *
 * The licence password is mocked (any non-empty string). Upgrading or switching mode wipes
 * the data and reboots, as the device does. State lives in `device_state`.
 */
import type { DeviceStateRepository } from '../repositories/device-state-repository.js';
import type { DeviceModel } from '../shared/config-catalog.js';
import type { FirmwareLine } from '../shared/firmware-line.js';
import { ValidationError } from './config-service.js';

export const PRO_MODES = ['10k', '15k', '30k', '20k', '50k', '100k'] as const;
export type ProMode = (typeof PRO_MODES)[number];

const FACES: Record<ProMode, number> = {
  '10k': 10_000,
  '15k': 15_000,
  '30k': 30_000,
  '20k': 20_000,
  '50k': 50_000,
  '100k': 100_000,
};
const LITE_FACES: Record<DeviceModel, number> = { idface: 3_000, 'idface-max': 10_000 };

/** Documented upgrade endpoint per tier. */
export const UPGRADE_ENDPOINTS: Record<string, ProMode> = {
  upgrade_ten_thousand_face_templates: '10k',
  upgrade_fifteen_thousand_face_templates: '15k',
  upgrade_thirty_thousand_face_templates: '30k',
  upgrade_twenty_thousand_face_templates: '20k',
  upgrade_fifty_thousand_face_templates: '50k',
  upgrade_hundred_thousand_face_templates: '100k',
};

const LICENSES_KEY = 'pro_licenses';
const MODE_KEY = 'pro_operation_mode';

/** Tiers a model can hold, with the firmware lines that offer each. */
function offered(model: DeviceModel, line: FirmwareLine): ProMode[] {
  if (model === 'idface') {
    return line === 'V7' ? [] : ['10k', '15k', '30k'];
  }
  return line === 'V7' ? ['20k', '50k', '100k'] : line === 'V8' ? ['50k', '100k'] : [];
}

export interface CapacityDeps {
  state: DeviceStateRepository;
  deviceModel: DeviceModel;
  firmwareLine: FirmwareLine;
  /** Wipes user data and reboots (a factory reset that keeps the configuration). */
  wipeAndReboot: () => Promise<void>;
}

export class CapacityService {
  constructor(private readonly deps: CapacityDeps) {}

  private licenses(): ProMode[] {
    const raw = this.deps.state.get(LICENSES_KEY);
    return raw === undefined || raw === '' ? [] : (raw.split(',') as ProMode[]);
  }

  /** The active Pro mode, or `null` on the Lite tier. */
  mode(): ProMode | null {
    const mode = this.deps.state.get(MODE_KEY);
    return mode === undefined || mode === '' ? null : (mode as ProMode);
  }

  /** Faces the device holds now (`biometrics.max_num_records`). */
  maxFaces(): number {
    const mode = this.mode();
    return mode === null ? LITE_FACES[this.deps.deviceModel] : FACES[mode];
  }

  /** Most faces the device could hold with every offered upgrade (`max_possible_num_records`). */
  maxPossibleFaces(): number {
    const all = offered(this.deps.deviceModel, this.deps.firmwareLine).map((m) => FACES[m]);
    return Math.max(LITE_FACES[this.deps.deviceModel], ...all);
  }

  /** The SIP intercom: included on the Max, Pro-only on the iDFace. */
  sipEnabled(): boolean {
    return this.deps.deviceModel === 'idface-max' || this.mode() !== null;
  }

  /** Photos are not kept in the 50k / 100k modes (docs). */
  keepsPhoto(): boolean {
    const mode = this.mode();
    return mode !== '50k' && mode !== '100k';
  }

  /** `upgrade_*_face_templates.fcgi`: licence a tier (mock password), wipe and reboot. */
  async upgrade(tier: ProMode, input: Record<string, unknown>): Promise<void> {
    if (typeof input.password !== 'string' || input.password === '') {
      throw new ValidationError("Field 'password' (licence password) is required.", 'password');
    }
    this.assertOffered(tier);
    if ((tier === '15k' || tier === '30k') && !this.licenses().includes('10k')) {
      throw new ValidationError(`The ${tier} upgrade requires the 10k licence first.`, 'password');
    }
    const licenses = new Set(this.licenses());
    licenses.add(tier);
    this.deps.state.set(LICENSES_KEY, [...licenses].join(','));
    this.deps.state.set(MODE_KEY, tier);
    await this.deps.wipeAndReboot();
  }

  /** `set_pro_operation_mode_and_reboot.fcgi`: switch between licensed tiers. */
  async setMode(input: Record<string, unknown>): Promise<void> {
    const mode = input.pro_operation_mode;
    if (typeof mode !== 'string' || !(PRO_MODES as readonly string[]).includes(mode)) {
      throw new ValidationError(
        `Field 'pro_operation_mode' must be one of ${PRO_MODES.join(', ')}.`,
        'pro_operation_mode',
      );
    }
    this.assertOffered(mode as ProMode);
    if (!this.licenses().includes(mode as ProMode)) {
      throw new ValidationError(`The ${mode} mode is not licensed on this device.`, 'pro_operation_mode');
    }
    this.deps.state.set(MODE_KEY, mode);
    await this.deps.wipeAndReboot();
  }

  /**
   * A factory reset without `keep_all_config`: the licences survive, only the active mode returns to
   * the licensed default (the Lite tier). Docs do not say otherwise.
   */
  resetMode(): void {
    this.deps.state.delete(MODE_KEY);
  }

  private assertOffered(tier: ProMode): void {
    if (!offered(this.deps.deviceModel, this.deps.firmwareLine).includes(tier)) {
      throw new ValidationError(
        `The ${tier} mode is not available on this device (${this.deps.deviceModel}, firmware ${this.deps.firmwareLine}).`,
        'pro_operation_mode',
      );
    }
  }
}
