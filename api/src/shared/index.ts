/**
 * Barrel module re-exporting all shared Control-iD payload/types.
 *
 * This module contains ONLY types/interfaces and documented default constants.
 * No business logic, no service/DB imports.
 */

export type {
  MonitorConfig,
  ConfigModulePatch,
  ConfigPatch,
  ConfigDefaults,
} from './config-types.js';
export { DEFAULT_MONITOR_CONFIG, CONFIG_DEFAULTS } from './config-types.js';
export type { DeviceModel, ParamSpec, ParamType } from './config-catalog.js';
export { DEFAULT_LINE, FIRMWARE_LINES, firmwareLineOf, serialPrefix } from './firmware-line.js';
export type { FirmwareLine } from './firmware-line.js';
export { DEVICE_MODELS, CONFIG_CATALOG, appliesTo, catalogFor, defaultsFor } from './config-catalog.js';

export type {
  UserRecord,
  AccessLogRecord,
  SessionToken,
  AccessEvent,
  AccessEventName,
} from './domain-types.js';
export { ACCESS_EVENT } from './domain-types.js';

export type {
  PushFailureCategory,
  PushOutcome,
  DaoObjectChange,
  DaoNotification,
  DeviceIsAliveNotification,
  OperationModeNotification,
  DoorNotification,
  SecBoxNotification,
  UsbDriveNotification,
  SipCallNotification,
  AccessPhotoNotification,
  EnrollmentNotification,
  WebhookNotification,
} from './push-types.js';

export type {
  InterceptionDirection,
  InterceptionOutcome,
  InterceptionRecord,
} from './interception-types.js';

export type {
  LoginRequest,
  LoginResponse,
  SessionIsValidRequest,
  SessionIsValidResponse,
  SetConfigurationRequest,
  SetConfigurationResponse,
  GetConfigurationRequest,
  GetConfigurationResponse,
  CreateObjectsRequest,
  CreateObjectsResponse,
  LoadObjectsRequest,
  LoadObjectsResponse,
  ModifyObjectsRequest,
  ModifyObjectsResponse,
  DestroyObjectsRequest,
  DestroyObjectsResponse,
  CreateOrModifyObjectsRequest,
  CreateOrModifyObjectsResponse,
  UserHashPasswordRequest,
  UserHashPasswordResponse,
  NewUserIdentifiedAction,
  NewUserIdentifiedResponse,
} from './fcgi-contracts.js';
