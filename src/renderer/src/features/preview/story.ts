export const chapters = {
  'demo:walk': {
    year: '大一', date: '2023-10-18', feature: '成长时间线', name: '摄影社夜访',
    title: '为什么大家绕远路回宿舍？',
    intro: '今晚和摄影社去拍钟楼。收起相机时，我发现从图书馆出来的同学，大多拐进了更远的湖边小路。我们决定留下来数一数。',
    source: '摄影社的观察手记',
  },
  'demo:report': {
    year: '大二', date: '2024-11-09', feature: '个人成果库', name: '数学建模作品',
    title: '让那晚的观察变成作品',
    intro: '数学建模课要做一个校园选题。我翻出了大一的手记，和队友一起试着把距离和灯光放进同一个模型里。',
    source: '校园夜行路线建模报告',
  },
  'demo:notice': {
    year: '大三', date: '2026-03-09', feature: '机会雷达', name: '研究助理招募',
    title: '一则和我的项目有关的招募',
    intro: '学院的城市计算研究室在招学生助理。要求里提到了实地观察和数据可视化，我正好有一份能说明这两点的作品。',
    source: '城市计算研究室招募原文',
  },
  'demo:paths': {
    year: '大四', date: '2026-10-12', feature: '生涯模拟器', name: '面试准备',
    title: '同一段经历，两种讲法',
    intro: '我还在考虑做研究还是去实习。先准备两条路都用得上的材料，再想想面试时要怎么讲这个项目。',
    source: '面试素材',
  },
} as const

export type Chapter = keyof typeof chapters
export const years = Object.keys(chapters) as Chapter[]
export const deadline = '2026-03-18'
export const deadlineTime = '17:00'
export const walks = [
  { route: '钟楼路', length: 420, lights: 3, count: 36 },
  { route: '湖边路', length: 510, lights: 8, count: 64 },
] as const

export const paths = {
  research: {
    label: '研究',
    task: '为下次观察设计不同天气和时段的对照组',
    text: '从一次夜间观察出发，整理两条路线的 100 人次通行记录，尝试用距离和沿途路灯数解释选路差异，并在报告中说明单次观察的局限。',
  },
  internship: {
    label: '实习',
    task: '准备一页给非技术同学看的项目介绍',
    text: '整理两条校园步行路线的 100 人次通行记录，将距离、路灯数和人流画在同一张对比图中，负责完成小组建模报告的数据可视化部分。',
  },
} as const

type Route = keyof typeof paths
export type Task = 'notes' | 'chart' | Route
interface Scene {
  chapter: Chapter
  expanded: boolean
  scheduled: boolean
  route: Route
  checked: Task[]
}

interface History {
  scene: Scene
  past: Scene[]
  future: Scene[]
}

export type Action =
  | { type: 'go'; chapter: Chapter; expand?: boolean }
  | { type: 'route'; route: Route }
  | { type: 'check'; task: Task }
  | { type: 'expand' | 'schedule' | 'reset' | 'undo' | 'redo' }

export const start: History = {
  scene: { chapter: 'demo:walk', expanded: true, scheduled: false, route: 'research', checked: [] },
  past: [], future: [],
}

// Deliberately memory-only. Each action is reversible, including a jump to a source.
export function advance(history: History, action: Action): History {
  const { scene, past, future } = history
  let next: Scene
  switch (action.type) {
    case 'reset': return start
    case 'undo': {
      const last = past.at(-1)
      return last ? { scene: last, past: past.slice(0, -1), future: [...future, scene] } : history
    }
    case 'redo': {
      const last = future.at(-1)
      return last ? { scene: last, past: [...past, scene], future: future.slice(0, -1) } : history
    }
    case 'go':
      if (scene.chapter === action.chapter && (!action.expand || scene.expanded)) return history
      next = { ...scene, chapter: action.chapter, expanded: action.expand ?? action.chapter === 'demo:walk' }
      break
    case 'expand': next = { ...scene, expanded: !scene.expanded }; break
    case 'schedule': next = { ...scene, scheduled: !scene.scheduled }; break
    case 'route':
      if (action.route === scene.route) return history
      next = { ...scene, route: action.route }
      break
    case 'check': {
      const checked = scene.checked.includes(action.task)
        ? scene.checked.filter((task) => task !== action.task)
        : [...scene.checked, action.task]
      next = { ...scene, checked }
      break
    }
  }
  return { scene: next, past: [...past.slice(-49), scene], future: [] }
}
