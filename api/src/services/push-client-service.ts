/**
 * PushClientService — the device side of Push mode (docs: "Introdução ao
 * Push"). While `push_server.push_remote_address` is set the device asks
 * `GET <server>/push` for a command every `push_request_period` seconds, runs it
 * against its own `.fcgi` routes and answers on `POST <server>/result`. After a
 * command it asks again at once, so commands can be chained.
 */
import type { DeviceIdentityView } from './device-identity.js';
import { randomUUID } from 'node:crypto';
import type { ConfigService } from './config-service.js';
import { jsonObject, serverUrl, type DeviceHttpFn } from './device-http.js';
import type { Schedule } from './device-hardware.js';
import type { InterceptionLogger } from './interception-logger.js';
import type { SessionService } from './session-service.js';

/** A request to one of the device's own routes. */
export interface LocalRequest {
  method: 'GET' | 'POST';
  url: string;
  contentType?: string;
  payload?: string | Buffer;
}

export interface LocalResponse {
  statusCode: number;
  contentType: string;
  body: Buffer;
}

/** Runs a request against the device's own HTTP routes (wired by the app). */
export type LocalExecutor = (request: LocalRequest) => Promise<LocalResponse>;

interface CommandResult {
  success: boolean;
  /** Parsed JSON, text, or Base64 for binary answers. */
  response: unknown;
}

export interface PushPollOutcome {
  /** `disabled`: no server configured; `idle`: nothing to do; `failed`: server unreachable. */
  status: 'disabled' | 'idle' | 'executed' | 'failed';
  uuid?: string;
  /** Commands run (a batch runs several). */
  commands?: number;
  /** Whether the server accepted the result. */
  reported?: boolean;
}

export interface PushClientDeps {
  config: Pick<ConfigService, 'get'>;
  sessions: Pick<SessionService, 'issue' | 'revoke'>;
  logger: Pick<InterceptionLogger, 'recordOutbound'>;
  http: DeviceHttpFn;
  schedule: Schedule;
  /** The reader's identity, read on every use (editable at runtime). */
  identity: Pick<DeviceIdentityView, 'deviceId'>;
  /** Wait the full `push_request_period` after an executed command too (default: poll again at once). */
  strictPeriod?: boolean;
}

interface Settings {
  address: string;
  timeoutMs: number;
  periodMs: number;
}

const ENDPOINT = /^\/?([a-z0-9_]+)(\.fcgi)?$/i;

function positive(value: unknown, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export class PushClientService {
  private executor: LocalExecutor | null = null;
  private cancelTimer: (() => void) | null = null;
  /** Bumped whenever the loop restarts or stops; a stale loop never re-arms. */
  private generation = 0;
  private lastFailed = false;
  /** A server is configured and the loop is running. */
  private active = false;
  private polling: Promise<PushPollOutcome> | null = null;

  constructor(private readonly deps: PushClientDeps) {}

  setExecutor(executor: LocalExecutor): void {
    this.executor = executor;
  }

  private async settings(): Promise<Settings> {
    const config = await this.deps.config.get('push_server');
    return {
      address: String(config.push_remote_address ?? '').trim(),
      timeoutMs: positive(config.push_request_timeout, 5000),
      periodMs: positive(config.push_request_period, 60) * 1000,
    };
  }

  // --- loop -------------------------------------------------------------------

  private stop(): void {
    this.generation += 1;
    this.active = false;
    this.cancelTimer?.();
    this.cancelTimer = null;
  }

  private arm(generation: number, ms: number): void {
    this.cancelTimer = this.deps.schedule(() => {
      this.cancelTimer = null;
      this.tick(generation).catch(() => undefined);
    }, ms);
  }

  private async tick(generation: number): Promise<void> {
    if (generation !== this.generation) {
      return;
    }
    let outcome: PushPollOutcome = { status: 'failed' };
    try {
      outcome = await this.poll();
    } finally {
      if (generation === this.generation && outcome.status !== 'disabled') {
        const { periodMs } = await this.settings();
        // The configuration may have changed while it was being read.
        if (generation === this.generation) {
          this.arm(generation, outcome.status === 'executed' && this.deps.strictPeriod !== true ? 0 : periodMs);
        }
      }
    }
  }

  /** (Re)start polling with the current configuration; stops when there is no server. */
  async reconfigure(): Promise<void> {
    this.stop();
    const generation = this.generation;
    const { address, periodMs } = await this.settings();
    if (address !== '' && generation === this.generation) {
      this.active = true;
      this.arm(generation, periodMs);
    }
  }

  /** Restart once the reboot / reset in progress is over. */
  private restartLater(): void {
    const wasActive = this.active;
    this.stop();
    if (!wasActive) {
      return;
    }
    this.active = true;
    this.cancelTimer = this.deps.schedule(() => {
      this.cancelTimer = null;
      this.reconfigure().catch(() => undefined);
    }, 0);
  }

  onReboot(): void {
    this.restartLater();
  }

  reset(): void {
    this.restartLater();
  }

  dispose(): void {
    this.stop();
  }

  // --- one round --------------------------------------------------------------

  private async log(
    method: string,
    target: string,
    body: string,
    success: boolean,
    statusCode?: number,
  ): Promise<void> {
    await this.deps.logger.recordOutbound({
      method,
      path: target,
      body,
      truncated: false,
      outcome: success ? 'success' : 'failure',
      statusCode,
      attempts: 1,
      ...(success ? {} : {
        failureCategory: statusCode === undefined ? ('unreachable' as const) : ('http_error' as const),
      }),
    });
  }

  /** Ask the server once. Concurrent calls share the round in progress. */
  poll(): Promise<PushPollOutcome> {
    this.polling ??= this.round().finally(() => {
      this.polling = null;
    });
    return this.polling;
  }

  private async round(): Promise<PushPollOutcome> {
    const settings = await this.settings();
    if (settings.address === '') {
      return { status: 'disabled' };
    }
    const uuid = randomUUID();
    const query = `deviceId=${String(this.deps.identity.deviceId)}&uuid=${uuid}`;
    const target = `${serverUrl(settings.address, 'push')}?${query}`;

    let statusCode: number | undefined;
    let body: Buffer | undefined;
    try {
      const answer = await this.deps.http(target, { method: 'GET', timeoutMs: settings.timeoutMs });
      statusCode = answer.statusCode;
      body = statusCode >= 200 && statusCode <= 299 ? answer.body : undefined;
    } catch {
      body = undefined;
    }
    // Idle polls are not logged, and a dead server only once: both would flood the log.
    if (body === undefined) {
      if (!this.lastFailed) {
        await this.log('GET', target, '', false, statusCode);
      }
      this.lastFailed = true;
      return { status: 'failed', uuid };
    }
    this.lastFailed = false;

    const command = body.length === 0 ? null : jsonObject(body);
    if (command === null || Object.keys(command).length === 0) {
      return { status: 'idle', uuid };
    }
    await this.log('GET', target, body.toString('utf8').slice(0, 2048).replace(/("password"\s*:\s*)"[^"]*"/g, '$1"[REDACTED]"'), true, statusCode);

    let result: Record<string, unknown>;
    let commands = 1;
    if (Array.isArray(command.transactions)) {
      const results = [];
      for (const raw of command.transactions as unknown[]) {
        const entry = (raw ?? {}) as Record<string, unknown>;
        const { success, response } = await this.run(entry);
        results.push({
          transactionid: Number(entry.transactionid),
          success,
          response: typeof response === 'string' ? response : JSON.stringify(response),
        });
      }
      commands = results.length;
      result = { uuid, transactions_results: results };
    } else {
      const { success, response } = await this.run(command);
      result = {
        uuid,
        endpoint: String(command.endpoint ?? ''),
        // A string, like the `transactions` branch and the docs' field table (consumers JSON.parse it).
        ...(success ? { response: typeof response === 'string' ? response : JSON.stringify(response) } : { error: String(response) }),
      };
    }

    const reported = await this.report(settings, result);
    return { status: 'executed', uuid, commands, reported };
  }

  private async report(settings: Settings, result: Record<string, unknown>): Promise<boolean> {
    const target = `${serverUrl(settings.address, 'result')}?deviceId=${String(this.deps.identity.deviceId)}`;
    // Responses can carry user data and passwords: the log keeps only the identification.
    const logged = JSON.stringify({ uuid: result.uuid, endpoint: result.endpoint, error: result.error });
    try {
      const { statusCode } = await this.deps.http(target, {
        method: 'POST',
        contentType: 'application/json',
        body: JSON.stringify(result),
        timeoutMs: settings.timeoutMs,
      });
      const accepted = statusCode >= 200 && statusCode <= 299;
      await this.log('POST', target, logged, accepted, statusCode);
      return accepted;
    } catch {
      await this.log('POST', target, logged, false);
      return false;
    }
  }

  // --- one command ------------------------------------------------------------

  private async run(command: Record<string, unknown>): Promise<CommandResult> {
    const fail = (response: string): CommandResult => ({ success: false, response });
    const name = ENDPOINT.exec(String(command.endpoint ?? ''))?.[1];
    if (name === undefined) {
      return fail(`Invalid endpoint '${String(command.endpoint ?? '')}'.`);
    }
    const verb = String(command.verb ?? 'POST').toUpperCase();
    if (verb !== 'GET' && verb !== 'POST') {
      return fail(`Unsupported verb '${verb}'.`);
    }
    if (this.executor === null) {
      return fail('The device is not ready.');
    }

    const contentType = String(command.contentType ?? 'application/json');
    let payload: string | Buffer | undefined;
    if (verb === 'POST') {
      const body = command.body ?? '';
      const asText = typeof body === 'string' ? body : JSON.stringify(body);
      payload =
        contentType.startsWith('application/octet-stream') ? Buffer.from(asText, 'base64') : asText;
    }

    const session = await this.deps.sessions.issue();
    try {
      const params = new URLSearchParams(String(command.queryString ?? '').replace(/^\?/, ''));
      params.set('session', session.token);
      const answer = await this.executor({
        method: verb,
        url: `/${name}.fcgi?${params.toString()}`,
        ...(payload === undefined ? {} : { contentType, payload }),
      });
      const textual = /json|text|xml/i.test(answer.contentType) || answer.body.length === 0;
      const response: unknown =
        !textual ? answer.body.toString('base64')
        : (jsonObject(answer.body) ?? answer.body.toString('utf8'));
      if (answer.statusCode >= 200 && answer.statusCode <= 299) {
        return { success: true, response };
      }
      const description = jsonObject(answer.body)?.['error-description'];
      return fail(
        typeof description === 'string' ? description : `HTTP ${String(answer.statusCode)}`,
      );
    } finally {
      await this.deps.sessions.revoke(session.token);
    }
  }
}
