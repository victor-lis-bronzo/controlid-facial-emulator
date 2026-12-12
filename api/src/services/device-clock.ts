/**
 * DeviceClock — the emulated device's wall clock.
 *
 * Wraps a base time source (default `Date.now`, injectable for tests) plus an
 * offset set by `set_system_time.fcgi`, so every service that stamps events
 * (sessions, access logs, audit log, `system_information`) shares one notion of
 * "now". `now` is an arrow property so it can be passed around as a plain
 * `() => number` (the `Clock` shape used by SessionService/SimulationService).
 *
 * The offset is persisted (when a state store is supplied) so a time set through
 * the API survives restarts in persistent mode, like the device's RTC. Uptime is
 * measured against the base (un-shifted) clock so changing the time does not
 * change the reported uptime.
 */
import type { DeviceStateRepository } from '../repositories/device-state-repository.js';

const OFFSET_KEY = 'clock_offset_ms';

export class DeviceClock {
  private offsetMs = 0;
  private bootedAt: number;

  constructor(
    private readonly base: () => number = Date.now,
    private readonly state?: DeviceStateRepository,
  ) {
    const stored = state?.get(OFFSET_KEY);
    if (stored !== undefined && Number.isFinite(Number(stored))) {
      this.offsetMs = Number(stored);
    }
    this.bootedAt = base();
  }

  /** Current device time, epoch milliseconds. */
  readonly now = (): number => this.base() + this.offsetMs;

  /** Make the device clock read `epochMs` from now on. */
  set(epochMs: number): void {
    this.offsetMs = epochMs - this.base();
    this.state?.set(OFFSET_KEY, String(this.offsetMs));
  }

  /** Drop the offset (back to the host clock). */
  reset(): void {
    this.offsetMs = 0;
    this.state?.delete(OFFSET_KEY);
  }

  /** Mark a (re)boot: uptime restarts from zero. */
  markBoot(): void {
    this.bootedAt = this.base();
  }

  /** Milliseconds since the last boot (independent of `set`). */
  uptimeMs(): number {
    return Math.max(0, this.base() - this.bootedAt);
  }
}

/** State key holding the persisted clock offset (cleared by a factory reset). */
export const CLOCK_OFFSET_KEY = OFFSET_KEY;
