import type { Dua } from "../data/duas.ts";
import type { OrganizerData } from "../data/organizer.ts";
import { exportOrganizerBackup, parseOrganizerBackup } from "./organizerBackup.ts";

/**
 * Turn a stored cloud payload into organizer data for this build, through the same
 * validator as backups. Du'a IDs this build's catalog lacks are preserved (and hidden in
 * the interface), so an older app version can load, edit and re-save a newer organizer
 * without erasing anything.
 */
export function decodeCloudPayload(payload: unknown, catalog: Dua[]): OrganizerData {
  return parseOrganizerBackup(exportOrganizerBackup(payload as OrganizerData), catalog);
}

export function hasOrganizerData(data: OrganizerData) {
  return Boolean(data.ids.length || data.personal.length || data.collections.length ||
    data.memberships.length || data.schedules.length || data.followedProfiles.length ||
    data.routineState.routines.length || data.routineState.completions.length ||
    Object.values(data.days).some((ids) => ids.length));
}

export function classifyWrite(mutationId: string, currentMutationId: string | null) {
  return mutationId === currentMutationId ? "saved" : "conflict";
}
