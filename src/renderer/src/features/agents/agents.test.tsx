// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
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
import { MarkdownContent } from './MarkdownContent.tsx'
import { ModelSettingsDialog } from './ModelSettingsDialog.tsx'
import { flushPendingDeltas, useAgentStore } from './store.ts'

type ProviderOverrides = Partial<
  Record<ModelProviderPresetId, Partial<AppSettings['providers'][ModelProviderPresetId]>>
>

function makeSettings(
  overrides: Partial<AppSettings> = {},
  providerOverrides: ProviderOverrides = {},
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
    if (channel === 'cards.create') {
      const input = request as { title: string; body: string; tags?: string[]; source?: unknown }
      return {
        ok: true,
        data: {
          id: 'card-1',
          title: input.title,
          body: input.body,
          tags: input.tags ?? [],
          source: input.source,
          relatedCardIds: [],
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
      }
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
    value: vi.fn((id: number) => {
      frames.delete(id)
    }),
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
    action?: string
    documentId?: string
    currentPage?: number
  }
}

describe('AgentComposer', () => {
  it('never sends during Chinese IME composition or legacy keyCode 229, and supports Shift+Enter', () => {
    const onSend = vi.fn()
    const onStop = vi.fn()
    render(<AgentComposer running={false} onSend={onSend} onStop={onStop} />)
    const input = screen.getByLabelText('向智能体提问')
    fireEvent.change(input, { target: { value: '梯度下降' } })

    fireEvent.compositionStart(input)
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' })
    expect(onSend).not.toHaveBeenCalled()
    fireEvent.compositionEnd(input)

    const legacy = new KeyboardEvent('keydown', {
      key: 'Enter',
      code: 'Enter',
      bubbles: true,
      cancelable: true,
    })
    Object.defineProperty(legacy, 'keyCode', { value: 229 })
    fireEvent(input, legacy)
    expect(onSend).not.toHaveBeenCalled()

    const composing = new KeyboardEvent('keydown', {
      key: 'Enter',
      code: 'Enter',
      bubbles: true,
      cancelable: true,
    })
    Object.defineProperty(composing, 'isComposing', { value: true })
    fireEvent(input, composing)
    expect(onSend).not.toHaveBeenCalled()

    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter', shiftKey: true })
    expect(onSend).not.toHaveBeenCalled()

    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' })
    expect(onSend).toHaveBeenCalledExactlyOnceWith('梯度下降')
    expect(input).toHaveValue('')
  })

  it('switches the send button to stop while running and sends via button click', () => {
    const onSend = vi.fn()
    const onStop = vi.fn()
    const { rerender } = render(<AgentComposer running={false} onSend={onSend} onStop={onStop} />)
    const input = screen.getByLabelText('向智能体提问')
    expect(screen.getByRole('button', { name: '发送' })).toBeDisabled()
    fireEvent.change(input, { target: { value: '举例说明' } })
    fireEvent.click(screen.getByRole('button', { name: '发送' }))
    expect(onSend).toHaveBeenCalledExactlyOnceWith('举例说明')

    rerender(<AgentComposer running={true} onSend={onSend} onStop={onStop} />)
    fireEvent.click(screen.getByRole('button', { name: '停止生成' }))
    expect(onStop).toHaveBeenCalledOnce()
    fireEvent.change(input, { target: { value: '运行中输入' } })
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' })
    expect(onSend).toHaveBeenCalledTimes(1)
  })
})

describe('AgentChatPanel', () => {
  it('switches roles and sends the active role with document context', async () => {
    const api = installApi()
    await renderPanel()
    expect(screen.getByRole('button', { name: '伴读助教' })).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(screen.getByRole('button', { name: '科研助手' }))
    expect(screen.getByRole('button', { name: '科研助手' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: '伴读助教' })).toHaveAttribute('aria-pressed', 'false')

    fireEvent.click(screen.getByText('我该如何阅读这一页？'))
    await waitFor(() => expect(lastStartRequest(api)).toBeTruthy())
    expect(lastStartRequest(api)).toMatchObject({
      role: 'researcher',
      prompt: '我该如何阅读这一页？',
      documentId: 'doc',
      currentPage: 2,
    })
    expect(lastStartRequest(api).sessionId).toMatch(UUID_RE)
    expect(useAgentStore.getState().sessions.doc?.role).toBe('researcher')
  })

  it('opens model settings from the provider pill', async () => {
    const api = installApi()
    await renderPanel()
    const pill = await screen.findByRole('button', { name: /本地演示/ })
    fireEvent.click(pill)
    expect(useShell.getState().settingsOpen).toBe(true)
    expect(api.invoke).toHaveBeenCalledWith('settings.get')
  })

  it('coalesces streamed deltas into one update per frame, cancels cleanly and continues the same session', async () => {
    const api = installApi()
    await renderPanel()
    const input = screen.getByLabelText('向智能体提问')
    fireEvent.change(input, { target: { value: '解释梯度下降' } })
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' })
    await waitFor(() => expect(lastStartRequest(api)).toBeTruthy())
    const request = lastStartRequest(api)
    const sessionId = request.sessionId
    expect(sessionId).toMatch(UUID_RE)
    expect(request).toMatchObject({ role: 'tutor', prompt: '解释梯度下降' })
    expect(screen.getByText('解释梯度下降')).toBeVisible()
    expect(screen.getByLabelText('正在生成')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '停止生成' })).toBeVisible()

    const notifications = vi.fn()
    const unsubscribe = useAgentStore.subscribe(notifications)
    act(() => {
      api.emit({
        sessionId,
        event: { type: 'turn.started', turnId: request.turnId, role: 'tutor', startedAt: '' },
      })
      api.emit({
        sessionId,
        event: { type: 'delta.thinking', turnId: request.turnId, text: '先分析' },
      })
      api.emit({
        sessionId,
        event: { type: 'delta.text', turnId: request.turnId, text: '第一段' },
      })
      api.emit({
        sessionId,
        event: { type: 'delta.text', turnId: request.turnId, text: '第二段' },
      })
    })
    expect(frames.size).toBe(1)
    expect(notifications).not.toHaveBeenCalled()
    expect(screen.queryByText('第一段第二段')).toBeNull()
    runFrames()
    unsubscribe()
    expect(notifications).toHaveBeenCalledTimes(1)
    expect(screen.getByText('第一段第二段')).toBeVisible()
    expect(screen.getByText('思考过程')).toBeVisible()
    expect(screen.getByText('先分析')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '停止生成' }))
    await waitFor(() =>
      expect(api.invoke).toHaveBeenCalledWith('agent.cancelTurn', {
        sessionId,
        turnId: request.turnId,
      }),
    )
    await waitFor(() => expect(screen.getByText('已停止生成')).toBeVisible())
    expect(screen.getByRole('button', { name: '发送' })).toBeInTheDocument()

    act(() =>
      api.emit({
        sessionId,
        event: { type: 'delta.text', turnId: request.turnId, text: '迟到片段' },
      }),
    )
    runFrames()
    expect(screen.queryByText(/迟到片段/)).toBeNull()

    fireEvent.change(input, { target: { value: '继续提问' } })
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' })
    await waitFor(() =>
      expect(
        api.invoke.mock.calls.filter(([channel]) => channel === 'agent.startTurn'),
      ).toHaveLength(2),
    )
    const second = lastStartRequest(api)
    expect(second.sessionId).toBe(sessionId)
    expect(second.turnId).not.toBe(request.turnId)
    act(() =>
      api.emit({
        sessionId,
        event: { type: 'delta.text', turnId: second.turnId, text: '恢复后的回答' },
      }),
    )
    runFrames()
    expect(screen.getByText('恢复后的回答')).toBeVisible()
    act(() =>
      api.emit({
        sessionId,
        event: { type: 'turn.completed', turnId: second.turnId, completedAt: '' },
      }),
    )
    await waitFor(() => expect(screen.queryByRole('button', { name: '停止生成' })).toBeNull())
    expect(screen.getByRole('button', { name: '发送' })).toBeInTheDocument()
  })

  it('clears the conversation and rotates the sessionId for the next turn', async () => {
    const api = installApi()
    await renderPanel()
    fireEvent.click(screen.getByText('我该如何阅读这一页？'))
    await waitFor(() => expect(lastStartRequest(api)).toBeTruthy())
    const first = lastStartRequest(api)
    act(() =>
      api.emit({
        sessionId: first.sessionId,
        event: { type: 'turn.completed', turnId: first.turnId, completedAt: '' },
      }),
    )
    await waitFor(() => expect(screen.queryByRole('button', { name: '停止生成' })).toBeNull())
    expect(document.querySelectorAll('.agent-message').length).toBeGreaterThan(0)
    fireEvent.click(screen.getByRole('button', { name: '清空会话' }))
    await waitFor(() => expect(document.querySelectorAll('.agent-message').length).toBe(0))
    expect(screen.getByText('我该如何阅读这一页？')).toBeVisible()
    expect(first.sessionId).toMatch(UUID_RE)
    expect(api.invoke).toHaveBeenCalledWith(
      'agent.cancelTurn',
      expect.objectContaining({ sessionId: first.sessionId, clearSession: true }),
    )
    fireEvent.click(screen.getByText('我该如何阅读这一页？'))
    await waitFor(() =>
      expect(
        api.invoke.mock.calls.filter(([channel]) => channel === 'agent.startTurn'),
      ).toHaveLength(2),
    )
    const nextSessionId = lastStartRequest(api).sessionId
    expect(nextSessionId).not.toBe(first.sessionId)
    expect(nextSessionId).toMatch(UUID_RE)
  })

  it('handles selection actions, tool pills, citation jumps and card drafts', async () => {
    const api = installApi()
    await renderPanel()
    const anchor = {
      documentId: 'doc',
      page: 3,
      exactQuote: '线性映射',
      prefix: '前文',
      suffix: '后文',
      rects: [{ x: 0.1, y: 0.1, width: 0.2, height: 0.04 }],
    }
    act(() => {
      useShell.getState().dispatchSelectionAction({
        action: 'derive-formula',
        anchor,
        surroundingContext: '代数中的线性映射',
        documentTitle: '代数讲义',
      })
    })
    await waitFor(() => expect(lastStartRequest(api)).toBeTruthy())
    const request = lastStartRequest(api)
    expect(request.sessionId).toMatch(UUID_RE)
    expect(request).toMatchObject({
      role: 'tutor',
      prompt: '推导公式',
      action: 'derive-formula',
      selection: anchor,
      surroundingContext: '代数中的线性映射',
      documentId: 'doc',
      currentPage: 3,
    })
    expect(useShell.getState().pendingSelectionAction).toBeUndefined()
    expect(screen.getByText('线性映射')).toBeVisible()
    const contextChip = screen.getByRole('button', { name: 'P.3' })
    fireEvent.click(contextChip)
    expect(useShell.getState().pendingJump?.target.anchor).toEqual(anchor)
    act(() => {
      const pending = useShell.getState().pendingJump
      if (pending) useShell.getState().clearPendingJump(pending.id)
    })

    act(() => {
      api.emit({
        sessionId: request.sessionId,
        event: { type: 'turn.started', turnId: request.turnId, role: 'tutor', startedAt: '' },
      })
      api.emit({
        sessionId: request.sessionId,
        event: {
          type: 'tool.started',
          turnId: request.turnId,
          toolCallId: 'call-1',
          toolName: 'read_document_context',
          summary: '读取第 3 页及相邻页',
        },
      })
    })
    const toolLabel = await screen.findByText('读取原文上下文')
    expect(toolLabel.closest('.agent-tool')).toHaveAttribute('data-state', 'running')
    expect(screen.getByText('读取第 3 页及相邻页')).toBeVisible()

    act(() => {
      api.emit({
        sessionId: request.sessionId,
        event: {
          type: 'tool.completed',
          turnId: request.turnId,
          toolCallId: 'call-1',
          toolName: 'read_document_context',
          ok: true,
          summary: '读取第 3 页及相邻页',
        },
      })
      api.emit({
        sessionId: request.sessionId,
        event: {
          type: 'citation.added',
          turnId: request.turnId,
          citation: {
            label: '代数讲义 P.6',
            anchor: { documentId: 'doc', page: 6, exactQuote: '线性变换' },
          },
        },
      })
    })
    expect(toolLabel.closest('.agent-tool')).toHaveAttribute('data-state', 'done')
    const streamChip = screen.getByRole('button', { name: 'P.6' })
    expect(streamChip).toBeVisible()
    fireEvent.click(streamChip)
    expect(useShell.getState().pendingJump?.target.anchor.page).toBe(6)

    act(() =>
      api.emit({
        sessionId: request.sessionId,
        event: {
          type: 'card.suggested',
          turnId: request.turnId,
          draft: {
            title: '线性映射笔记',
            body: '定义与公式 $f(x)=Ax$',
            tags: ['数学'],
            source: {
              documentId: 'doc',
              documentTitle: '代数讲义',
              page: 3,
              exactQuote: '线性映射',
              quote: '线性映射',
            },
          },
        },
      }),
    )
    expect(await screen.findByText('线性映射笔记')).toBeVisible()
    expect(screen.getByText('数学')).toBeVisible()
    expect(screen.getByRole('button', { name: '一键保存' })).toBeVisible()
    expect(screen.getByRole('button', { name: '查看来源 代数讲义 第 3 页' })).toBeVisible()

    act(() =>
      api.emit({
        sessionId: request.sessionId,
        event: { type: 'delta.thinking', turnId: request.turnId, text: '内部推理过程' },
      }),
    )
    runFrames()
    expect(screen.getByText('思考过程')).toBeVisible()
    expect(screen.getByText('内部推理过程')).toBeInTheDocument()
  })

  it('saves card drafts once, retries failures and bumps cardsVersion on success', async () => {
    let attempts = 0
    let resolveSecond!: (value: unknown) => void
    const create = vi.fn((request: unknown) => {
      attempts++
      if (attempts === 1) {
        return Promise.resolve({ ok: false, error: { code: 'STORAGE_ERROR', message: 'failed' } })
      }
      return new Promise((resolve) => {
        resolveSecond = resolve
      })
    })
    const api = installApi({
      invokeImpl: (channel, request) => {
        if (channel === 'cards.create') return create(request)
        return undefined
      },
    })
    await renderPanel()
    fireEvent.click(screen.getByText('我该如何阅读这一页？'))
    await waitFor(() => expect(lastStartRequest(api)).toBeTruthy())
    const request = lastStartRequest(api)
    act(() => {
      api.emit({
        sessionId: request.sessionId,
        event: { type: 'turn.started', turnId: request.turnId, role: 'tutor', startedAt: '' },
      })
      api.emit({
        sessionId: request.sessionId,
        event: {
          type: 'card.suggested',
          turnId: request.turnId,
          draft: {
            title: '梯度下降笔记',
            body: '更新规则',
            tags: ['tutor', 'explain'],
            source: {
              documentId: 'doc',
              documentTitle: '代数讲义',
              page: 2,
              exactQuote: '梯度下降',
            },
          },
        },
      })
    })
    fireEvent.click(await screen.findByRole('button', { name: '一键保存' }))
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('保存卡片失败'))
    expect(create).toHaveBeenCalledTimes(1)
    expect(useShell.getState().cardsVersion).toBe(0)
    expect(screen.getByRole('button', { name: '重试保存' })).toBeVisible()

    const retry = screen.getByRole('button', { name: '重试保存' })
    fireEvent.click(retry)
    fireEvent.click(retry)
    expect(create).toHaveBeenCalledTimes(2)
    expect(screen.getByRole('button', { name: '保存中…' })).toBeDisabled()
    await act(async () => {
      resolveSecond({ ok: true, data: { id: 'saved-card' } })
    })
    await waitFor(() => expect(screen.getByRole('button', { name: '已保存' })).toBeDisabled())
    expect(useShell.getState().cardsVersion).toBe(1)
    expect(screen.getByText('已保存到知识卡片')).toBeVisible()
    expect(create.mock.calls[1]![0]).toMatchObject({
      title: '梯度下降笔记',
      body: '更新规则',
      tags: ['tutor', 'explain'],
      source: { documentId: 'doc', documentTitle: '代数讲义', page: 2 },
    })
    fireEvent.click(screen.getByRole('button', { name: '已保存' }))
    expect(create).toHaveBeenCalledTimes(2)
  })
})

describe('MarkdownContent', () => {
  it('renders inline and block LaTeX formulas with KaTeX', async () => {
    const text =
      '梯度下降公式：$\\nabla_\\theta \\mathcal{L}(\\theta)$\n\n$$\\theta_{t+1} = \\theta_t - \\eta \\nabla_\\theta \\mathcal{L}(\\theta_t)$$\n'
    const { container } = render(<MarkdownContent text={text} streaming />)
    await waitFor(() =>
      expect(container.querySelectorAll('.katex').length).toBeGreaterThanOrEqual(2),
    )
    expect(container.querySelector('.katex-error')).toBeNull()
    expect(container.querySelector('.katex-display')).not.toBeNull()
    expect(container.textContent).toContain('梯度下降公式')
  })
})

describe('ModelSettingsDialog', () => {
  it('switches providers, never echoes plaintext keys, preserves blank keys and clears with null', async () => {
    const secret = 'sk-user-typed-secret-999'
    let settings = makeSettings(
      { activeProvider: 'deepseek' },
      { deepseek: { hasApiKey: true } },
    )
    const api = installApi({
      settings: () => settings,
      invokeImpl: async (channel, request) => {
        if (channel !== 'settings.update') return undefined
        const input = request as {
          activeProvider?: ModelProviderPresetId
          providers?: Partial<
            Record<ModelProviderPresetId, { baseUrl?: string; model?: string; apiKey?: string | null }>
          >
        }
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
      },
    })
    useShell.setState({ settingsOpen: true })
    render(<ModelSettingsDialog />)
    const dialog = await screen.findByRole('dialog', { name: '模型设置' })
    expect(dialog).toBeVisible()
    await waitFor(() =>
      expect(screen.getByRole('radio', { name: /DeepSeek/ })).toHaveAttribute('aria-checked', 'true'),
    )
    expect(screen.getByTestId('api-key-status')).toHaveTextContent('已配置')
    expect(screen.getByLabelText('Base URL')).toHaveAttribute('placeholder', 'https://api.deepseek.com')
    expect(screen.getByLabelText('Model')).toHaveAttribute('placeholder', 'deepseek-chat')
    expect(screen.getByLabelText('API Key')).toHaveValue('')
    expect(document.body.innerHTML).not.toContain(secret)

    fireEvent.click(screen.getByRole('button', { name: '保存设置' }))
    await waitFor(() =>
      expect(api.invoke).toHaveBeenCalledWith('settings.update', {
        activeProvider: 'deepseek',
        providers: { deepseek: { baseUrl: '', model: '' } },
      }),
    )
    const blankSave = api.invoke.mock.calls.find(([channel]) => channel === 'settings.update')![1] as {
      providers: Record<string, Record<string, unknown>>
    }
    expect('apiKey' in blankSave.providers.deepseek!).toBe(false)
    await waitFor(() => expect(useShell.getState().settingsOpen).toBe(false))

    act(() => useShell.setState({ settingsOpen: true }))
    await waitFor(() =>
      expect(screen.getByRole('radio', { name: /DeepSeek/ })).toHaveAttribute('aria-checked', 'true'),
    )
    fireEvent.change(screen.getByLabelText('API Key'), { target: { value: secret } })
    fireEvent.change(screen.getByLabelText('Model'), { target: { value: 'deepseek-reasoner' } })
    fireEvent.click(screen.getByRole('button', { name: '保存设置' }))
    await waitFor(() =>
      expect(api.invoke).toHaveBeenLastCalledWith('settings.update', {
        activeProvider: 'deepseek',
        providers: { deepseek: { baseUrl: '', model: 'deepseek-reasoner', apiKey: secret } },
      }),
    )
    await waitFor(() => expect(useShell.getState().settingsOpen).toBe(false))
    expect(document.body.innerHTML).not.toContain(secret)

    act(() => useShell.setState({ settingsOpen: true }))
    await waitFor(() => expect(screen.getByTestId('api-key-status')).toHaveTextContent('已配置'))
    expect(screen.getByLabelText('API Key')).toHaveValue('')
    expect(document.body.innerHTML).not.toContain(secret)

    fireEvent.click(screen.getByRole('button', { name: '清除密钥 (null)' }))
    await waitFor(() =>
      expect(api.invoke).toHaveBeenCalledWith('settings.update', {
        providers: { deepseek: { apiKey: null } },
      }),
    )
    await waitFor(() => expect(screen.getByTestId('api-key-status')).toHaveTextContent('未配置'))

    fireEvent.click(screen.getByRole('radio', { name: /OpenAI 兼容/ }))
    expect(screen.getByLabelText('Base URL')).toHaveAttribute('placeholder', 'https://api.openai.com/v1')
    expect(screen.getByLabelText('Model')).toHaveAttribute('placeholder', 'gpt-4o-mini')
    fireEvent.change(screen.getByLabelText('Base URL'), { target: { value: 'file:///etc/passwd' } })
    fireEvent.click(screen.getByRole('button', { name: '保存设置' }))
    expect(await screen.findByText('Base URL 仅支持 http 或 https 协议')).toBeVisible()

    fireEvent.change(screen.getByLabelText('Base URL'), {
      target: { value: 'https://gateway.example/v1' },
    })
    fireEvent.change(screen.getByLabelText('Model'), { target: { value: 'my-model' } })
    fireEvent.click(screen.getByRole('button', { name: '保存设置' }))
    await waitFor(() =>
      expect(api.invoke).toHaveBeenLastCalledWith('settings.update', {
        activeProvider: 'openai-compatible',
        providers: {
          'openai-compatible': { baseUrl: 'https://gateway.example/v1', model: 'my-model' },
        },
      }),
    )
    await waitFor(() => expect(useShell.getState().settingsOpen).toBe(false))

    act(() => useShell.setState({ settingsOpen: true }))
    await waitFor(() =>
      expect(screen.getByRole('radio', { name: /OpenAI 兼容/ })).toHaveAttribute('aria-checked', 'true'),
    )
    fireEvent.click(screen.getByRole('radio', { name: /本地演示/ }))
    expect(screen.queryByLabelText('API Key')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '保存设置' }))
    await waitFor(() =>
      expect(api.invoke).toHaveBeenLastCalledWith('settings.update', {
        activeProvider: 'fake-agent',
        providers: { 'fake-agent': {} },
      }),
    )
  })
})
