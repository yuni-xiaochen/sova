// Private workspace metadata, never part of an agent's knowledge search.
export const personalTags = { goal: 'sova:goal', journal: 'sova:journal' } as const

export function hasPersonalTag(tags: readonly string[]) {
  return tags.includes(personalTags.goal) || tags.includes(personalTags.journal)
}
