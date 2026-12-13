/** Antipassback, mask and two-person authentication (#134). Pure. */

/** Blocked while the last granted access is younger than `timeoutMinutes`. */
export function antipassbackBlocks(
  lastGranted: number | null,
  now: number,
  timeoutMinutes: number,
): boolean {
  return lastGranted !== null && timeoutMinutes > 0 && now - lastGranted < timeoutMinutes * 60;
}

/** `face_id.mask_detection_enabled`: `1` requires a mask, `0` and `2` never deny. */
export function maskDenies(mode: number, wearingMask: boolean): boolean {
  return mode === 1 && !wearingMask;
}

export interface Compatibility {
  groupId: number;
  compatibleGroupId: number;
}

/**
 * The groups a second person must belong to after someone of `userGroups`
 * presented first; empty when that person needs nobody else.
 */
export function secondPersonGroups(userGroups: number[], table: Compatibility[]): Set<number> {
  return new Set(
    table.filter((row) => userGroups.includes(row.groupId)).map((row) => row.compatibleGroupId),
  );
}
