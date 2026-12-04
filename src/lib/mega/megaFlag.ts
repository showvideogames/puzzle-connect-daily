/**
 * /mega (Mega Categories with durable co-op rooms) exists only when the build
 * has VITE_MEGA_ROUTE set to "on". Off (the default, and the rollback): the
 * route is Not Found and its code is not even loaded. Turn it on only where
 * supabase/migrations/0016_mega_rooms.sql is applied and a founder-approved
 * board is live in mega_puzzles.
 */
export function megaRouteOn(): boolean {
  return import.meta.env.VITE_MEGA_ROUTE === "on";
}

export function megaArchiveOn(): boolean {
  return megaRouteOn() && import.meta.env.VITE_MEGA_ARCHIVE === "on";
}

export function megaVotingCreationOn(): boolean {
  return megaRouteOn() && import.meta.env.VITE_MEGA_VOTING === "on";
}

export function megaGuestCreationOn(): boolean {
  return megaRouteOn() && import.meta.env.VITE_MEGA_GUEST_CONTROLS === "on";
}

export function megaRoomCodesOn(): boolean {
  return megaRouteOn() && import.meta.env.VITE_MEGA_ROOM_CODES === "on";
}
