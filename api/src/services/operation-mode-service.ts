/**
 * OperationModeService — the device's current operation mode and the
 * `operation_mode` monitor notification (docs: "Estado online").
 *
 * The docs name one mode (`0` / `DEFAULT`) and say the device leaves it for
 * contingency when the online server is unreachable; the contingency mode's
 * number and name are not documented, so the emulator uses `1` / `CONTINGENCY`
 * (documented divergence). A notification goes out when the mode changes (the
 * control panel's `/api/operation-mode` stands for the unreachable server) or
 * when `general.exception_mode` changes, and once at start-up with
 * `last_offline: 0`. State is in memory: the device always boots in `DEFAULT`.
 */
import type { ConfigService } from './config-service.js';
import type { MonitorNotifier } from './monitor-notifier.js';

export const OPERATION_MODES = {
  DEFAULT: { mode: 0, name: 'DEFAULT' },
  CONTINGENCY: { mode: 1, name: 'CONTINGENCY' },
} as const;

export type OperationModeName = keyof typeof OPERATION_MODES;

export interface OperationModeDeps {
  notifier: Pick<MonitorNotifier, 'operationMode'>;
  config: Pick<ConfigService, 'get'>;
  /** Device clock, epoch ms. */
  now: () => number;
}

export class OperationModeService {
  private current: OperationModeName = 'DEFAULT';
  private lastOffline = 0;

  constructor(private readonly deps: OperationModeDeps) {}

  /** What `/api/operation-mode` reports. */
  state(): { mode: number; mode_name: string; last_offline: number } {
    const { mode, name } = OPERATION_MODES[this.current];
    return { mode, mode_name: name, last_offline: this.lastOffline };
  }

  private async exceptionMode(): Promise<string> {
    const value = (await this.deps.config.get('general', ['exception_mode'])).exception_mode;
    return typeof value === 'string' ? value : 'none';
  }

  private async announce(): Promise<void> {
    const { mode, name } = OPERATION_MODES[this.current];
    this.deps.notifier.operationMode({
      mode,
      modeName: name,
      lastOffline: this.lastOffline,
      exceptionMode: await this.exceptionMode(),
    });
  }

  /** Start-up (and reboot): the device comes up in `DEFAULT` and says so, with `last_offline: 0`. */
  async announceBoot(): Promise<void> {
    this.current = 'DEFAULT';
    this.lastOffline = 0;
    await this.announce();
  }

  /** A reboot brings the device back up: `DEFAULT`, announced like a start-up. */
  onReboot(): void {
    this.announceBoot().catch(() => undefined);
  }

  /** Factory reset: back to `DEFAULT`, silently. */
  reset(): void {
    this.current = 'DEFAULT';
    this.lastOffline = 0;
  }

  /** Enter / leave a mode; a notification goes out only when it really changes. */
  async setMode(name: OperationModeName): Promise<void> {
    if (name === this.current) {
      return;
    }
    if (name === 'CONTINGENCY') {
      this.lastOffline = Math.floor(this.deps.now() / 1000);
    }
    this.current = name;
    await this.announce();
  }

  /** `set_configuration` changed `general.exception_mode` (the notification carries it). */
  async exceptionModeChanged(previous: string): Promise<void> {
    if ((await this.exceptionMode()) !== previous) {
      await this.announce();
    }
  }
}
