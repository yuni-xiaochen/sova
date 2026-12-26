import { Check, Loader2, Save } from 'lucide-react'
import type { AgentCardDraft, CardSourceRef, DocumentAnchor } from '../../../../shared/index.ts'
import { Button } from '../../components/ui/Button.tsx'
import { useShell } from '../shell/store.ts'
import { LazyMarkdownContent } from './LazyMarkdownContent.tsx'

interface CardDraftCardProps {
  draft: AgentCardDraft
  status: 'idle' | 'saving' | 'saved' | 'error'
  onSave: () => void
}

function sourceGeometry(source: CardSourceRef) {
  const quote = source.exactQuote ?? source.quote ?? ''
  const quotesConsistent =
    source.exactQuote === undefined ||
    source.quote === undefined ||
    source.exactQuote === source.quote
  const geometryAllowed = quotesConsistent && !quote.includes('[redacted]')
  return { quote, geometryAllowed }
}

function sourceAnchor(source: CardSourceRef): DocumentAnchor {
  const { quote, geometryAllowed } = sourceGeometry(source)
  return {
    documentId: source.documentId,
    page: source.page,
    exactQuote: quote,
    ...(geometryAllowed
      ? {
          prefix: source.prefix,
          suffix: source.suffix,
          startOffset: source.startOffset,
          endOffset: source.endOffset,
          rects: source.rects,
        }
      : {}),
  }
}

export function CardDraftCard({ draft, status, onSave }: CardDraftCardProps) {
  const jump = useShell((state) => state.jumpToAnchor)
  const source = draft.source
  const busy = status === 'saving' || status === 'saved'
  const label =
    status === 'saved'
      ? '已保存'
      : status === 'saving'
        ? '保存中…'
        : status === 'error'
          ? '重试保存'
          : '一键保存'
  return (
    <section className="agent-card-draft" aria-label="知识卡片草稿">
      <header className="agent-card-header">
        <strong>{draft.title}</strong>
        {draft.tags.length > 0 && (
          <div className="agent-card-tags">
            {draft.tags.map((tag) => (
              <span key={tag} className="badge">
                {tag}
              </span>
            ))}
          </div>
        )}
      </header>
      <div className="agent-card-body">
        <LazyMarkdownContent text={draft.body} />
      </div>
      <footer className="agent-card-footer">
        {source && (
          <div className="agent-card-source text-caption text-muted">
            <span className="truncate">{source.documentTitle}</span>
            <Button
              type="button"
              className="badge text-accent tabular-nums"
              aria-label={`查看来源 ${source.documentTitle} 第 ${source.page} 页`}
              title={`${source.documentTitle} P.${source.page}`}
              onClick={() => {
                const { geometryAllowed } = sourceGeometry(source)
                void jump(
                  {
                    label: `${source.documentTitle} P.${source.page}`,
                    anchor: sourceAnchor(source),
                  },
                  geometryAllowed ? source.highlightId : undefined,
                  geometryAllowed ? source.rects : undefined,
                )
              }}
            >
              P.{source.page}
            </Button>
          </div>
        )}
        <Button
          type="button"
          className="agent-card-save primary"
          disabled={busy}
          onClick={onSave}
        >
          {status === 'saved' ? (
            <Check />
          ) : status === 'saving' ? (
            <Loader2 className="spin" />
          ) : (
            <Save />
          )}
          <span>{label}</span>
        </Button>
        {status === 'saved' && <span className="text-caption text-muted">已保存到知识卡片</span>}
        {status === 'error' && (
          <span role="alert" className="agent-card-error text-caption">
            保存卡片失败，请重试
          </span>
        )}
      </footer>
    </section>
  )
}
