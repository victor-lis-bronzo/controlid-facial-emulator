/**
 * Device extras of the facial readers (#173, #174): the SIP intercom, the spoken access
 * messages, the kiosk icons and the streaming logo / custom video.
 *
 * Everything is mocked: the files are opaque (never decoded or played) and a SIP call only flips
 * a flag and emits the `sip_call` Monitor notification. The files are written through to an
 * {@link AssetStorage} (`<dataDir>/assets/`) and loaded back at startup, so in persistent mode they
 * survive a restart; they are also kept in memory so the reads stay synchronous.
 */
import { NotFoundError } from '../routes/errors.js';
import { ValidationError } from '../repositories/errors.js';
import type { AssetFolder, AssetStorage } from '../repositories/asset-storage.js';
import { InMemoryAssetStorage } from '../repositories/asset-storage-memory.js';
import type { DeviceModel } from '../shared/config-catalog.js';
import type { FirmwareLine } from '../shared/firmware-line.js';
import type { ConfigService } from './config-service.js';
import type { MonitorNotifier } from './monitor-notifier.js';

/** Largest request body of a chunked upload (docs: 2 MB per request). */
export const MAX_CHUNK_BYTES = 2 * 1024 * 1024;
const MAX_AUDIO_BYTES = 5 * 1024 * 1024;
const MAX_VIDEO_BYTES = 20 * 1024 * 1024;
const MAX_ICON_BYTES = 1024 * 1024;
const MAX_KIOSK_ICONS = 4;
/** A half-finished chunked upload is dropped after this long without a new chunk. */
export const PENDING_UPLOAD_TTL_MS = 10 * 60 * 1000;

export const ACCESS_AUDIO_EVENTS = ['not_identified', 'authorized', 'not_authorized', 'use_mask'] as const;
export type AccessAudioEvent = (typeof ACCESS_AUDIO_EVENTS)[number];

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const KIOSK_ICON_NAME = /^[A-Za-z0-9._-]{1,64}\.(png|jpe?g|svg)$/i;
const ICON_TYPES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  svg: 'image/svg+xml',
};

/** SIP status codes the docs list (SIP standard). */
export const SIP_STATUS = { disabled: -1, connected: 200 } as const;

export interface ExtrasDeps {
  config: Pick<ConfigService, 'get'>;
  notifier: Pick<MonitorNotifier, 'sipCall'>;
  deviceModel: DeviceModel;
  /** Where the files are kept; defaults to an in-memory store (nothing survives the instance). */
  storage?: AssetStorage;
  firmwareLine: FirmwareLine;
  /** The SIP intercom: included on the Max, Pro-only on the iDFace. */
  sipEnabled: () => boolean;
  /** Clock (ms) used to expire stale chunked uploads; defaults to `Date.now`. */
  now?: () => number;
  /** How long a half-finished chunked upload is kept; defaults to {@link PENDING_UPLOAD_TTL_MS}. */
  pendingTtlMs?: number;
}

function positiveInt(value: unknown, field: string): number {
  const n = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : Number.NaN;
  if (!Number.isSafeInteger(n) || n < 1) {
    throw new ValidationError(`Query parameter '${field}' must be an integer of at least 1.`, field);
  }
  return n;
}

/** Where each single-file slot lives on disk (`assets/<folder>/<name>`). */
const SLOT_FILES: Record<string, { folder: AssetFolder; name: string }> = {
  streaming_logo: { folder: 'streaming-logo', name: 'logo.png' },
  custom_video: { folder: 'custom-video', name: 'video.mp4' },
  phone_icon: { folder: 'phone-icon', name: 'icon.png' },
  pjsip_audio: { folder: 'sip-audio', name: 'message.wav' },
  ...Object.fromEntries(
    ACCESS_AUDIO_EVENTS.map((event) => [`access_audio:${event}`, { folder: 'access-audio', name: `${event}.wav` }]),
  ),
};

export class ExtrasService {
  private readonly storage: AssetStorage;
  private inCall = false;
  private readonly files = new Map<string, Buffer>();
  private readonly pending = new Map<string, { total: number; chunks: Map<number, Buffer>; touchedAt: number }>();
  private readonly kioskIcons = new Map<string, Buffer>();
  private customVideo: { enabled: boolean; name: string } = { enabled: false, name: '' };

  constructor(private readonly deps: ExtrasDeps) {
    this.storage = deps.storage ?? new InMemoryAssetStorage();
    for (const [key, slot] of Object.entries(SLOT_FILES)) {
      const stored = this.storage.list(slot.folder).find((file) => file.name === slot.name);
      if (stored !== undefined) {
        this.files.set(key, stored.bytes);
      }
    }
    for (const icon of this.storage.list('kiosk-icons')) {
      if (this.kioskIcons.size < MAX_KIOSK_ICONS && KIOSK_ICON_NAME.test(icon.name)) {
        this.kioskIcons.set(icon.name, icon.bytes);
      }
    }
  }

  /** Write a single-file slot through to the storage, then to memory. */
  private putFile(key: string, bytes: Buffer): void {
    const slot = SLOT_FILES[key];
    if (slot !== undefined) {
      this.storage.save(slot.folder, slot.name, bytes);
    }
    this.files.set(key, bytes);
  }

  private dropFile(key: string): void {
    const slot = SLOT_FILES[key];
    if (slot !== undefined) {
      this.storage.delete(slot.folder, slot.name);
    }
    this.files.delete(key);
  }

  /** A reboot ends the call and drops half-finished uploads; a factory reset forgets the files. */
  onReboot(): void {
    this.inCall = false;
    this.pending.clear();
  }

  reset(): void {
    this.onReboot();
    this.storage.clear();
    this.files.clear();
    this.kioskIcons.clear();
    this.customVideo = { enabled: false, name: '' };
  }

  // --- chunked uploads ------------------------------------------------------------

  /**
   * One chunk of a chunked upload (`current` / `total`, both 1-based). Returns the whole file
   * once the last chunk arrived, `null` while more are expected.
   */
  private addChunk(
    slot: string,
    query: Record<string, unknown>,
    chunk: Buffer,
    maxBytes: number,
  ): Buffer | null {
    const current = positiveInt(query.current, 'current');
    const total = positiveInt(query.total, 'total');
    if (current > total) {
      throw new ValidationError("Query parameter 'current' must not exceed 'total'.", 'current');
    }
    if (chunk.length > MAX_CHUNK_BYTES) {
      throw new ValidationError('Each chunk must be at most 2 MB.', 'current');
    }
    const maxChunks = Math.ceil(maxBytes / MAX_CHUNK_BYTES);
    if (total > maxChunks) {
      throw new ValidationError(
        `Query parameter 'total' must be at most ${String(maxChunks)} for this upload.`,
        'total',
      );
    }
    const now = (this.deps.now ?? Date.now)();
    this.expirePending(now);
    let entry = this.pending.get(slot);
    if (current === 1 || entry === undefined || entry.total !== total) {
      entry = { total, chunks: new Map(), touchedAt: now };
      this.pending.set(slot, entry);
    }
    entry.chunks.set(current, chunk);
    entry.touchedAt = now;
    let accumulated = 0;
    for (const part of entry.chunks.values()) {
      accumulated += part.length;
    }
    if (accumulated > maxBytes) {
      this.pending.delete(slot);
      throw new ValidationError(`The file must be smaller than ${String(maxBytes / (1024 * 1024))} MB.`, 'total');
    }
    if (entry.chunks.size < total) {
      return null;
    }
    this.pending.delete(slot);
    const parts: Buffer[] = [];
    for (let index = 1; index <= total; index += 1) {
      const part = entry.chunks.get(index);
      if (part === undefined) {
        throw new ValidationError(`Chunk ${String(index)} of ${String(total)} is missing.`, 'current');
      }
      parts.push(part);
    }
    const whole = Buffer.concat(parts);
    if (whole.length > maxBytes) {
      throw new ValidationError(`The file must be smaller than ${String(maxBytes / (1024 * 1024))} MB.`, 'total');
    }
    return whole;
  }

  /** Drop the half-finished uploads that did not receive a chunk within the TTL. */
  private expirePending(now: number): void {
    const ttl = this.deps.pendingTtlMs ?? PENDING_UPLOAD_TTL_MS;
    for (const [slot, entry] of this.pending) {
      if (now - entry.touchedAt >= ttl) {
        this.pending.delete(slot);
      }
    }
  }

  // --- SIP intercom ---------------------------------------------------------------

  private requireSip(): void {
    if (!this.deps.sipEnabled()) {
      throw new ValidationError('The SIP intercom requires the Pro licence on the iDFace.', 'sip');
    }
  }

  private async sipConfigured(): Promise<boolean> {
    const pjsip = await this.deps.config.get('pjsip', ['enabled']);
    return pjsip.enabled === 1 || pjsip.enabled === '1';
  }

  /** `make_sip_call.fcgi` / `make_sip_conference.fcgi`: the call only starts when SIP is enabled. */
  async makeCall(input: Record<string, unknown>, conference: boolean): Promise<void> {
    this.requireSip();
    const { target } = input;
    if (target !== undefined && typeof target !== 'string') {
      throw new ValidationError("Field 'target' must be a string.", 'target');
    }
    if (!conference && (typeof target !== 'string' || target === '')) {
      throw new ValidationError("Field 'target' is required.", 'target');
    }
    if (await this.sipConfigured()) {
      this.inCall = true;
      this.deps.notifier.sipCall();
    }
  }

  finalizeCall(): void {
    this.requireSip();
    this.inCall = false;
  }

  async sipStatus(): Promise<{ status: number; in_call: boolean }> {
    this.requireSip();
    return {
      status: (await this.sipConfigured()) ? SIP_STATUS.connected : SIP_STATUS.disabled,
      in_call: this.inCall,
    };
  }

  /** `set_pjsip_audio_message.fcgi` (chunked WAV, < 5 MB). */
  setSipAudio(query: Record<string, unknown>, chunk: Buffer): void {
    this.requireSip();
    const whole = this.addChunk('pjsip_audio', query, chunk, MAX_AUDIO_BYTES);
    if (whole !== null) {
      this.putFile('pjsip_audio', whole);
    }
  }

  getSipAudio(): Buffer {
    this.requireSip();
    return this.file('pjsip_audio', 'No custom SIP audio message is set.');
  }

  hasSipAudio(): { file_exists: boolean } {
    this.requireSip();
    return { file_exists: this.files.has('pjsip_audio') };
  }

  setPhoneIcon(bytes: Buffer): void {
    this.requireSip();
    this.putFile('phone_icon', this.png(bytes, 'phone icon'));
  }

  getPhoneIcon(): Buffer {
    this.requireSip();
    return this.file('phone_icon', 'No custom phone icon is set.');
  }

  removePhoneIcon(): void {
    this.requireSip();
    this.dropFile('phone_icon');
  }

  // --- spoken access messages -----------------------------------------------------

  private accessEvent(value: unknown): AccessAudioEvent {
    if (typeof value !== 'string' || !(ACCESS_AUDIO_EVENTS as readonly string[]).includes(value)) {
      throw new ValidationError(`'event' must be one of ${ACCESS_AUDIO_EVENTS.join(', ')}.`, 'event');
    }
    return value as AccessAudioEvent;
  }

  setAccessAudio(query: Record<string, unknown>, chunk: Buffer): void {
    const event = this.accessEvent(query.event);
    const whole = this.addChunk(`access_audio:${event}`, query, chunk, MAX_AUDIO_BYTES);
    if (whole !== null) {
      this.putFile(`access_audio:${event}`, whole);
    }
  }

  getAccessAudio(event: unknown): Buffer {
    const name = this.accessEvent(event);
    return this.file(`access_audio:${name}`, `No custom audio message is set for '${name}'.`);
  }

  hasAccessAudio(): Record<AccessAudioEvent, boolean> {
    return {
      not_identified: this.files.has('access_audio:not_identified'),
      authorized: this.files.has('access_audio:authorized'),
      not_authorized: this.files.has('access_audio:not_authorized'),
      use_mask: this.files.has('access_audio:use_mask'),
    };
  }

  // --- kiosk icons ------------------------------------------------------------------

  /** Kiosk mode: iDFace Max (V7), or any V8 device. */
  private requireKiosk(): void {
    if (this.deps.deviceModel !== 'idface-max' && this.deps.firmwareLine !== 'V8') {
      throw new NotFoundError('Kiosk mode is not available on this device.');
    }
  }

  kioskIconList(): { icons: { filename: string }[]; max_files: number } {
    this.requireKiosk();
    return {
      icons: [...this.kioskIcons.keys()].map((filename) => ({ filename })),
      max_files: MAX_KIOSK_ICONS,
    };
  }

  private iconName(value: unknown): string {
    if (typeof value !== 'string' || !KIOSK_ICON_NAME.test(value)) {
      throw new ValidationError(
        "Query parameter 'filename' must be a .png, .jpg, .jpeg or .svg file name.",
        'filename',
      );
    }
    return value;
  }

  getKioskIcon(filename: unknown): { bytes: Buffer; mime: string } {
    this.requireKiosk();
    const name = this.iconName(filename);
    const bytes = this.kioskIcons.get(name);
    if (bytes === undefined) {
      throw new NotFoundError(`Kiosk icon '${name}' does not exist.`);
    }
    return { bytes, mime: ICON_TYPES[name.split('.').pop()?.toLowerCase() ?? ''] ?? 'application/octet-stream' };
  }

  setKioskIcon(filename: unknown, bytes: Buffer): { success: true; filename: string } {
    this.requireKiosk();
    const name = this.iconName(filename);
    if (bytes.length > MAX_ICON_BYTES) {
      throw new ValidationError('The icon must be at most 1 MB.', 'filename');
    }
    this.checkIconContent(name, bytes);
    if (!this.kioskIcons.has(name) && this.kioskIcons.size >= MAX_KIOSK_ICONS) {
      throw new ValidationError(`The limit of ${String(MAX_KIOSK_ICONS)} kiosk icons was reached.`, 'filename');
    }
    this.storage.save('kiosk-icons', name, bytes);
    this.kioskIcons.set(name, bytes);
    return { success: true, filename: name };
  }

  /** The bytes must be what the extension says; an SVG must carry no script. */
  private checkIconContent(name: string, bytes: Buffer): void {
    const ext = name.split('.').pop()?.toLowerCase() ?? '';
    if (ext === 'png') {
      this.png(bytes, 'kiosk icon');
    } else if (ext === 'jpg' || ext === 'jpeg') {
      if (bytes.length < 3 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) {
        throw new ValidationError('The kiosk icon must be a JPEG image.', 'filename');
      }
    } else {
      const text = bytes.toString('utf8');
      if (!/<svg[\s>]/i.test(text)) {
        throw new ValidationError('The kiosk icon must be an SVG image.', 'filename');
      }
      if (/<\s*script/i.test(text) || /\son[a-z]+\s*=/i.test(text) || /javascript:/i.test(text)) {
        throw new ValidationError('The SVG icon must not contain scripts or event handlers.', 'filename');
      }
    }
  }

  deleteKioskIcon(filename: unknown): { success: true } {
    this.requireKiosk();
    const name = this.iconName(filename);
    this.storage.delete('kiosk-icons', name);
    this.kioskIcons.delete(name);
    return { success: true };
  }

  // --- streaming --------------------------------------------------------------------

  getStreamingLogo(): Buffer {
    return this.file('streaming_logo', 'No custom streaming logo is set.');
  }

  setStreamingLogo(bytes: Buffer): void {
    this.putFile('streaming_logo', this.png(bytes, 'streaming logo'));
  }

  removeStreamingLogo(): void {
    this.dropFile('streaming_logo');
  }

  private requireVideo(): void {
    if (this.deps.firmwareLine === 'V6') {
      throw new NotFoundError('Custom videos are not available on firmware V6.');
    }
  }

  /** `send_video.fcgi` (V7/V8): MP4 chunks, 20 MB at most. */
  sendVideo(query: Record<string, unknown>, chunk: Buffer): void {
    this.requireVideo();
    const whole = this.addChunk('custom_video', query, chunk, MAX_VIDEO_BYTES);
    if (whole !== null) {
      this.putFile('custom_video', whole);
    }
  }

  setCustomVideo(input: Record<string, unknown>): void {
    this.requireVideo();
    const enabled = input.custom_video_enabled;
    if (enabled !== 0 && enabled !== 1 && enabled !== true && enabled !== false) {
      throw new ValidationError("Field 'custom_video_enabled' must be 0 or 1.", 'custom_video_enabled');
    }
    if (input.video_name !== undefined && typeof input.video_name !== 'string') {
      throw new ValidationError("Field 'video_name' must be a string.", 'video_name');
    }
    this.customVideo = {
      enabled: enabled === 1 || enabled === true,
      name: typeof input.video_name === 'string' ? input.video_name : this.customVideo.name,
    };
  }

  removeCustomVideo(): void {
    this.requireVideo();
    this.dropFile('custom_video');
    this.customVideo = { enabled: false, name: '' };
  }

  // --- helpers ----------------------------------------------------------------------

  private file(key: string, missing: string): Buffer {
    const bytes = this.files.get(key);
    if (bytes === undefined) {
      throw new NotFoundError(missing);
    }
    return bytes;
  }

  private png(bytes: Buffer, what: string): Buffer {
    if (bytes.length < PNG.length || !bytes.subarray(0, PNG.length).equals(PNG)) {
      throw new ValidationError(`The ${what} must be a PNG image.`, 'image');
    }
    if (bytes.length > MAX_ICON_BYTES) {
      throw new ValidationError(`The ${what} must be at most 1 MB.`, 'image');
    }
    return bytes;
  }
}
