import { randomUUID } from 'node:crypto'
import type {
  CourseSpace,
  DocumentAnchor,
  Highlight,
  KnowledgeCard,
  ListCardsRequest,
  StudyDocument,
} from '../../shared/index.ts'
import { type Handlers, invalid, RequestError } from './result.ts'

function stamp(id: string = randomUUID()) {
  const now = new Date().toISOString()
  return { id, createdAt: now, updatedAt: now }
}

function find<T extends { id: string }>(items: T[], id: string) {
  const item = items.find((item) => item.id === id)
  if (!item) throw new RequestError({ code: 'NOT_FOUND', message: 'Item not found' })
  return item
}

function remove<T extends { id: string }>(items: T[], id: string) {
  items.splice(items.indexOf(find(items, id)), 1)
  return { deletedId: id }
}

function add<T>(items: T[], item: T) {
  items.push(item)
  return item
}

function sample(
  id: string,
  spaceId: string,
  title: string,
  pageCount: number,
  lastReadPage: number,
): StudyDocument {
  return {
    ...stamp(id),
    spaceId,
    title,
    kind: 'pdf',
    filePath: id + '.pdf',
    contentHash: id,
    pageCount,
    lastReadPage,
    tags: [],
  }
}

export function createLibrary() {
  const spaces: CourseSpace[] = [
    { ...stamp('math'), name: '线性代数', category: 'course' },
    { ...stamp('ml'), name: '机器学习', category: 'course' },
  ]
  const documents = [
    sample('vectors', 'math', '向量空间与线性变换', 48, 12),
    sample('matrices', 'math', '矩阵分解讲义', 32, 1),
    sample('eigen', 'math', '特征值与特征向量', 26, 1),
    sample('regression', 'ml', '线性回归与梯度下降', 54, 8),
    sample('svm', 'ml', '支持向量机', 36, 1),
  ]
  let highlights: Highlight[] = []
  const cards: KnowledgeCard[] = []

  function requirePage({ documentId, page }: Pick<DocumentAnchor, 'documentId' | 'page'>) {
    const doc = find(documents, documentId)
    if (!Number.isInteger(page) || page < 1 || page > doc.pageCount) invalid()
  }

  function deleteDocument(id: string) {
    const deleted = remove(documents, id)
    highlights = highlights.filter((h) => h.anchor.documentId !== id)
    for (const card of cards) {
      if (card.source?.documentId === id) delete card.source
    }
    return deleted
  }

  function listCards({ documentId, tag }: ListCardsRequest) {
    return cards.filter(
      (card) =>
        (!documentId || card.source?.documentId === documentId) &&
        (!tag || card.tags.includes(tag)),
    )
  }

  const handlers = {
    'spaces.list': () => spaces,
    'spaces.create': ({ name, category, semester }) => {
      if (!name?.trim() || !['course', 'research', 'exam', 'interest', 'career'].includes(category))
        invalid()
      return add(spaces, { ...stamp(), name: name.trim(), category, semester })
    },
    'spaces.delete': ({ spaceId, cascadeDocuments }) => {
      find(spaces, spaceId)
      const children = documents.filter((doc) => doc.spaceId === spaceId)
      if (children.length && cascadeDocuments !== true) {
        throw new RequestError({ code: 'CONFLICT', message: 'Space contains documents' })
      }
      for (const doc of children) deleteDocument(doc.id)
      return remove(spaces, spaceId)
    },
    'documents.list': ({ spaceId }) =>
      documents.filter((doc) => !spaceId || doc.spaceId === spaceId),
    'documents.importPdf': () => {
      throw new RequestError({
        code: 'INTERNAL_ERROR',
        message: 'PDF import is scheduled for M0.3',
        details: { milestone: 'M0.3' },
      })
    },
    'documents.updateProgress': ({ documentId, lastReadPage }) => {
      const doc = find(documents, documentId)
      if (!Number.isInteger(lastReadPage) || lastReadPage < 1 || lastReadPage > doc.pageCount)
        invalid()
      doc.lastReadPage = lastReadPage
      doc.updatedAt = new Date().toISOString()
      return doc
    },
    'documents.delete': ({ documentId }) => deleteDocument(documentId),
    'highlights.listByDocument': ({ documentId }) =>
      highlights.filter((h) => h.anchor.documentId === documentId),
    'highlights.create': ({ anchor, color, note, linkedCardId }) => {
      requirePage(anchor)
      return add(highlights, { ...stamp(), anchor, color, note, linkedCardId })
    },
    'highlights.update': ({ highlightId, color, note, linkedCardId }) => {
      const item = find(highlights, highlightId)
      if (color !== undefined) item.color = color
      if (note !== undefined) item.note = note ?? undefined
      if (linkedCardId !== undefined) item.linkedCardId = linkedCardId ?? undefined
      item.updatedAt = new Date().toISOString()
      return item
    },
    'highlights.delete': ({ highlightId }) => {
      const deleted = remove(highlights, highlightId)
      for (const card of cards) {
        if (card.source?.highlightId === highlightId) delete card.source.highlightId
      }
      return deleted
    },
    'cards.list': listCards,
    'cards.search': (request) => {
      const query = request.query.trim().toLowerCase()
      return listCards(request)
        .filter(({ title, body }) => (title + ' ' + body).toLowerCase().includes(query))
        .slice(0, request.limit)
        .map((card) => ({ card }))
    },
    'cards.create': ({ title, body, tags = [], source, relatedCardIds = [] }) => {
      if (source) requirePage(source)
      return add(cards, { ...stamp(), title, body, tags, source, relatedCardIds })
    },
    'cards.update': ({ cardId, title, body, tags, source, relatedCardIds }) => {
      const card = find(cards, cardId)
      if (source) requirePage(source)
      if (title !== undefined) card.title = title
      if (body !== undefined) card.body = body
      if (tags !== undefined) card.tags = tags
      if (source !== undefined) card.source = source ?? undefined
      if (relatedCardIds !== undefined) card.relatedCardIds = relatedCardIds
      card.updatedAt = new Date().toISOString()
      return card
    },
    'cards.delete': ({ cardId }) => {
      const deleted = remove(cards, cardId)
      for (const h of highlights) {
        if (h.linkedCardId === cardId) delete h.linkedCardId
      }
      for (const card of cards)
        card.relatedCardIds = card.relatedCardIds.filter((id) => id !== cardId)
      return deleted
    },
  } satisfies Partial<Handlers>
  return { ...handlers, requirePage }
}
