import type { CourseSpace } from '../../../../shared/index.ts'
import { areaKeys, areas } from '../workspace/entries.ts'

export const SPACE_CATEGORIES = areaKeys.map((value) => ({ value, label: areas[value] }))

export function categoryLabel(category: CourseSpace['category']) {
  return areas[category] ?? category
}
