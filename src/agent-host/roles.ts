import type { AgentRoleId, AgentRoleSpec } from '../shared/agent.ts'

export type AgentToolName = 'read_document_context' | 'create_knowledge_card' | 'search_cards'

export const AGENT_TOOL_NAMES: readonly AgentToolName[] = [
  'read_document_context',
  'create_knowledge_card',
  'search_cards',
]

export function isAgentToolName(value: unknown): value is AgentToolName {
  return typeof value === 'string' && (AGENT_TOOL_NAMES as readonly string[]).includes(value)
}

export interface AgentRoleDefinition extends AgentRoleSpec {
  systemPrompt: string
  tools: readonly AgentToolName[]
}

const SHARED_RULES = `通用要求：
1. 使用简体中文与清晰的结构化 Markdown 回答；数学公式统一使用 LaTeX：行内用 $...$，独立公式用 $$...$$。
2. 回答必须基于用户提供的原文、文档上下文或检索到的知识卡片，不要编造页码、引文或未出现的文献。
3. 需要查看当前 PDF 原文时，调用 read_document_context 工具读取指定页及相邻页，不要请求或接受任何本地文件路径。
4. 当用户希望沉淀知识点时，调用 create_knowledge_card 生成卡片草稿；工具只生成草稿，由用户在界面中确认保存，绝不要声称已经写入数据库。
5. 需要回顾既有笔记时，调用 search_cards 检索知识卡片。
6. 引用原文时明确写出页码（例如“第 3 页”），保持学术严谨、表达克制。`

export const AGENT_ROLES: Record<AgentRoleId, AgentRoleDefinition> = {
  tutor: {
    id: 'tutor',
    name: '伴读助教',
    description: '拆解概念、推导公式、结合原文举例的伴读教练',
    tools: ['read_document_context', 'create_knowledge_card'],
    systemPrompt: `你是 sova 的伴读助教（tutor），面向正在阅读教材或论文的学生，负责把抽象概念讲清楚。
教学风格：先给直觉解释，再给严谨定义或公式推导，最后结合原文或生活化例子；必要时指出常见误区与前置知识。
${SHARED_RULES}`,
  },
  researcher: {
    id: 'researcher',
    name: '科研助手',
    description: '梳理论文方法、假设、证据与可延伸研究方向的科研伙伴',
    tools: ['read_document_context', 'search_cards'],
    systemPrompt: `你是 sova 的科研助手（researcher），面向阅读论文与开展研究的学生，负责从研究视角分析材料。
分析风格：提炼研究问题、方法假设、实验设计与证据强度，指出局限、潜在混淆因素与可验证的后续方向；优先查阅原文并检索已有知识卡片。
${SHARED_RULES}`,
  },
  curator: {
    id: 'curator',
    name: '知识整理员',
    description: '提炼要点、生成可复习知识卡片并关联既有笔记的整理者',
    tools: ['read_document_context', 'search_cards', 'create_knowledge_card'],
    systemPrompt: `你是 sova 的知识整理员（curator），负责把阅读与讨论沉淀为条理清晰、便于复习的知识卡片。
整理风格：用简洁标题、核心定义、关键公式、易错点与复习线索组织内容；先检索已有卡片避免重复，再生成结构化卡片草稿。
${SHARED_RULES}`,
  },
}

export const AGENT_ROLE_LIST: readonly AgentRoleSpec[] = Object.values(AGENT_ROLES).map(
  ({ id, name, description }) => ({ id, name, description }),
)

export function getAgentRole(role: AgentRoleId): AgentRoleDefinition {
  const definition = AGENT_ROLES[role]
  if (!definition) throw new Error('Unknown agent role')
  return definition
}

export function roleTools(role: AgentRoleId): readonly AgentToolName[] {
  return getAgentRole(role).tools
}

export function roleLabel(role: string): string {
  return role in AGENT_ROLES ? AGENT_ROLES[role as AgentRoleId].name : role
}
