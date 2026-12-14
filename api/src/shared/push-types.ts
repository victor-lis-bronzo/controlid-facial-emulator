/**
 * Push Engine outcome types and webhook envelope types.
 *
 * The webhook envelopes are grounded in the design's "Push / Webhook Payload
 * Catalog" (which reproduces the Official API Documentation shapes). All access
 * log field values are strings to match the device's `dao` wire shape.
 *
 * Types/interfaces only — no business logic.
 */

import type { AccessLogRecord } from './domain-types.js';

/**
 * The category of a failed dispatch, recorded on the interception record
 * (Req 8.4). `no_target` means no Push Target was configured, so no POST was
 * attempted (Req 5.5).
 */
export type PushFailureCategory = 'no_target' | 'timeout' | 'unreachable' | 'http_error';

/**
 * The result of a webhook dispatch attempt sequence.
 *
 * `success` is true only for a `2xx` response (Req 5.2). `attempts` is the
 * total number of HTTP attempts made (`1 + retries`, up to 4; Req 5.7).
 * `failureCategory` and `statusCode`/`timedOut` are populated on failure
 * (Req 5.8).
 */
export interface PushOutcome {
  /** True iff the target returned a status in the 200–299 range. */
  success: boolean;
  /** The composed target URL, or `null` when no target was configured. */
  target: string | null;
  /** Final HTTP status code, when a response was received. */
  statusCode?: number;
  /** True when the final attempt timed out. */
  timedOut?: boolean;
  /** Total number of HTTP attempts made (1 + retries). */
  attempts: number;
  /** Failure category, present only when `success` is false. */
  failureCategory?: PushFailureCategory;
}

/**
 * A single object change inside a `dao` (data-access-object) notification.
 *
 * Example (authorized access, event `7`):
 * `{ "object": "access_logs", "type": "inserted",
 *    "values": { "id": "519", "event": "7", ... } }`.
 */
export interface DaoObjectChange {
  /** The object type that changed, e.g. `"access_logs"`. */
  object: string;
  /** The kind of change, e.g. `"inserted"`, `"updated"`, `"deleted"`. */
  type: string;
  /** The changed record's values (an access-log record for `access_logs`; wire strings for any table). */
  values: AccessLogRecord | Record<string, string>;
}

/**
 * The `dao` webhook envelope POSTed to `.../dao` for authorized (event `7`)
 * and denied (event `6`) access events (Req 6.1, 6.2).
 *
 * Note the device sends `device_id` as a number at the envelope level, even
 * though the nested `values.device_id` is a string.
 */
export interface DaoNotification {
  /** One or more object changes; typically a single inserted access log. */
  object_changes: DaoObjectChange[];
  /** Synthetic device id (numeric at the envelope level). */
  device_id: number;
  /** Time the notification was sent, Unix epoch seconds on the Device Clock (numeric). */
  time: number;
}

/**
 * The keep-alive webhook envelope POSTed to `.../device_is_alive` (Req 6.3).
 *
 * Example: `{ "access_logs": 0, "device_id": 6613047045004349,
 *             "time": 1739376235 }`.
 */
export interface DeviceIsAliveNotification {
  /** Count of pending access logs (0 for a plain keep-alive). */
  access_logs: number;
  /** Synthetic device id (numeric). */
  device_id: number;
  /** Event time as Unix epoch seconds (numeric). */
  time: number;
}

/**
 * The `operation_mode` webhook envelope POSTed to `.../operation_mode`.
 * Included for catalog completeness / future events.
 */
export interface OperationModeNotification {
  operation_mode: {
    mode: number;
    mode_name: string;
    time: number;
    last_offline: number;
    exception_mode: string;
  };
  device_id: number;
}

/**
 * The `door` webhook envelope POSTed to `.../door`.
 * Included for catalog completeness / future events.
 */
export interface DoorNotification {
  door: {
    id: number;
    open: boolean;
  };
  /** Present only when `monitor.inform_access_event_id` is 1 (never sent by the emulator). */
  access_event_id?: number;
  device_id: number;
  time: number;
}

/**
 * The `secbox` webhook (the iDFace relay is a SecBox): `event.type` 1 OPEN, 2 CLOSE, 3 GIVE UP.
 * `access_event_id` only when `monitor.inform_access_event_id` is 1.
 */
export interface SecBoxNotification {
  /** `id` is a `bigint` beyond 2^53-1; it is written as a JSON number. */
  secbox: { id: number | bigint; open: boolean };
  event: { type: 1 | 2 | 3; name: 'OPEN' | 'CLOSE' | 'GIVE UP'; time: number; uuid: string };
  access_event_id?: number;
  device_id: number;
  time: number;
}

/** `usb_drive` notification: an audit-log entry of the `usb` category. */
export interface UsbDriveNotification {
  usb_drive: { event: string };
  device_id: number;
  time: number;
}

/** `sip_call` notification: a SIP intercom call was placed (no specific fields). */
export interface SipCallNotification {
  device_id: number;
  time: number;
}

/** `access_photo` notification: an identification event plus the photo taken (JPEG, Base64). */
export interface AccessPhotoNotification {
  device_id: string;
  time: string;
  portal_id: string;
  identifier_id: string;
  event: string;
  user_id: string;
  access_photo: string;
}

/** Remote-enrollment result notifications (`user_image`, `face_template`, `card`, `pin`, `password`, `template`). */
export interface EnrollmentNotification {
  user_id: number;
  device_id: number;
  time: number;
  [field: string]: string | number;
}

/**
 * Union of all supported outbound webhook payloads dispatched by the Push
 * Engine.
 */
export type WebhookNotification =
  | DaoNotification
  | DeviceIsAliveNotification
  | OperationModeNotification
  | DoorNotification
  | SecBoxNotification
  | UsbDriveNotification
  | SipCallNotification
  | AccessPhotoNotification
  | EnrollmentNotification;
