/**
 * MonitorHeartbeat — the periodic `device_is_alive` of standalone mode (docs:
 * "Introdução ao Monitor"): every `monitor.alive_interval` ms the device tells
 * the Monitor it is alive, `{ access_logs, device_id, time }`.
 *
 * It is only sent in standalone mode (`general.online` off; with online mode the
 * `device_is_alive.fcgi` of the online client takes over) and only when a Monitor
 * target is configured. The interval is re-read on every tick and {@link reconfigure}
 * re-arms the timer, so a runtime `set_configuration` takes effect at once.
 */
import type { DeviceIdentityView } from './device-identity.js';
import type { DeviceIsAliveNotification } from '../shared/index.js';
import type { ConfigService } from './config-service.js';
import type { Schedule } from './device-hardware.js';
import type { PushEngine } from './push-engine.js';

const DEFAULT_INTERVAL_MS = 30_000;

export interface MonitorHeartbeatDeps {
  config: Pick<ConfigService, 'get'>;
  push: Pick<PushEngine, 'resolvePushTarget' | 'dispatch'>;
  schedule: Schedule;
  /** The reader's identity, read on every use (editable at runtime). */
  identity: Pick<DeviceIdentityView, 'deviceId'>;
  /** Device clock, epoch ms. */
  now: () => number;
}

export class MonitorHeartbeat {
  private cancel: (() => void) | null = null;
  /** Bumped on every re-arm/dispose; a stale tick never re-arms. */
  private generation = 0;

  constructor(private readonly deps: MonitorHeartbeatDeps) {}

  private async intervalMs(): Promise<number> {
    const value = Number((await this.deps.config.get('monitor', ['alive_interval'])).alive_interval);
    return Number.isFinite(value) && value > 0 ? value : DEFAULT_INTERVAL_MS;
  }

  /** (Re)start the timer from the current `monitor.alive_interval`. */
  async reconfigure(): Promise<void> {
    this.dispose();
    const generation = this.generation;
    const ms = await this.intervalMs();
    if (generation === this.generation) {
      this.arm(generation, ms);
    }
  }

  dispose(): void {
    this.generation += 1;
    this.cancel?.();
    this.cancel = null;
  }

  private arm(generation: number, ms: number): void {
    this.cancel = this.deps.schedule(() => {
      this.cancel = null;
      this.tick(generation).catch(() => undefined);
    }, ms);
  }

  private async tick(generation: number): Promise<void> {
    if (generation !== this.generation) {
      return;
    }
    try {
      await this.send();
    } catch {
      /* the heartbeat never breaks anything */
    }
    if (generation !== this.generation) {
      return;
    }
    const ms = await this.intervalMs().catch(() => DEFAULT_INTERVAL_MS);
    if (generation === this.generation) {
      this.arm(generation, ms);
    }
  }

  private async send(): Promise<void> {
    const online = (await this.deps.config.get('general', ['online'])).online;
    if (online === 1 || online === '1' || online === true) {
      return;
    }
    if ((await this.deps.push.resolvePushTarget('device_is_alive')) === null) {
      return;
    }
    const payload: DeviceIsAliveNotification = {
      access_logs: 0,
      device_id: this.deps.identity.deviceId,
      time: Math.floor(this.deps.now() / 1000),
    };
    await this.deps.push.dispatch('device_is_alive', payload);
  }
}
