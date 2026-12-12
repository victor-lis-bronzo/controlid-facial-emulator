/**
 * HidReader — the mocked OMNIKEY Reader Core (OKRC) of an iDFace Max HID:
 * its key slots, its OID parameters, the reset-to-factory state machine and
 * the last card presented to it.
 *
 * Pure in-memory state, no HTTP and no persistence (like the hardware it
 * stands for, it starts clean at every process start). Failures throw
 * {@link HidError}; the route layer maps them to `400` with the reader's
 * message, as the docs say the call "returns the error informed by the reader".
 *
 * Source: "Gerenciamento de Chaves HID" and "Módulo RFID" pages.
 */

/** A reader-reported failure (message as in the docs where they give one). */
export class HidError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'HidError';
    Object.setPrototypeOf(this, HidError.prototype);
  }
}

export type HidKeyType = 'KEK' | 'MEDIA';

interface KeySlot {
  type: HidKeyType;
  keyId: string;
  /** Plain key when it was injected in plain mode (used to verify later `kek`s). */
  plain: string | null;
}

/** Slot holding the default KEK (the examples address it as `03F000`). */
export const DEFAULT_KEK_REF = '03F000';

/** Last card shown to the HID reader (`get_hid_last_card.fcgi`). */
export interface HidCard {
  csn: string;
  pac: string;
  type: string;
  bits: number;
  custom: string;
}

/** Last Wiegand read (`get_wiegand_card_read.fcgi`). */
export interface WiegandRead {
  card_read_value: string;
  card_read_num_bits: number;
  facility_code: string;
  card_number: string;
  parities: number;
  last_read_time: string;
}

export const EMPTY_HID_CARD: HidCard = { csn: '', pac: '', type: '', bits: 0, custom: '' };

export const EMPTY_WIEGAND_READ: WiegandRead = {
  card_read_value: '',
  card_read_num_bits: 0,
  facility_code: '',
  card_number: '',
  parities: 0,
  last_read_time: '',
};

/** Most key slots / OIDs the mock keeps (a real reader has a small fixed number). */
export const MAX_HID_ENTRIES = 256;

const HEX = /^(?:[0-9a-fA-F]{2})+$/;
const OID = /^\d+(\.\d+){5}$/;
const INVALID_VALUE = 'Invalid value: must be a bool, an int or a hex string';

function requireHex(value: unknown, field: string): string {
  if (typeof value !== 'string' || !HEX.test(value)) {
    throw new HidError(`Invalid parameter '${field}': must be a hexadecimal string`);
  }
  return value.toUpperCase();
}

/** Inject parameters shared by the three injection endpoints. */
export interface InjectInput {
  key: unknown;
  kek?: unknown;
  key_id?: unknown;
  target_ref?: unknown;
  kek_ref?: unknown;
}

export class HidReader {
  private readonly slots = new Map<string, KeySlot>();
  private readonly oids = new Map<string, string>();
  private resetState: 'idle' | 'running' = 'idle';
  private card: HidCard = { ...EMPTY_HID_CARD };
  private wiegand: WiegandRead = { ...EMPTY_WIEGAND_READ };

  // --- key management -------------------------------------------------------

  /** `hid_inject_default_kek`: replaces the factory KEK (slot `03F000`). */
  injectDefaultKek(input: InjectInput): void {
    const key = requireHex(input.key, 'key');
    const plainMode = input.kek !== undefined;
    if (plainMode) {
      const kek = requireHex(input.kek, 'kek');
      const current = this.slots.get(DEFAULT_KEK_REF);
      // The factory KEK is unknown to the emulator, so only a KEK it saw in
      // plain text before can be checked.
      if (current?.plain !== undefined && current.plain !== null && current.plain !== kek) {
        throw new HidError('Key injection failed');
      }
    }
    let keyId = '';
    if (input.key_id !== undefined) {
      keyId = requireHex(input.key_id, 'key_id');
      if (keyId.length !== 16) {
        throw new HidError("Invalid parameter 'key_id': must be 8 bytes");
      }
    }
    this.slots.set(DEFAULT_KEK_REF, { type: 'KEK', keyId, plain: plainMode ? key : null });
  }

  /** `hid_inject_custom_kek` / `hid_inject_media_key`. */
  injectKey(type: HidKeyType, input: InjectInput): void {
    const target = requireHex(input.target_ref, 'target_ref');
    const kekRef = requireHex(input.kek_ref, 'kek_ref');
    const key = requireHex(input.key, 'key');
    const wrapper = this.slots.get(kekRef);
    if (wrapper?.type !== 'KEK') {
      throw new HidError('Key injection failed');
    }
    let plainMode = false;
    if (input.kek !== undefined) {
      plainMode = true;
      const kek = requireHex(input.kek, 'kek');
      if (wrapper.plain !== null && wrapper.plain !== kek) {
        throw new HidError('Key injection failed');
      }
    }
    if (!this.slots.has(target) && this.slots.size >= MAX_HID_ENTRIES) {
      throw new HidError('Key injection failed');
    }
    // Only the default-KEK operation takes a key_id: these keys have none.
    this.slots.set(target, { type, keyId: '', plain: type === 'KEK' && plainMode ? key : null });
  }

  /** `hid_get_key_info`. */
  keyInfo(targetRef: unknown): { key_type: HidKeyType; key_id: string } {
    const ref = requireHex(targetRef, 'target_ref');
    const slot = this.slots.get(ref);
    if (slot === undefined) {
      throw new HidError('Key not found');
    }
    return { key_type: slot.type, key_id: slot.keyId };
  }

  /** Occupied slots (never the keys themselves). */
  keySlots(): { ref: string; key_type: HidKeyType; key_id: string }[] {
    return [...this.slots].map(([ref, s]) => ({ ref, key_type: s.type, key_id: s.keyId }));
  }

  // --- OIDs -----------------------------------------------------------------

  /** `hid_set_oid`: the stored type follows the JSON type of `value`. */
  setOid(oid: unknown, value: unknown): void {
    const key = this.requireOid(oid);
    let hex: string;
    if (typeof value === 'boolean') {
      hex = value ? '01' : '00';
    } else if (typeof value === 'number') {
      if (!Number.isInteger(value) || value < 0 || value > 0xffffffff) {
        throw new HidError(INVALID_VALUE);
      }
      hex = value.toString(16).padStart(8, '0').toUpperCase();
    } else if (typeof value === 'string' && HEX.test(value)) {
      hex = value.toUpperCase();
    } else {
      throw new HidError(INVALID_VALUE);
    }
    if (!this.oids.has(key) && this.oids.size >= MAX_HID_ENTRIES) {
      throw new HidError('Parameter storage is full');
    }
    this.oids.set(key, hex);
  }

  /** `hid_get_oid`: the type is inferred from the byte count (1 bool, 4 int, else hex). */
  getOid(oid: unknown): boolean | number | string {
    const key = this.requireOid(oid);
    const hex = this.oids.get(key);
    if (hex === undefined) {
      throw new HidError('OID not found');
    }
    if (hex.length === 2) {
      return hex !== '00';
    }
    if (hex.length === 8) {
      return parseInt(hex, 16);
    }
    return hex;
  }

  private requireOid(oid: unknown): string {
    if (typeof oid !== 'string' || !OID.test(oid)) {
      throw new HidError("Invalid parameter 'oid': expected six dot-separated numbers");
    }
    return oid;
  }

  // --- reset ----------------------------------------------------------------

  /**
   * `hid_reset_config`. `start` (or a restored `.orco` file) begins a reset
   * that reports `running` once; the next call without `start` reports `done`.
   * The reset wipes the key slots and OIDs.
   */
  resetConfig(start: boolean): { resetting: boolean; status: 'running' | 'done' } {
    if (start) {
      if (this.resetState === 'running') {
        throw new HidError('HID reader config reset already in progress');
      }
      this.slots.clear();
      this.oids.clear();
      this.resetState = 'running';
      return { resetting: true, status: 'running' };
    }
    this.resetState = 'idle';
    return { resetting: false, status: 'done' };
  }

  // --- last card ------------------------------------------------------------

  /** Factory reset of the mock: keys, OIDs, reset state and the last cards. */
  clear(): void {
    this.slots.clear();
    this.oids.clear();
    this.resetState = 'idle';
    this.card = { ...EMPTY_HID_CARD };
    this.wiegand = { ...EMPTY_WIEGAND_READ };
  }

  presentHidCard(card: Partial<HidCard>): HidCard {
    this.card = { ...EMPTY_HID_CARD, ...card };
    return { ...this.card };
  }

  lastHidCard(): HidCard {
    return { ...this.card };
  }

  presentWiegand(read: WiegandRead): void {
    this.wiegand = { ...read };
  }

  lastWiegand(): WiegandRead {
    return { ...this.wiegand };
  }
}
