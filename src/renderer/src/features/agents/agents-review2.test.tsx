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
import { CardDraftCard } from './CardDraftCard.tsx'
import { MarkdownContent } from './MarkdownContent.tsx'
import { ModelSettingsDialog } from './ModelSettingsDialog.tsx'
import { flushPendingDeltas, useAgentStore } from './store.ts'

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
  }
}

describe('ModelSettingsDialog clear-key isolation', () => {
  it('clearing one provider key never overwrites another provider unsaved draft or key', async () => {
    const secret = 'sk-openai-new-key'
    let settings = makeSettings(
      { activeProvider: 'openai-compatible' },
      {
        deepseek: { hasApiKey: true },
        'openai-compatible': { baseUrl: 'http://old.example/v1', model: 'old-model' },
      },
    )
    const updates: unknown[] = []
    installApi({
      settings: () => settings,
      invokeImpl: (channel, request) => {
        if (channel !== 'settings.update') return undefined
        const input = request as {
          activeProvider?: ModelProviderPresetId
          providers?: Record<string, Record<string, unknown>>
        }
        updates.push(input)
        const providerId = (input.activeProvider ??
          Object.keys(input.providers ?? {})[0] ??
          settings.activeProvider) as ModelProviderPresetId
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
    await waitFor(() =>
      expect(screen.getByRole('radio', { name: /OpenAI 兼容/ })).toHaveAttribute(
        'aria-checked',
        'true',
      ),
    )
    await waitFor(() => expect(screen.getByRole('button', { name: '保存设置' })).not.toBeDisabled())
    fireEvent.change(screen.getByLabelText('Base URL'), {
      target: { value: 'http://edited.example/v1' },
    })
    fireEvent.change(screen.getByLabelText('API Key'), { target: { value: secret } })

    fireEvent.click(screen.getByRole('radio', { name: /DeepSeek/ }))
    await waitFor(() => expect(screen.getByTestId('api-key-status')).toHaveTextContent('已配置'))
    fireEvent.click(screen.getByRole('button', { name: '清除密钥 (null)' }))
    await waitFor(() =>
      expect(updates).toContainEqual({ providers: { deepseek: { apiKey: null } } }),
    )
    await waitFor(() => expect(screen.getByTestId('api-key-status')).toHaveTextContent('未配置'))

    fireEvent.click(screen.getByRole('radio', { name: /OpenAI 兼容/ }))
    expect(screen.getByLabelText('Base URL')).toHaveValue('http://edited.example/v1')
    expect(screen.getByLabelText('API Key')).toHaveValue(secret)
    fireEvent.click(screen.getByRole('button', { name: '保存设置' }))
    await waitFor(() =>
      expect(updates.at(-1)).toEqual({
        activeProvider: 'openai-compatible',
        providers: {
          'openai-compatible': {
            baseUrl: 'http://edited.example/v1',
            model: 'old-model',
            apiKey: secret,
          },
        },
      }),
    )
  })

  it('saving one provider preserves other providers draft and closes only when no other drafts remain', async () => {
    const secret = 'sk-openai-unsaved-key'
    let settings = makeSettings(
      { activeProvider: 'openai-compatible' },
      {
        'openai-compatible': { baseUrl: 'http://old.example/v1', model: 'old-model' },
        deepseek: { baseUrl: 'https://api.deepseek.com', model: 'deepseek-chat' },
      },
    )
    const updates: unknown[] = []
    installApi({
      settings: () => settings,
      invokeImpl: (channel, request) => {
        if (channel !== 'settings.update') return undefined
        const input = request as {
          activeProvider?: ModelProviderPresetId
          providers?: Record<string, Record<string, unknown>>
        }
        updates.push(input)
        const providerId = (input.activeProvider ??
          Object.keys(input.providers ?? {})[0] ??
          settings.activeProvider) as ModelProviderPresetId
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
    await waitFor(() =>
      expect(screen.getByRole('radio', { name: /OpenAI 兼容/ })).toHaveAttribute(
        'aria-checked',
        'true',
      ),
    )
    await waitFor(() => expect(screen.getByRole('button', { name: '保存设置' })).not.toBeDisabled())
    fireEvent.change(screen.getByLabelText('Base URL'), {
      target: { value: 'http://edited-openai.example/v1' },
    })
    fireEvent.change(screen.getByLabelText('Model'), { target: { value: 'edited-model' } })
    fireEvent.change(screen.getByLabelText('API Key'), { target: { value: secret } })

    fireEvent.click(screen.getByRole('radio', { name: /DeepSeek/ }))
    await waitFor(() =>
      expect(screen.getByLabelText('Base URL')).toHaveValue('https://api.deepseek.com'),
    )
    fireEvent.click(screen.getByRole('button', { name: '保存设置' }))
    await waitFor(() =>
      expect(
        screen.getByText('已保存当前服务商配置；其他服务商仍有未保存草稿'),
      ).toBeVisible(),
    )
    expect(useShell.getState().settingsOpen).toBe(true)
    expect(updates.at(-1)).toEqual({
      activeProvider: 'deepseek',
      providers: {
        deepseek: { baseUrl: 'https://api.deepseek.com', model: 'deepseek-chat' },
      },
    })

    fireEvent.click(screen.getByRole('radio', { name: /OpenAI 兼容/ }))
    expect(screen.getByLabelText('Base URL')).toHaveValue('http://edited-openai.example/v1')
    expect(screen.getByLabelText('Model')).toHaveValue('edited-model')
    expect(screen.getByLabelText('API Key')).toHaveValue(secret)
    fireEvent.click(screen.getByRole('button', { name: '保存设置' }))
    await waitFor(() =>
      expect(updates.at(-1)).toEqual({
        activeProvider: 'openai-compatible',
        providers: {
          'openai-compatible': {
            baseUrl: 'http://edited-openai.example/v1',
            model: 'edited-model',
            apiKey: secret,
          },
        },
      }),
    )
    await waitFor(() => expect(useShell.getState().settingsOpen).toBe(false))
    expect(document.body.innerHTML).not.toContain(secret)
  })

  it('clears plaintext api key drafts when the dialog is closed and reopened', async () => {
    const secret = 'sk-discard-on-close'
    installApi({
      settings: () => makeSettings({ activeProvider: 'deepseek' }),
    })
    useShell.setState({ settingsOpen: true })
    render(<ModelSettingsDialog />)
    await waitFor(() =>
      expect(screen.getByRole('radio', { name: /DeepSeek/ })).toHaveAttribute('aria-checked', 'true'),
    )
    await waitFor(() => expect(screen.getByRole('button', { name: '保存设置' })).not.toBeDisabled())
    fireEvent.change(screen.getByLabelText('API Key'), { target: { value: secret } })
    expect(screen.getByLabelText('API Key')).toHaveValue(secret)
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    await waitFor(() => expect(useShell.getState().settingsOpen).toBe(false))
    expect(document.body.innerHTML).not.toContain(secret)

    act(() => useShell.setState({ settingsOpen: true }))
    await waitFor(() => expect(screen.getByRole('button', { name: '保存设置' })).not.toBeDisabled())
    expect(screen.getByLabelText('API Key')).toHaveValue('')
    expect(document.body.innerHTML).not.toContain(secret)
  })
})

describe('Renderer session and subscription hardening', () => {
  it('uses UUID session ids and surfaces a notice when clearing old history fails', async () => {
    const api = installApi({
      invokeImpl: (channel) => {
        if (channel === 'agent.cancelTurn') {
          return { ok: false, error: { code: 'STORAGE_ERROR', message: 'cleanup failed' } }
        }
        return undefined
      },
    })
    await renderPanel()
    fireEvent.click(screen.getByText('我该如何阅读这一页？'))
    await waitFor(() => expect(lastStartRequest(api)).toBeTruthy())
    const first = lastStartRequest(api)
    expect(first.sessionId).toMatch(UUID_RE)
    fireEvent.click(screen.getByRole('button', { name: '清空会话' }))
    await waitFor(() =>
      expect(api.invoke).toHaveBeenCalledWith(
        'agent.cancelTurn',
        expect.objectContaining({ sessionId: first.sessionId, clearSession: true }),
      ),
    )
    expect(
      await screen.findByText('旧会话服务端清理失败，已切换到新会话。'),
    ).toBeVisible()
    expect(document.querySelectorAll('.agent-message')).toHaveLength(0)
    fireEvent.click(screen.getByText('我该如何阅读这一页？'))
    await waitFor(() =>
      expect(
        api.invoke.mock.calls.filter(([channel]) => channel === 'agent.startTurn'),
      ).toHaveLength(2),
    )
    const second = lastStartRequest(api)
    expect(second.sessionId).toMatch(UUID_RE)
    expect(second.sessionId).not.toBe(first.sessionId)
  })

  it('shares a single stream subscription across panels and releases on final unmount', async () => {
    const api = installApi()
    useShell.setState({
      documents: [documentFixture],
      documentId: 'doc',
      spaceId: 'space',
      status: 'ready',
      tab: 'tutor',
    })
    const first = render(<AgentChatPanel />)
    const second = render(<AgentChatPanel />)
    await flushPromises()
    expect(api.on).toHaveBeenCalledTimes(1)
    expect(api.listeners).toHaveLength(1)
    fireEvent.click(screen.getAllByText('我该如何阅读这一页？')[0]!)
    await waitFor(() => expect(lastStartRequest(api)).toBeTruthy())
    const request = lastStartRequest(api)
    act(() => {
      api.emit({
        sessionId: request.sessionId,
        event: { type: 'turn.started', turnId: request.turnId, role: 'tutor', startedAt: '' },
      })
      api.emit({
        sessionId: request.sessionId,
        event: { type: 'delta.text', turnId: request.turnId, text: '单次增量' },
      })
    })
    runFrames()
    expect(useAgentStore.getState().sessions.doc?.messages.at(-1)?.text).toBe('单次增量')
    first.unmount()
    expect(api.listeners).toHaveLength(1)
    expect(api.unsubscribe).not.toHaveBeenCalled()
    second.unmount()
    expect(api.listeners).toHaveLength(0)
    expect(api.unsubscribe).toHaveBeenCalledOnce()
  })

  it('settles a running turn when cancel returns cancelled:false, including real unmount', async () => {
    const api = installApi({
      invokeImpl: (channel, request) => {
        if (channel === 'agent.cancelTurn') {
          const input = request as { turnId: string }
          return { ok: true, data: { turnId: input.turnId, cancelled: false } }
        }
        return undefined
      },
    })
    await renderPanel()
    fireEvent.click(screen.getByText('我该如何阅读这一页？'))
    await waitFor(() => expect(lastStartRequest(api)).toBeTruthy())
    expect(useAgentStore.getState().sessions.doc?.running).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: '停止生成' }))
    await waitFor(() => expect(useAgentStore.getState().sessions.doc?.running).toBe(false))
    const session = useAgentStore.getState().sessions.doc!
    expect(session.activeTurn).toBeUndefined()
    expect(session.messages.at(-1)).toMatchObject({ pending: false, cancelled: true })
    expect(screen.getByRole('button', { name: '发送' })).toBeInTheDocument()

    // Real unmount cleanup also settles even when the host answers cancelled:false.
    cleanup()
    useAgentStore.setState(useAgentStore.getInitialState(), true)
    await renderPanel()
    fireEvent.click(screen.getByText('我该如何阅读这一页？'))
    await waitFor(() =>
      expect(
        api.invoke.mock.calls.filter(([channel]) => channel === 'agent.startTurn'),
      ).toHaveLength(2),
    )
    expect(useAgentStore.getState().sessions.doc?.running).toBe(true)
    cleanup()
    await waitFor(() => expect(useAgentStore.getState().sessions.doc?.running).toBe(false), {
      timeout: 1500,
    })
    expect(useAgentStore.getState().sessions.doc?.activeTurn).toBeUndefined()
    expect(useAgentStore.getState().sessions.doc?.messages.at(-1)).toMatchObject({
      pending: false,
      cancelled: true,
    })
  })
})

describe('Display math AST normalization', () => {
  const codeScenarios = [
    {
      name: 'a 4-space indented list-like code block',
      markdown: '    - $$indented$$\n\n$$x^2$$',
      literal: '- $$indented$$',
    },
    {
      name: 'mixed space and tab indented code',
      markdown: ' \t$$mixed$$\n\n$$x^2$$',
      literal: '$$mixed$$',
    },
    {
      name: 'a tilde fence nested inside a list item',
      markdown: '- 说明\n  ~~~\n  $$inlist$$\n  ~~~\n\n$$x^2$$',
      literal: '$$inlist$$',
    },
    {
      name: 'blockquote-looking markers inside a fence',
      markdown: '~~~\n> ~~~\n$$stillcode$$\n~~~\n\n$$x^2$$',
      literal: '$$stillcode$$',
    },
    {
      name: 'a multiline inline code span containing nested backticks',
      markdown: '段落 ``反引号 ` 代码\n$$notmath$$\n结束``\n\n$$x^2$$',
      literal: '$$notmath$$',
    },
    {
      name: 'a fenced code block nested in a list item',
      markdown: '  - ```js\n    $$nested$$\n    ```\n\n$$x^2$$',
      literal: '$$nested$$',
    },
  ]

  for (const scenario of codeScenarios) {
    it(`keeps ${scenario.name} literal while rendering body math as .katex-display`, async () => {
      const { container } = render(<MarkdownContent text={scenario.markdown} />)
      await waitFor(() => expect(container.querySelector('.katex-display')).not.toBeNull())
      expect(container.querySelectorAll('.katex-display')).toHaveLength(1)
      const codeText = [...container.querySelectorAll('pre code, code')]
        .map((node) => node.textContent ?? '')
        .join('\n')
      expect(codeText).toContain(scenario.literal)
      expect(container.querySelectorAll('code .katex')).toHaveLength(0)
    })
  }

  it('promotes standalone single-line display math, including CRLF and container lines, without promoting inline math', async () => {
    const crlf = render(<MarkdownContent text={'第一行\r\n$$x+y$$\r\n第三行'} />)
    await waitFor(() => expect(crlf.container.querySelector('.katex-display')).not.toBeNull())
    expect(crlf.container.querySelectorAll('.katex-display')).toHaveLength(1)
    expect(crlf.container.textContent).toContain('第一行')
    expect(crlf.container.textContent).toContain('第三行')
    cleanup()

    const inlineSpan = render(
      <MarkdownContent text={'段落 `跨行代码\n$$notmath$$\n代码结束`\n\n$$after$$'} />,
    )
    await waitFor(() => expect(inlineSpan.container.querySelector('.katex-display')).not.toBeNull())
    const inlineCodeText = [...inlineSpan.container.querySelectorAll('pre code, code')]
      .map((node) => node.textContent ?? '')
      .join('\n')
    expect(inlineCodeText).toContain('跨行代码')
    expect(inlineCodeText).toContain('$$notmath$$')
    expect(inlineSpan.container.querySelectorAll('.katex-display')).toHaveLength(1)
    cleanup()

    const containers = render(
      <MarkdownContent text={'> $$q$$\n\n- $$m$$\n\n$$a$$ $$b$$\n\n$z$'} />,
    )
    await waitFor(() =>
      expect(containers.container.querySelectorAll('.katex-display')).toHaveLength(2),
    )
    expect(containers.container.querySelectorAll('.katex').length).toBeGreaterThan(2)
    expect(containers.container.querySelector('.katex-error')).toBeNull()
  })

  it('preserves unclosed nested fences literally when no math completes', async () => {
    const { container } = render(<MarkdownContent text={'- ```\n  $$unclosed$$'} />)
    await waitFor(() =>
      expect(container.querySelector('pre code')?.textContent).toContain('$$unclosed$$'),
    )
    expect(container.querySelector('.katex')).toBeNull()
  })

  it('renders GFM tables with the default Streamdown remark plugins', async () => {
    const { container } = render(
      <MarkdownContent text={'| 概念 | 公式 |\n| --- | --- |\n| 梯度 | y = kx |\n| 学习率 | eta |'} />,
    )
    await waitFor(() => expect(container.querySelector('table')).not.toBeNull())
    const cells = [...container.querySelectorAll('table th, table td')].map((cell) =>
      cell.textContent?.trim(),
    )
    expect(cells).toContain('概念')
    expect(cells).toContain('梯度')
    expect(cells).toContain('y = kx')
    expect(cells).toContain('学习率')
  })

  it('promotes standalone display math adjacent to hard line breaks while keeping br', async () => {
    const before = render(<MarkdownContent text={'a  \n$$x^2$$\nb'} />)
    await waitFor(() => expect(before.container.querySelector('.katex-display')).not.toBeNull())
    expect(before.container.querySelectorAll('.katex-display')).toHaveLength(1)
    expect(before.container.textContent).toContain('a')
    expect(before.container.textContent).toContain('b')
    cleanup()

    const after = render(<MarkdownContent text={'$$x^2$$  \nb'} />)
    await waitFor(() => expect(after.container.querySelector('.katex-display')).not.toBeNull())
    expect(after.container.querySelectorAll('.katex-display')).toHaveLength(1)
    expect(after.container.textContent).toContain('b')
    cleanup()

    const preserved = render(<MarkdownContent text={'第一行  \n第二行\n$$y^2$$\n第三行'} />)
    await waitFor(() => expect(preserved.container.querySelector('.katex-display')).not.toBeNull())
    expect(preserved.container.querySelectorAll('.katex-display')).toHaveLength(1)
    expect(preserved.container.querySelector('br')).not.toBeNull()
    expect(preserved.container.textContent).toContain('第三行')
  })
})

describe('CardDraftCard geometry guard', () => {
  it('drops stale source geometry when the quote was redacted or inconsistent', () => {
    useShell.setState({
      documents: [documentFixture],
      documentId: 'doc',
      spaceId: 'space',
      status: 'ready',
    })
    const rects = [{ x: 0.1, y: 0.2, width: 0.3, height: 0.4 }]
    const { rerender } = render(
      <CardDraftCard
        status="idle"
        onSave={() => {}}
        draft={{
          title: '卡片',
          body: '正文',
          tags: [],
          source: {
            documentId: 'doc',
            documentTitle: '代数讲义',
            page: 3,
            exactQuote: '原句 [redacted]',
            quote: '原句 [redacted]',
            prefix: '前',
            startOffset: 1,
            rects,
          },
        }}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: '查看来源 代数讲义 第 3 页' }))
    expect(useShell.getState().pendingJump?.target.anchor.rects).toBeUndefined()
    expect(useShell.getState().pendingJump?.target.anchor.prefix).toBeUndefined()
    expect(useShell.getState().pendingJump?.target.anchor.startOffset).toBeUndefined()
    expect(useShell.getState().pendingJump?.rects).toBeUndefined()
    const firstId = useShell.getState().pendingJump?.id
    act(() => {
      if (firstId) useShell.getState().clearPendingJump(firstId)
    })

    rerender(
      <CardDraftCard
        status="idle"
        onSave={() => {}}
        draft={{
          title: '卡片',
          body: '正文',
          tags: [],
          source: {
            documentId: 'doc',
            documentTitle: '代数讲义',
            page: 3,
            exactQuote: '原句',
            quote: '原句',
            prefix: '前',
            startOffset: 1,
            rects,
          },
        }}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: '查看来源 代数讲义 第 3 页' }))
    expect(useShell.getState().pendingJump?.target.anchor.rects).toEqual(rects)
    expect(useShell.getState().pendingJump?.target.anchor.prefix).toBe('前')
    expect(useShell.getState().pendingJump?.rects).toEqual(rects)
  })
})
