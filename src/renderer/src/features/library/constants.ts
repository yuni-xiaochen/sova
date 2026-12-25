import type { CourseSpace } from '../../../../shared/index.ts'

export const SPACE_CATEGORIES: { value: CourseSpace['category']; label: string }[] = [
  { value: 'course', label: '课程' },
  { value: 'research', label: '科研' },
  { value: 'exam', label: '考证' },
  { value: 'interest', label: '兴趣' },
  { value: 'career', label: '职业' },
]

export function categoryLabel(category: CourseSpace['category']) {
  return SPACE_CATEGORIES.find((item) => item.value === category)?.label ?? category
}
