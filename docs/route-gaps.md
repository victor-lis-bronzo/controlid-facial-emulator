# Route Gaps — Access API object coverage

Full list of the ~40 "object" types documented by the official
[Control-iD Access API](https://www.controlid.com.br/docs/access-api-pt/)
(source: `access-api-en/objects/list-of-objects/`) usable with
`create_objects.fcgi` / `load_objects.fcgi` / `modify_objects.fcgi` /
`destroy_objects.fcgi`, against what this emulator implements today.

Per [ADR 0003](adr/0003-facial-readers-only-scope.md), the scope is the facial readers
(iDFace / iDFace Max): every row below is either implemented or a Route Gap. `uhf_tags` and
`catra_infos` (turnstile / UHF hardware) were removed as out of scope. See [CONTEXT.md](../CONTEXT.md) for the Documented Divergence /
Route Gap distinction.

## Implemented (44)

| Object | Table | Repository |
| --- | --- | --- |
| `users` | `users` | `api/src/repositories/` |
| `groups` | `groups` | `api/src/repositories/` |
| `portals` | `portals` | `api/src/repositories/` |
| `time_zones` | `timeZones` | `api/src/repositories/` |
| `access_rules` | `accessRules` | `api/src/repositories/` |
| `access_logs` | `accessLogs` | `api/src/repositories/` |
| `change_logs` | `changeLogs` | `api/src/repositories/object-store.ts` |
| `templates` | `templates` | `api/src/repositories/object-store.ts` |
| `cards` | `cards` | `api/src/repositories/object-store.ts` |
| `qrcodes` | `qrcodes` | `api/src/repositories/object-store.ts` |
| `pins` | `pins` | `api/src/repositories/object-store.ts` |
| `alarm_zones` | `alarmZones` | `api/src/repositories/object-store.ts` |
| `user_roles` | `userRoles` | `api/src/repositories/object-store.ts` |
| `scheduled_unlocks` | `scheduledUnlocks` | `api/src/repositories/object-store.ts` |
| `actions` | `actions` | `api/src/repositories/object-store.ts` |
| `areas` | `areas` | `api/src/repositories/object-store.ts` |
| `time_spans` | `timeSpans` | `api/src/repositories/object-store.ts` |
| `contingency_cards` | `contingencyCards` | `api/src/repositories/object-store.ts` |
| `holidays` | `holidays` | `api/src/repositories/object-store.ts` |
| `alarm_logs` | `alarmLogs` | `api/src/repositories/object-store.ts` |
| `devices` | `devices` | `api/src/repositories/object-store.ts` |
| `log_types` | `logTypes` | `api/src/repositories/object-store.ts` |
| `sec_boxs` | `secBoxs` | `api/src/repositories/object-store.ts` |
| `contacts` | `contacts` | `api/src/repositories/object-store.ts` |
| `timed_alarms` | `timedAlarms` | `api/src/repositories/object-store.ts` |
| `access_events` | `accessEvents` | `api/src/repositories/object-store.ts` |
| `custom_thresholds` | `customThresholds` | `api/src/repositories/object-store.ts` |
| `user_groups` | `usersGroups` (reused from Padrão B) | `api/src/repositories/object-store.ts` |
| `portal_access_rules` | `accessRulePortals` (reused from Padrão B) | `api/src/repositories/object-store.ts` |
| `group_access_rules` | `accessRuleGroups` (reused from Padrão B) | `api/src/repositories/object-store.ts` |
| `access_rule_time_zones` | `accessRuleTimeZones` (reused from Padrão B) | `api/src/repositories/object-store.ts` |
| `user_access_rules` | `userAccessRules` | `api/src/repositories/object-store.ts` |
| `access_log_access_rules` | `accessLogAccessRules` | `api/src/repositories/object-store.ts` |
| `portal_actions` | `portalActions` | `api/src/repositories/object-store.ts` |
| `alarm_zone_time_zones` | `alarmZoneTimeZones` | `api/src/repositories/object-store.ts` |
| `contingency_card_access_rules` | `contingencyCardAccessRules` | `api/src/repositories/object-store.ts` |
| `area_access_rules` | `areaAccessRules` | `api/src/repositories/object-store.ts` |
| `network_interlocking_rules` | `networkInterlockingRules` | `api/src/repositories/object-store.ts` |
| `wiegand_modes` (read-only, seeded) | `wiegandModes` | `api/src/repositories/object-store.ts` |
| `group_compatibility` | `groupCompatibility` | `api/src/repositories/object-store.ts` |
| `scheduled_unlock_access_rules` | `scheduledUnlockAccessRules` | `api/src/repositories/object-store.ts` |
| `contact_groups` | `contactGroups` | `api/src/repositories/object-store.ts` |
| `contact_contact_groups` | `contactContactGroups` | `api/src/repositories/object-store.ts` |
| `kiosk_buttons` | `kioskButtons` | `api/src/repositories/object-store.ts` |

All registry entries live in `api/src/repositories/object-registry.ts`, derived
from the Drizzle tables, and are diffed against the documented field list
(`documented-objects.ts`) by `object-store.registry.test.ts`.

## Object-layer endpoints

| Endpoint | Status |
| --- | --- |
| `create_objects` / `load_objects` / `modify_objects` / `destroy_objects` | implemented (`load_objects`: `where` nested/flat/array with operators, `fields`, `limit`, `offset`, `order`, `group`, `join`, and `where`/`order`/`group` on a linked object) |
| `create_or_modify_objects` | implemented (#109) |
| `user_hash_password` | implemented (#111) |
| `object_metadata`, `object_add`, `object_remove`, `object_add_field`, `object_remove_fields`, `object_update_field` | implemented (#116) |

## Route Gaps (0)

All documented object types a facial reader exposes are implemented. The object-CRUD
side of [spec #41](https://github.com/victor-lis-bronzo/controlid-facial-emulator/issues/41)
(tickets #43–#76) is complete; see git history for the individual
`feat(api): implement <object> Access API object (#N)` commits. Per
[ADR 0002](adr/0002-full-route-coverage-mocked-hardware.md), the remaining
uncovered surface is the action endpoints listed below, not object CRUD.

## Action endpoints (not object CRUD)

Implemented for iDFace / iDFace Max (PR for #108, #113, #114, #115): `logout`,
`change_login`, `get/set_configuration` (per-model catalog), `get/set_ntp_server`,
`get_ntp_server_status`, `system_information`, `reboot` (+ `GET /reboot`),
`reboot_recovery`, `reset_to_factory_default`, `set_system_time`, `delete_admins`,
`recovery_password`, `master_password`, `request_redirect`, the OEM endpoints
(`get_oem_code`, `set_oem_code`, `set_oem_approved_fw`,
`get_oem_downgrade_approved_versions`), `export_object`, `export_objects`,
`export_custom_tables_metadata`, `export_afd`, `export_audit_logs` and
`report_generate`.

Implemented as mocked hardware (Phase 2, #117-#121): `execute_actions` (`door`,
`sec_box`), `doors_state`, `gpio_state`, `io_state`, `led_rgb_refresh`, `buzzer_buzz`,
`message_to_screen`, `remote_user_authorization`, the custom event messages
(`identifier.custom_*` / `enable_custom_*`), `alarm_status` (+ the `alarm.*` panic keys),
`device_rfid_module`, `get_hid_last_card`, `get_wiegand_card_read`, `hid_inject_default_kek`,
`hid_inject_custom_kek`, `hid_inject_media_key`, `hid_get_key_info`, `hid_set_oid`,
`hid_get_oid`, `hid_reset_config`, `connection_test`, `ping_test`, `nslookup_test`,
`get_ac_log`, `get_wpa_log`, `get_wpasupplicant_log`, `get_openvpn_log` and
`check_port_availability`. The turnstile actions (`catra`, `open_collector`) are out of the
iDFace / iDFace Max scope and answer `400`. Known limit: SecBox ids above 2^53-1 (the
docs show some, e.g. `122641794705017745`) are not supported, since JSON numbers lose
precision there.

Implemented as Phases 3 and 4 (#122-#127): remote enrollment (`remote_enroll`,
`cancel_remote_enroll`, `enroller_state`), the photo batch endpoints (`user_set_image_list`,
`user_list_images`, `user_get_image_list`, `user_test_image`, the documented form of
`user_set_image`), the face and fingerprint template operations (`face_template_*`,
`template_*`, `is_valid_biometry`, `is_identifying`), the camera (`remote_camera_calibration`,
`camera_calibration_status`, `cancel_remote_camera_calibration`, `get_last_snapshot`,
`save_screenshot`) and the Monitor notifications `dao`, `operation_mode`, `usb_drive`, `door`,
`access_photo`, `sip_call`, `user_image`, `face_template`, `card`, `pin` and `password`.

Implemented as Phase 5 (#128-#130): online mode (the `new_*` identification events,
`new_user_enrolled`, `face_template_create`, result handling, contingency), Push mode
(`GET /push`, `POST /result`, `transactions`) and `change_idcloud_code`.

Implemented as Phase 6 (#131-#136): the local access decision (credentials, access rules, time
zones and holidays, contingency cards, antipassback, two-person rule, duress).

Implemented as the facial-reader rework (#170-#179): firmware lines, capacity tiers, enrolment fidelity,
Monitor `secbox`, Online audit, SIP, spoken messages, kiosk icons, streaming, network and Wi-Fi, and the
conformance suite.

No Route Gaps are left. The push-delivery variant of the exports that this list used to carry is not
in the official documentation (checked 2026-12-14), so it is a Documented Divergence, see
[DIVERGENCES.md](DIVERGENCES.md).
