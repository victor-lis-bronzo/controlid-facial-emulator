/** Device identity and licence rules derived from `system_information.fcgi`. */

export type FirmwareLine = 'V6' | 'V7' | 'V8';
export type TierId = '10k' | '15k' | '30k' | '20k' | '50k' | '100k';

export interface SystemInformation {
  version?: string;
  serial?: string;
  device_id?: string;
  device_name?: string;
  device_two_names?: string;
  online?: boolean;
  biometrics?: { max_num_records?: number; max_possible_num_records?: number };
  network?: Record<string, unknown>;
}

export interface DeviceInfo {
  model: string;
  isMax: boolean;
  line: FirmwareLine;
  version: string;
  serial: string;
  deviceId: string;
  ip: string;
  online: boolean;
  maxFaces: number;
  maxPossibleFaces: number;
  network: Record<string, unknown>;
}

export function parseDeviceInfo(raw: SystemInformation): DeviceInfo {
  const model = raw.device_two_names ?? raw.device_name ?? 'iDFace';
  const isMax = /max/i.test(model);
  const major = Number((raw.version ?? '').split('.')[0]);
  const line: FirmwareLine = major === 6 ? 'V6' : major === 7 ? 'V7' : major === 8 ? 'V8' : isMax ? 'V7' : 'V6';
  const network = raw.network ?? {};
  return {
    model,
    isMax,
    line,
    version: raw.version ?? '',
    serial: raw.serial ?? '',
    deviceId: raw.device_id ?? '',
    ip: String(network.ip ?? ''),
    online: raw.online === true,
    maxFaces: raw.biometrics?.max_num_records ?? 0,
    maxPossibleFaces: raw.biometrics?.max_possible_num_records ?? 0,
    network,
  };
}

export const LITE_FACES = { idface: 3000, max: 10000 } as const;

export function liteFaces(info: DeviceInfo): number {
  return info.isMax ? LITE_FACES.max : LITE_FACES.idface;
}

export function isLite(info: DeviceInfo): boolean {
  return info.maxFaces === liteFaces(info);
}

/** `Lite`, or `Pro 20k` for a licensed tier. */
export function licenseLabel(info: DeviceInfo): string {
  return isLite(info) ? 'Lite' : `Pro ${String(info.maxFaces / 1000)}k`;
}

export interface Tier {
  id: TierId;
  faces: number;
  endpoint: string;
  note: string;
}

const TIERS: Record<TierId, Tier> = {
  '10k': { id: '10k', faces: 10_000, endpoint: 'upgrade_ten_thousand_face_templates', note: 'Pro' },
  '15k': {
    id: '15k',
    faces: 15_000,
    endpoint: 'upgrade_fifteen_thousand_face_templates',
    note: 'Pro · requer a licença de 10k',
  },
  '30k': {
    id: '30k',
    faces: 30_000,
    endpoint: 'upgrade_thirty_thousand_face_templates',
    note: 'Pro · requer a licença de 10k',
  },
  '20k': {
    id: '20k',
    faces: 20_000,
    endpoint: 'upgrade_twenty_thousand_face_templates',
    note: 'Pro · somente firmware V7',
  },
  '50k': {
    id: '50k',
    faces: 50_000,
    endpoint: 'upgrade_fifty_thousand_face_templates',
    note: 'Pro · sem fotos originais',
  },
  '100k': {
    id: '100k',
    faces: 100_000,
    endpoint: 'upgrade_hundred_thousand_face_templates',
    note: 'Pro · sem fotos originais',
  },
};

/** Tiers the model offers on its firmware line (mirrors the API). */
export function offeredTiers(info: DeviceInfo): Tier[] {
  const ids: TierId[] = !info.isMax
    ? info.line === 'V7'
      ? []
      : ['10k', '15k', '30k']
    : info.line === 'V7'
      ? ['20k', '50k', '100k']
      : info.line === 'V8'
        ? ['50k', '100k']
        : [];
  return ids.map((id) => TIERS[id]);
}

/** The SIP intercom comes with the Max; the iDFace needs a Pro licence. */
export function sipAvailable(info: DeviceInfo): boolean {
  return info.isMax || !isLite(info);
}
