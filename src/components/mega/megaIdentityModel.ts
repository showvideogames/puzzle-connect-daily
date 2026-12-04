export const MEGA_INSECTS = [
  ['ladybug', 'Ladybug', '🐞'], ['bee', 'Bee', '🐝'], ['butterfly', 'Butterfly', '🦋'],
  ['ant', 'Ant', '🐜'], ['beetle', 'Beetle', '🪲'], ['cricket', 'Cricket', '🦗'],
  ['fly', 'Fly', '🪰'], ['mosquito', 'Mosquito', '🦟'], ['cockroach', 'Cockroach', '🪳'],
  ['caterpillar', 'Caterpillar', '🐛'],
] as const

export type MegaInsectId = (typeof MEGA_INSECTS)[number][0]
export type MegaGuestIdentity = { name: string; avatar: MegaInsectId }
export type MegaRoomIdentity = ({kind: 'guest'} & MegaGuestIdentity) |
  {kind: 'profile'; name: string; avatarUrl?: string}
export const DEFAULT_MEGA_GUEST: MegaGuestIdentity = {name:'Guest', avatar:'ladybug'}
export const MEGA_NAME_LIMIT = 24

export function validateMegaGuest(name: string, avatar: string): MegaGuestIdentity | null {
  if (/[\p{Cc}\p{Bidi_Control}]/u.test(name)) return null
  const normalized = name.trim().replace(/\s+/gu, ' ').normalize('NFC')
  const insect = MEGA_INSECTS.find(([id]) => id === avatar)
  if (!normalized || [...normalized].length > MEGA_NAME_LIMIT || !insect) return null
  return {name: normalized, avatar: insect[0]}
}

