import { describe, it, expect } from 'vitest';
import { createDb } from '../db/connection.js';
import { DeviceStateRepository } from '../repositories/device-state-repository.js';
import { DeviceClock } from './device-clock.js';
import { AuditService, MAX_AUDIT_ROWS } from './audit-service.js';

describe('DeviceClock', () => {
  it('follows the base clock until set, then keeps ticking from the new time', () => {
    let base = 1_000_000;
    const clock = new DeviceClock(() => base);
    expect(clock.now()).toBe(1_000_000);

    clock.set(5_000_000);
    expect(clock.now()).toBe(5_000_000);
    base += 2_000;
    expect(clock.now()).toBe(5_002_000);

    clock.reset();
    expect(clock.now()).toBe(base);
  });

  it('uptime is independent of set(), and markBoot() restarts it', () => {
    let base = 0;
    const clock = new DeviceClock(() => base);
    base = 10_000;
    clock.set(999_999_999);
    expect(clock.uptimeMs()).toBe(10_000);
    clock.markBoot();
    base = 12_500;
    expect(clock.uptimeMs()).toBe(2_500);
  });

  it('persists the offset in the state store', () => {
    const db = createDb({ mode: 'ephemeral' });
    const state = new DeviceStateRepository(db);
    const base = (): number => 1_000;
    new DeviceClock(base, state).set(9_000);
    expect(new DeviceClock(base, state).now()).toBe(9_000);
  });
});

describe('AuditService', () => {
  it('records entries stamped with the injected clock and filters by category', () => {
    const db = createDb({ mode: 'ephemeral' });
    let t = 100;
    const audit = new AuditService(db, () => t);
    audit.record('boot', 'System boot');
    t = 200;
    audit.record('config', 'general.beep_enabled');
    t = 300;
    audit.record('time', 'System time changed');

    expect(audit.list(['config', 'boot']).map((e) => [e.time, e.category])).toEqual([
      [100, 'boot'],
      [200, 'config'],
    ]);
    expect(audit.list([])).toEqual([]);
  });

  it('keeps only the most recent rows when the limit is smaller than the log', () => {
    const db = createDb({ mode: 'ephemeral' });
    const audit = new AuditService(db, () => 1);
    for (let i = 0; i < 5; i += 1) {
      audit.record('api', `call ${String(i)}`);
    }
    expect(audit.list(['api'], 2).map((e) => e.message)).toEqual(['call 3', 'call 4']);
    expect(MAX_AUDIT_ROWS).toBe(25000);
  });
});
