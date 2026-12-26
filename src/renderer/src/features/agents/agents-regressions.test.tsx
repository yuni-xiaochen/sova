// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { StrictMode } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  AgentStreamPushEvent,
  AppSettings,
  ModelProviderPresetId,
  StudyDocument,
} from '../../../../shared/index.ts'
import { useShell } from '../shell/store.ts'
import { AgentChatPanel } from './AgentChatPanel.tsx'
import { AgentComposer } from './AgentComposer.tsx'
import { LazyMarkdownContent } from './LazyMarkdownContent.tsx'
import { MarkdownContent } from './MarkdownContent.tsx'
import { ModelSettingsDialog } from './ModelSettingsDialog.tsx'
import {
  type AgentMessage,
  type AgentSession,
  flushPendingDeltas,
  useAgentStore,
} from './store.ts'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const documentFixture: StudyDocument = {
  id: 'doc',
  spaceId: 'space',
  title: '代数讲义',
  kind: 'pdf',
  filePath: 'C:/docs/algebra.pdf',
  contentHash: 'hash',
  pageCount: 8,
  lastReadPage: 2,
  tags: [],
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
}

function makeSettings(
  overrides: Partial<AppSettings> = {},
  providerOverrides: Partial<Record<ModelProviderPresetId, Partial<AppSettings['providers'][ModelProviderPresetId]>>> = {},
): AppSettings {
  const preset = (id: ModelProviderPresetId, label: string) => ({
    id,
    label,
    baseUrl: '',
    model: '',
    hasApiKey: false,
    ...(providerOverrides[id] ?? {}),
  })
  return {
    theme: 'system',
    activeProvider: 'fake-agent',
    providers: {
      'openai-compatible': preset('openai-compatible', 'OpenAI 兼容'),
      deepseek: preset('deepseek', 'DeepSeek'),
      'fake-agent': preset('fake-agent', '本地演示'),
    },
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  }
}

interface ApiOptions {
  settings?: () => AppSettings
  invokeImpl?: (channel: string, request: unknown) => unknown
}

function installApi(options: ApiOptions = {}) {
  const listeners: Array<(payload: AgentStreamPushEvent) => void> = []
  const unsubscribe = vi.fn()
  const settings = options.settings ?? (() => makeSettings())
  const invoke = vi.fn(async (channel: string, request?: unknown) => {
    if (options.invokeImpl) {
      const custom = await options.invokeImpl(channel, request)
      if (custom !== undefined) return custom
    }
    if (channel === 'settings.get') return { ok: true, data: settings() }
    if (channel === 'agent.startTurn') {
      const input = request as { sessionId: string; turnId: string }
      return { ok: true, data: { sessionId: input.sessionId, turnId: input.turnId } }
    }
    if (channel === 'agent.cancelTurn') {
      const input = request as { turnId: string }
      return { ok: true, data: { turnId: input.turnId, cancelled: true } }
    }
    return { ok: true, data: null }
  })
  const on = vi.fn((_channel: string, listener: (payload: AgentStreamPushEvent) => void) => {
    listeners.push(listener)
    return () => {
      unsubscribe()
      const index = listeners.indexOf(listener)
      if (index >= 0) listeners.splice(index, 1)
    }
  })
  vi.stubGlobal('sova', { invoke, on })
  return {
    invoke,
    on,
    unsubscribe,
    listeners,
    emit(payload: AgentStreamPushEvent) {
      for (const listener of [...listeners]) listener(payload)
    },
  }
}

let frames: Map<number, FrameRequestCallback>
let nextFrameId: number
function runFrames() {
  act(() => {
    const pending = [...frames.entries()]
    frames.clear()
    for (const [, callback] of pending) callback(0)
  })
}

beforeEach(() => {
  frames = new Map()
  nextFrameId = 1
  Object.defineProperty(window, 'requestAnimationFrame', {
    writable: true,
    configurable: true,
    value: vi.fn((callback: FrameRequestCallback) => {
      const id = nextFrameId++
      frames.set(id, callback)
      return id
    }),
  })
  Object.defineProperty(window, 'cancelAnimationFrame', {
    writable: true,
    configurable: true,
    value: vi.fn((id: number) => frames.delete(id)),
  })
  vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: false }))
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  useShell.setState(useShell.getInitialState(), true)
  useAgentStore.setState(useAgentStore.getInitialState(), true)
  flushPendingDeltas()
  frames.clear()
})

afterEach(() => {
  cleanup()
  flushPendingDeltas()
  useShell.setState(useShell.getInitialState(), true)
  useAgentStore.setState(useAgentStore.getInitialState(), true)
  window.localStorage.clear()
  vi.restoreAllMocks()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

async function flushPromises() {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

async function renderPanel() {
  useShell.setState({
    documents: [documentFixture],
    documentId: 'doc',
    spaceId: 'space',
    status: 'ready',
    tab: 'tutor',
    selectionVersion: 0,
    mutationVersion: 0,
  })
  const utils = render(<AgentChatPanel />)
  await flushPromises()
  return utils
}

function lastStartRequest(api: ReturnType<typeof installApi>) {
  return api.invoke.mock.calls.filter(([channel]) => channel === 'agent.startTurn').at(-1)![1] as {
    sessionId: string
    turnId: string
    role: string
    prompt: string
    currentPage?: number
    documentId?: string
  }
}

describe('AgentComposer composition hardening', () => {
  it('blocks form submit and button clicks while composing and recovers after blur interruption', () => {
    const onSend = vi.fn()
    render(<AgentComposer running={false} onSend={onSend} onStop={() => {}} />)
    const input = screen.getByLabelText('向智能体提问')
    const form = input.closest('form')!
    fireEvent.change(input, { target: { value: '组合中的文字' } })
    fireEvent.compositionStart(input)
    fireEvent.submit(form)
    expect(onSend).not.toHaveBeenCalled()
    const send = screen.getByRole('button', { name: '发送' })
    const mouseDown = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    fireEvent(send, mouseDown)
    expect(mouseDown.defaultPrevented).toBe(true)
    fireEvent.click(send)
    expect(onSend).not.toHaveBeenCalled()

    fireEvent.blur(input)
    fireEvent.click(send)
    expect(onSend).not.toHaveBeenCalled()
    fireEvent.click(send)
    expect(onSend).toHaveBeenCalledExactlyOnceWith('组合中的文字')
    expect(input).toHaveValue('')
  })

  it('recovers after a blur interruption on the next focus/Enter', () => {
    const onSend = vi.fn()
    render(<AgentComposer running={false} onSend={onSend} onStop={() => {}} />)
    const input = screen.getByLabelText('向智能体提问')
    fireEvent.change(input, { target: { value: '中断后恢复' } })
    fireEvent.compositionStart(input)
    fireEvent.blur(input)
    fireEvent.focus(input)
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' })
    expect(onSend).toHaveBeenCalledExactlyOnceWith('中断后恢复')
  })
})

describe('Markdown hardening', () => {
  it('preserves fenced, unclosed fenced, tilde, indented and inline code while rendering display math', async () => {
    const markdown = [
      '正文 $$x$$ inline 行',
      '$$a+b$$',
      '行内代码 `$$inline$$` 保留',
      '',
      '```tex',
      '$$block1$$',
      '```',
      '',
      '~~~~',
      '$$block2$$',
      '~~~~',
      '',
      '    $$indented$$',
      '',
      '\t$$tabbed$$',
    ].join('\n')
    const { container } = render(<MarkdownContent text={markdown} />)
    await waitFor(() => expect(container.querySelector('.katex-display')).not.toBeNull())
    expect(container.querySelectorAll('.katex-display')).toHaveLength(1)
    const codeText = [...container.querySelectorAll('pre code')]
      .map((node) => node.textContent ?? '')
      .join('\n')
    expect(codeText).toContain('$$block1$$')
    expect(codeText).toContain('$$block2$$')
    expect(codeText).toContain('$$indented$$')
    expect(codeText).toContain('$$tabbed$$')
    const inlineCode = [...container.querySelectorAll('code')].find(
      (node) => node.textContent === '$$inline$$',
    )
    expect(inlineCode).toBeTruthy()
    expect(inlineCode?.querySelector('.katex')).toBeNull()
    expect(container.textContent).toContain('正文')
    expect(container.textContent).toContain('inline 行')

    const unclosed = render(<MarkdownContent text={'```js\nconst x = 1\n$$notmath$$'} />)
    await waitFor(() =>
      expect(unclosed.container.querySelector('pre code')?.textContent).toContain('$$notmath$$'),
    )
    expect(unclosed.container.querySelector('.katex')).toBeNull()
    cleanup()

    const longerFence = render(
      <MarkdownContent text={'````\n$$x$$\n```\n$$stillcode$$'} />,
    )
    await waitFor(() =>
      expect(longerFence.container.querySelector('pre code')?.textContent).toContain('$$stillcode$$'),
    )
    expect(longerFence.container.querySelector('.katex')).toBeNull()
    cleanup()

    const indented = render(<MarkdownContent text={'   $$c$$'} />)
    await waitFor(() => expect(indented.container.querySelector('.katex-display')).not.toBeNull())
  })

  it('keeps $$ inside code fences literal when rendering and renders body math', async () => {
    const { container } = render(
      <MarkdownContent text={'```tex\n$$x^2$$\n```\n\n普通公式 $y^2$'} />,
    )
    await waitFor(() => expect(container.querySelector('.katex')).not.toBeNull())
    const code = container.querySelector('pre code')
    expect(code?.textContent).toContain('$$x^2$$')
    expect(code?.querySelector('.katex')).toBeNull()
    expect(container.querySelectorAll('.katex').length).toBe(1)
  })

  it('renders remote images as safe links instead of blocked img requests', async () => {
    const { container } = render(
      <MarkdownContent text={'![示意图](https://example.com/chart.png)'} />,
    )
    await waitFor(() => expect(container.textContent).toContain('离线模式不加载远程图片'))
    expect(container.querySelector('img[src^="https://"]')).toBeNull()
    const link = container.querySelector('a[href="https://example.com/chart.png"]')
    expect(link).not.toBeNull()
    expect(link?.getAttribute('rel') ?? '').toContain('noopener')
  })

  it('lazy-loads MarkdownContent and renders KaTeX asynchronously', async () => {
    const { container } = render(<LazyMarkdownContent text="延迟公式 $x^2$" />)
    await waitFor(() => expect(container.querySelector('.katex')).not.toBeNull())
    expect(container.textContent).toContain('延迟公式')
  })
})

describe('AgentChatPanel hardening', () => {
  it('keeps one subscription and does not cancel a pending selection action under StrictMode', async () => {
    const api = installApi()
    const anchor = { documentId: 'doc', page: 3, exactQuote: '线性映射' }
    useShell.setState({
      documents: [documentFixture],
      documentId: 'doc',
      spaceId: 'space',
      status: 'ready',
      tab: 'tutor',
      pendingSelectionAction: {
        id: 'pending-strict',
        action: 'explain',
        anchor,
        surroundingContext: '上下文',
        documentTitle: '代数讲义',
      },
    })
    render(
      <StrictMode>
        <AgentChatPanel />
      </StrictMode>,
    )
    await waitFor(() =>
      expect(
        api.invoke.mock.calls.filter(([channel]) => channel === 'agent.startTurn'),
      ).toHaveLength(1),
    )
    expect(api.listeners).toHaveLength(1)
    await new Promise((resolve) => setTimeout(resolve, 25))
    expect(api.invoke.mock.calls.some(([channel]) => channel === 'agent.cancelTurn')).toBe(false)
    expect(api.unsubscribe).toHaveBeenCalled()
    const request = lastStartRequest(api)
    act(() =>
      api.emit({
        sessionId: request.sessionId,
        event: { type: 'turn.started', turnId: request.turnId, role: 'tutor', startedAt: '' },
      }),
    )
    act(() =>
      api.emit({
        sessionId: request.sessionId,
        event: { type: 'delta.text', turnId: request.turnId, text: '严格模式回答' },
      }),
    )
    runFrames()
    expect(await screen.findByText('严格模式回答')).toBeVisible()
  })

  it('uses the live reader page instead of the debounced saved page', async () => {
    const api = installApi()
    await renderPanel()
    act(() => useShell.getState().setLivePage('doc', 6))
    fireEvent.click(screen.getByText('我该如何阅读这一页？'))
    await waitFor(() => expect(
      api.invoke.mock.calls.filter(([channel]) => channel === 'agent.startTurn'),
    ).toHaveLength(1))
    expect(lastStartRequest(api).currentPage).toBe(6)
  })

  it('settles running tool pills when the turn is cancelled or errors', async () => {
    const api = installApi()
    await renderPanel()
    fireEvent.click(screen.getByText('我该如何阅读这一页？'))
    await waitFor(() =>
      expect(
        api.invoke.mock.calls.filter(([channel]) => channel === 'agent.startTurn'),
      ).toHaveLength(1),
    )
    const first = lastStartRequest(api)
    act(() => {
      api.emit({
        sessionId: first.sessionId,
        event: { type: 'turn.started', turnId: first.turnId, role: 'tutor', startedAt: '' },
      })
      api.emit({
        sessionId: first.sessionId,
        event: {
          type: 'tool.started',
          turnId: first.turnId,
          toolCallId: 'call-1',
          toolName: 'read_document_context',
        },
      })
    })
    const firstPill = await screen.findByText('读取原文上下文')
    expect(firstPill.closest('.agent-tool')).toHaveAttribute('data-state', 'running')
    fireEvent.click(screen.getByRole('button', { name: '停止生成' }))
    await waitFor(() =>
      expect(screen.getByText('读取原文上下文').closest('.agent-tool')).toHaveAttribute(
        'data-state',
        'cancelled',
      ),
    )
    expect(screen.getByText('已停止生成')).toBeVisible()

    const input = screen.getByLabelText('向智能体提问')
    fireEvent.change(input, { target: { value: '再试一次' } })
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' })
    await waitFor(() =>
      expect(
        api.invoke.mock.calls.filter(([channel]) => channel === 'agent.startTurn'),
      ).toHaveLength(2),
    )
    const second = lastStartRequest(api)
    act(() => {
      api.emit({
        sessionId: second.sessionId,
        event: { type: 'turn.started', turnId: second.turnId, role: 'tutor', startedAt: '' },
      })
      api.emit({
        sessionId: second.sessionId,
        event: {
          type: 'tool.started',
          turnId: second.turnId,
          toolCallId: 'call-2',
          toolName: 'search_cards',
        },
      })
    })
    expect((await screen.findByText('检索知识卡片')).closest('.agent-tool')).toHaveAttribute(
      'data-state',
      'running',
    )
    act(() =>
      api.emit({
        sessionId: second.sessionId,
        event: {
          type: 'turn.error',
          turnId: second.turnId,
          code: 'PROVIDER_ERROR',
          message: '模型服务失败',
        },
      }),
    )
    await waitFor(() =>
      expect(screen.getByText('检索知识卡片').closest('.agent-tool')).toHaveAttribute(
        'data-state',
        'failed',
      ),
    )
  })

  it('does not let a late clear/cancel response wipe a turn started right after clearing', async () => {
    let resolveCancel!: (value: unknown) => void
    let cancelPayload: { sessionId: string; turnId: string; clearSession?: boolean } | undefined
    const api = installApi({
      invokeImpl: (channel, request) => {
        if (channel === 'agent.cancelTurn') {
          cancelPayload = request as typeof cancelPayload
          return new Promise((resolve) => {
            resolveCancel = resolve
          })
        }
        return undefined
      },
    })
    await renderPanel()
    fireEvent.click(screen.getByText('我该如何阅读这一页？'))
    await waitFor(() => expect(lastStartRequest(api)).toBeTruthy())
    const oldRequest = lastStartRequest(api)
    fireEvent.click(screen.getByRole('button', { name: '清空会话' }))
    await waitFor(() => expect(cancelPayload).toMatchObject({ sessionId: oldRequest.sessionId, clearSession: true }))
    expect(document.querySelectorAll('.agent-message').length).toBe(0)
    fireEvent.click(screen.getByText('我该如何阅读这一页？'))
    await waitFor(() =>
      expect(
        api.invoke.mock.calls.filter(([channel]) => channel === 'agent.startTurn'),
      ).toHaveLength(2),
    )
    const newRequest = lastStartRequest(api)
    expect(newRequest.sessionId).not.toBe(oldRequest.sessionId)
    expect(newRequest.sessionId).toMatch(UUID_RE)
    expect(useAgentStore.getState().sessions.doc?.activeTurn?.turnId).toBe(newRequest.turnId)
    await act(async () => {
      resolveCancel({
        ok: true,
        data: { turnId: cancelPayload!.turnId, cancelled: false },
      })
    })
    const session = useAgentStore.getState().sessions.doc!
    expect(session.activeTurn?.turnId).toBe(newRequest.turnId)
    expect(session.running).toBe(true)
    expect(session.messages).toHaveLength(2)
    expect(screen.getByRole('button', { name: '停止生成' })).toBeInTheDocument()
  })

  it('uses UUID sessionIds for document-less conversations and rotates on clear', async () => {
    const api = installApi()
    useShell.setState({
      documents: [],
      documentId: undefined,
      spaceId: undefined,
      status: 'ready',
      tab: 'tutor',
    })
    render(<AgentChatPanel />)
    await flushPromises()
    expect(screen.queryByText('我该如何阅读这一页？')).toBeNull()
    fireEvent.click(screen.getByText('如何快速读懂一篇论文？'))
    await waitFor(() =>
      expect(
        api.invoke.mock.calls.filter(([channel]) => channel === 'agent.startTurn'),
      ).toHaveLength(1),
    )
    const first = lastStartRequest(api).sessionId
    expect(first).not.toBe('global')
    expect(first).toMatch(UUID_RE)
    fireEvent.click(screen.getByRole('button', { name: '清空会话' }))
    await waitFor(() =>
      expect(api.invoke).toHaveBeenCalledWith(
        'agent.cancelTurn',
        expect.objectContaining({ sessionId: first, clearSession: true }),
      ),
    )
    fireEvent.click(screen.getByText('如何快速读懂一篇论文？'))
    await waitFor(() =>
      expect(
        api.invoke.mock.calls.filter(([channel]) => channel === 'agent.startTurn'),
      ).toHaveLength(2),
    )
    const second = lastStartRequest(api).sessionId
    expect(second).toMatch(UUID_RE)
    expect(second).not.toBe(first)
    expect(second).not.toBe('global')
  })

  it('virtualizes long conversations and keeps completed message DOM stable while streaming', async () => {
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600)
    const api = installApi()
    useShell.setState({
      documents: [documentFixture],
      documentId: 'doc',
      spaceId: 'space',
      status: 'ready',
      tab: 'tutor',
    })
    const messages: AgentMessage[] = Array.from({ length: 120 }, (_, index) => ({
      id: `m-${index}`,
      role: index % 2 === 0 ? 'user' : 'assistant',
      text: `历史消息 ${index}`,
      thinking: '',
      createdAt: '',
      roleId: 'tutor',
      citations: [],
      tools: [],
      cards: [],
    }))
    const session: AgentSession = {
      key: 'doc',
      sessionId: 'doc',
      generation: 0,
      role: 'tutor',
      running: false,
      messages,
    }
    useAgentStore.setState({ sessions: { doc: session } })
    render(<AgentChatPanel />)
    const container = document.querySelector('.agent-messages') as HTMLDivElement
    fireEvent.scroll(container, { target: { scrollTop: 0 } })
    await waitFor(() =>
      expect(document.querySelectorAll('.agent-row').length).toBeLessThan(120),
    )
    expect(document.querySelectorAll('.agent-row').length).toBeLessThan(40)
    expect(document.querySelector('.agent-row[data-row-id="m-0"]')).not.toBeNull()
    expect(document.querySelector('.agent-row[data-row-id="m-119"]')).toBeNull()
    expect(document.querySelectorAll('.agent-virtual-spacer').length).toBeGreaterThan(0)

    fireEvent.scroll(container, { target: { scrollTop: 100 * 160 } })
    await waitFor(() =>
      expect(document.querySelector('.agent-row[data-row-id="m-100"]')).not.toBeNull(),
    )
    expect(document.querySelector('.agent-row[data-row-id="m-0"]')).toBeNull()
    expect(document.querySelectorAll('.agent-row').length).toBeLessThan(40)
    // keep the API reference used so lint/type-completeness stays explicit
    expect(api.listeners).toHaveLength(1)

    const stableSession: AgentSession = {
      key: 'doc',
      sessionId: 'doc',
      generation: 0,
      role: 'tutor',
      running: false,
      messages: [
        {
          id: 'old',
          role: 'assistant',
          text: '旧回答',
          thinking: '',
          createdAt: '',
          roleId: 'tutor',
          citations: [],
          tools: [],
          cards: [],
        },
      ],
    }
    cleanup()
    useAgentStore.setState({ sessions: { doc: stableSession } })
    render(<AgentChatPanel />)
    expect(await screen.findByText('旧回答')).toBeVisible()
    const oldNode = document.querySelector('.agent-row[data-row-id="old"] .agent-message')
    const input = screen.getByLabelText('向智能体提问')
    fireEvent.change(input, { target: { value: '新问题' } })
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' })
    await waitFor(() =>
      expect(
        api.invoke.mock.calls.filter(([channel]) => channel === 'agent.startTurn'),
      ).toHaveLength(1),
    )
    const request = lastStartRequest(api)
    act(() => {
      api.emit({
        sessionId: request.sessionId,
        event: { type: 'turn.started', turnId: request.turnId, role: 'tutor', startedAt: '' },
      })
      api.emit({
        sessionId: request.sessionId,
        event: { type: 'delta.text', turnId: request.turnId, text: '新回答' },
      })
    })
    runFrames()
    expect(await screen.findByText('新回答')).toBeVisible()
    expect(document.querySelector('.agent-row[data-row-id="old"] .agent-message')).toBe(oldNode)
  })
})

describe('ModelSettingsDialog hardening', () => {
  it('ignores stale reads, locks form while loading, isolates keys and validates URLs consistently', async () => {
    const secret = 'sk-deepseek-secret-xyz'
    let getCalls = 0
    let resolveOld!: (value: unknown) => void
    let settings = makeSettings({ activeProvider: 'openai-compatible' })
    const updates: unknown[] = []
    installApi({
      settings: () => settings,
      invokeImpl: (channel, request) => {
        if (channel === 'settings.get') {
          getCalls++
          if (getCalls === 1) {
            return new Promise((resolve) => {
              resolveOld = resolve
            })
          }
          return undefined
        }
        if (channel === 'settings.update') {
          const input = request as {
            activeProvider?: ModelProviderPresetId
            providers?: Record<string, Record<string, unknown>>
          }
          updates.push(input)
          const providerId = input.activeProvider ?? settings.activeProvider
          const patch = input.providers?.[providerId] ?? {}
          const next = structuredClone(settings)
          if (input.activeProvider) next.activeProvider = input.activeProvider
          if (patch.apiKey === null) next.providers[providerId].hasApiKey = false
          else if (typeof patch.apiKey === 'string') next.providers[providerId].hasApiKey = true
          if (typeof patch.baseUrl === 'string') next.providers[providerId].baseUrl = patch.baseUrl
          if (typeof patch.model === 'string') next.providers[providerId].model = patch.model
          settings = next
          return { ok: true, data: next }
        }
        return undefined
      },
    })
    useShell.setState({ settingsOpen: true })
    render(<ModelSettingsDialog />)
    await waitFor(() => expect(getCalls).toBe(1))
    expect(screen.getByLabelText('正在读取模型设置')).toBeInTheDocument()
    expect(screen.queryAllByRole('radio')).toHaveLength(0)
    expect(screen.queryByRole('button', { name: '保存设置' })).toBeNull()

    act(() => useShell.setState({ settingsOpen: false }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    act(() => useShell.setState({ settingsOpen: true }))
    await waitFor(() =>
      expect(screen.getByRole('radio', { name: /OpenAI 兼容/ })).toHaveAttribute(
        'aria-checked',
        'true',
      ),
    )
    expect(getCalls).toBe(2)
    await waitFor(() => expect(screen.getByRole('button', { name: '保存设置' })).not.toBeDisabled())
    await act(async () => {
      resolveOld({ ok: true, data: makeSettings({ activeProvider: 'fake-agent' }) })
      await Promise.resolve()
    })
    expect(screen.getByRole('radio', { name: /OpenAI 兼容/ })).toHaveAttribute(
      'aria-checked',
      'true',
    )

    fireEvent.click(screen.getByRole('radio', { name: /DeepSeek/ }))
    expect(screen.getByRole('radio', { name: /DeepSeek/ })).toHaveAttribute('aria-checked', 'true')
    fireEvent.change(screen.getByLabelText('API Key'), { target: { value: secret } })
    fireEvent.click(screen.getByRole('radio', { name: /OpenAI 兼容/ }))
    expect(screen.getByLabelText('API Key')).toHaveValue('')
    fireEvent.change(screen.getByLabelText('API Key'), { target: { value: 'sk-openai-typed' } })
    fireEvent.click(screen.getByRole('radio', { name: /DeepSeek/ }))
    expect(screen.getByLabelText('API Key')).toHaveValue(secret)

    for (const [value, message] of [
      ['https://user:pass@example.com/v1', 'Base URL 不应包含用户名或密码'],
      ['https://example.com/v1?x=1', 'Base URL 不应包含查询参数或片段'],
      ['https://example.com/v1#hash', 'Base URL 不应包含查询参数或片段'],
    ] as const) {
      fireEvent.change(screen.getByLabelText('Base URL'), { target: { value } })
      fireEvent.click(screen.getByRole('button', { name: '保存设置' }))
      expect(await screen.findByText(message)).toBeVisible()
      expect(updates).toHaveLength(0)
    }

    fireEvent.change(screen.getByLabelText('Base URL'), {
      target: { value: 'http://localhost:11434/v1' },
    })
    fireEvent.change(screen.getByLabelText('Model'), { target: { value: 'deepseek-chat' } })
    fireEvent.click(screen.getByRole('button', { name: '保存设置' }))
    await waitFor(() => expect(updates).toHaveLength(1))
    expect(updates[0]).toEqual({
      activeProvider: 'deepseek',
      providers: {
        deepseek: {
          baseUrl: 'http://localhost:11434/v1',
          model: 'deepseek-chat',
          apiKey: secret,
        },
      },
    })
    await waitFor(() =>
      expect(
        screen.getByText('已保存当前服务商配置；其他服务商仍有未保存草稿'),
      ).toBeVisible(),
    )
    expect(useShell.getState().settingsOpen).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    await waitFor(() => expect(useShell.getState().settingsOpen).toBe(false))
    expect(document.body.innerHTML).not.toContain(secret)
    expect(document.body.innerHTML).not.toContain('sk-openai-typed')

    act(() => useShell.setState({ settingsOpen: true }))
    await waitFor(() =>
      expect(screen.getByRole('radio', { name: /DeepSeek/ })).toHaveAttribute('aria-checked', 'true'),
    )
    await waitFor(() => expect(screen.getByRole('button', { name: '保存设置' })).not.toBeDisabled())
    expect(screen.getByLabelText('API Key')).toHaveValue('')
    expect(document.body.innerHTML).not.toContain(secret)
    expect(document.body.innerHTML).not.toContain('sk-openai-typed')
    fireEvent.change(screen.getByLabelText('API Key'), { target: { value: 'sk-temp-memory' } })
    expect(screen.getByLabelText('API Key')).toHaveValue('sk-temp-memory')
    act(() => useShell.setState({ settingsOpen: false }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    act(() => useShell.setState({ settingsOpen: true }))
    await waitFor(() => expect(screen.getByLabelText('API Key')).toHaveValue(''))
    expect(document.body.innerHTML).not.toContain('sk-temp-memory')
  })
})
