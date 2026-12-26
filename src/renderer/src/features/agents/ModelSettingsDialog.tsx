import { Dialog } from '@base-ui/react/dialog'
import { KeyRound, RefreshCw, X } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  AppSettings,
  ModelProviderConfigPatch,
  ModelProviderPresetId,
} from '../../../../shared/index.ts'
import { validateProviderBaseUrl } from '../../../../shared/provider.ts'
import { Button } from '../../components/ui/Button.tsx'
import { useShell } from '../shell/store.ts'
import { PROVIDER_FALLBACKS, useAgentStore } from './store.ts'

interface PresetMeta {
  id: ModelProviderPresetId
  name: string
  hint: string
}

const PRESETS: PresetMeta[] = [
  {
    id: 'fake-agent',
    name: '本地演示 (fake-agent)',
    hint: '零 Token 脚本化演示，无需网络与 API Key。',
  },
  {
    id: 'deepseek',
    name: 'DeepSeek (deepseek)',
    hint: '默认 Base URL：https://api.deepseek.com，默认模型：deepseek-chat。',
  },
  {
    id: 'openai-compatible',
    name: 'OpenAI 兼容 (openai-compatible)',
    hint: '默认 Base URL：https://api.openai.com/v1，默认模型：gpt-4o-mini。',
  },
]

const PLACEHOLDERS: Record<ModelProviderPresetId, { baseUrl: string; model: string }> = {
  'fake-agent': { baseUrl: '', model: '' },
  deepseek: { baseUrl: 'https://api.deepseek.com', model: 'deepseek-chat' },
  'openai-compatible': { baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
}

interface ProviderDraft {
  label: string
  baseUrl: string
  model: string
  hasApiKey: boolean
}

type ProviderDrafts = Record<ModelProviderPresetId, ProviderDraft>
type ApiKeyInputs = Record<ModelProviderPresetId, string>

function emptyApiKeys(): ApiKeyInputs {
  return { 'fake-agent': '', deepseek: '', 'openai-compatible': '' }
}

function draftsFromSettings(settings: AppSettings): ProviderDrafts {
  const build = (id: ModelProviderPresetId): ProviderDraft => {
    const fallback = PROVIDER_FALLBACKS[id]
    const config = settings.providers?.[id]
    return {
      label: config?.label?.trim() || fallback.label,
      baseUrl: config?.baseUrl ?? '',
      model: config?.model ?? '',
      hasApiKey: config?.hasApiKey === true,
    }
  }
  return {
    'fake-agent': build('fake-agent'),
    deepseek: build('deepseek'),
    'openai-compatible': build('openai-compatible'),
  }
}

export function ModelSettingsDialog() {
  const open = useShell((state) => state.settingsOpen)
  const setSettingsOpen = useShell((state) => state.setSettingsOpen)
  const [drafts, setDrafts] = useState<ProviderDrafts | undefined>()
  const [savedDrafts, setSavedDrafts] = useState<ProviderDrafts | undefined>()
  const [selected, setSelected] = useState<ModelProviderPresetId>('fake-agent')
  const [apiKeys, setApiKeys] = useState<ApiKeyInputs>(emptyApiKeys)
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState(false)
  const [saving, setSaving] = useState(false)
  const [clearing, setClearing] = useState(false)
  const [error, setError] = useState<string>()
  const [notice, setNotice] = useState<string>()
  const requestIdRef = useRef(0)

  const resetDialogState = useCallback(() => {
    setDrafts(undefined)
    setSavedDrafts(undefined)
    setSelected('fake-agent')
    setApiKeys(emptyApiKeys())
    setLoading(false)
    setLoadError(false)
    setSaving(false)
    setClearing(false)
    setError(undefined)
    setNotice(undefined)
  }, [])

  const loadSettings = useCallback(async () => {
    const requestId = ++requestIdRef.current
    setLoading(true)
    setLoadError(false)
    setError(undefined)
    setNotice(undefined)
    try {
      const response = await window.sova.invoke('settings.get')
      if (requestIdRef.current !== requestId) return
      if (!response.ok || !response.data?.providers || !response.data.activeProvider) {
        throw new Error()
      }
      const loaded = draftsFromSettings(response.data)
      setDrafts(loaded)
      setSavedDrafts(loaded)
      setSelected(response.data.activeProvider)
    } catch {
      if (requestIdRef.current === requestId) setLoadError(true)
    } finally {
      if (requestIdRef.current === requestId) setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!open) {
      requestIdRef.current++
      resetDialogState()
      return
    }
    requestIdRef.current++
    resetDialogState()
    void loadSettings()
  }, [open, loadSettings, resetDialogState])

  const busy = loading || saving || clearing || !drafts

  function chooseProvider(id: ModelProviderPresetId) {
    if (busy) return
    setSelected(id)
    setError(undefined)
    setNotice(undefined)
  }

  function updateDraft(field: 'baseUrl' | 'model', value: string) {
    if (busy) return
    setDrafts((current) =>
      current ? { ...current, [selected]: { ...current[selected], [field]: value } } : current,
    )
  }

  function updateApiKey(value: string) {
    if (busy) return
    setApiKeys((current) => ({ ...current, [selected]: value }))
  }

  function hasOtherUnsavedDrafts(providerId: ModelProviderPresetId) {
    if (!drafts) return false
    const baseline = savedDrafts ?? drafts
    return (Object.keys(drafts) as ModelProviderPresetId[]).some((id) => {
      if (id === providerId) return false
      const draft = drafts[id]
      const saved = baseline[id]
      return (
        draft.baseUrl.trim() !== saved.baseUrl.trim() ||
        draft.model.trim() !== saved.model.trim() ||
        (apiKeys[id] ?? '').trim().length > 0
      )
    })
  }

  async function save() {
    if (busy || !drafts || saving) return
    const providerId = selected
    const draft = drafts[providerId]
    let baseUrl = draft.baseUrl.trim()
    const model = draft.model.trim()
    if (providerId !== 'fake-agent' && baseUrl) {
      const validation = validateProviderBaseUrl(baseUrl)
      if (!validation.ok) {
        setError(validation.message)
        return
      }
      baseUrl = validation.value
    }
    const key = providerId === 'fake-agent' ? '' : (apiKeys[providerId] ?? '').trim()
    const patch: ModelProviderConfigPatch = {
      ...(providerId === 'fake-agent' ? {} : { baseUrl, model }),
      ...(key ? { apiKey: key } : {}),
    }
    const requestId = requestIdRef.current
    const otherDirty = hasOtherUnsavedDrafts(providerId)
    setSaving(true)
    setError(undefined)
    setNotice(undefined)
    try {
      const response = await window.sova.invoke('settings.update', {
        activeProvider: providerId,
        providers: { [providerId]: patch },
      })
      if (requestIdRef.current !== requestId) return
      if (!response.ok) throw new Error(response.error?.message || '保存设置失败')
      const savedProvider = response.data?.providers?.[providerId]
      const savedDraft: ProviderDraft = savedProvider
        ? {
            label: savedProvider.label?.trim() || draft.label,
            baseUrl: savedProvider.baseUrl ?? baseUrl,
            model: savedProvider.model ?? model,
            hasApiKey: savedProvider.hasApiKey === true,
          }
        : {
            ...draft,
            baseUrl,
            model,
            hasApiKey: draft.hasApiKey || Boolean(key),
          }
      setDrafts((current) =>
        current ? { ...current, [providerId]: { ...savedDraft } } : current,
      )
      setSavedDrafts((current) => ({
        ...(current ?? drafts),
        [providerId]: { ...savedDraft },
      }))
      setApiKeys((current) => ({ ...current, [providerId]: '' }))
      if (response.data?.activeProvider) setSelected(response.data.activeProvider)
      await useAgentStore.getState().loadProvider()
      if (requestIdRef.current !== requestId) return
      if (otherDirty) {
        setNotice('已保存当前服务商配置；其他服务商仍有未保存草稿')
      } else {
        setSettingsOpen(false)
      }
    } catch (caught) {
      if (requestIdRef.current === requestId) {
        setError(caught instanceof Error && caught.message ? caught.message : '保存设置失败')
      }
    } finally {
      if (requestIdRef.current === requestId) setSaving(false)
    }
  }

  async function clearKey() {
    if (busy || !drafts || clearing || selected === 'fake-agent') return
    const providerId = selected
    const requestId = requestIdRef.current
    setClearing(true)
    setError(undefined)
    try {
      const response = await window.sova.invoke('settings.update', {
        providers: { [providerId]: { apiKey: null } },
      })
      if (requestIdRef.current !== requestId) return
      if (!response.ok) throw new Error(response.error?.message || '清除密钥失败')
      // Only update the cleared provider's key status; never overwrite unsaved
      // drafts or key inputs belonging to other providers.
      const clearedProvider = response.data?.providers?.[providerId]
      setDrafts((current) => {
        if (!current) return current
        return {
          ...current,
          [providerId]: {
            ...current[providerId],
            hasApiKey: clearedProvider ? clearedProvider.hasApiKey === true : false,
          },
        }
      })
      setSavedDrafts((current) =>
        current
          ? {
              ...current,
              [providerId]: {
                ...current[providerId],
                hasApiKey: clearedProvider ? clearedProvider.hasApiKey === true : false,
              },
            }
          : current,
      )
      setApiKeys((current) => ({ ...current, [providerId]: '' }))
      await useAgentStore.getState().loadProvider()
    } catch (caught) {
      if (requestIdRef.current === requestId) {
        setError(caught instanceof Error && caught.message ? caught.message : '清除密钥失败')
      }
    } finally {
      if (requestIdRef.current === requestId) setClearing(false)
    }
  }

  const draft = drafts?.[selected]
  const placeholders = PLACEHOLDERS[selected]
  const selectedMeta = PRESETS.find((preset) => preset.id === selected) ?? PRESETS[0]
  const formDisabled = busy

  function handleOpenChange(next: boolean) {
    if (!next) {
      requestIdRef.current++
      resetDialogState()
    }
    setSettingsOpen(next)
  }

  return (
    <Dialog.Root open={open} onOpenChange={handleOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop className="agent-dialog-backdrop" />
        <Dialog.Popup className="agent-dialog">
          <header className="agent-dialog-header">
            <div>
              <Dialog.Title className="agent-dialog-title">模型设置</Dialog.Title>
              <Dialog.Description className="agent-dialog-description text-caption text-muted">
                选择智能体使用的模型服务商。API Key 仅保存到本地安全存储，绝不回显明文。
              </Dialog.Description>
            </div>
            <Dialog.Close className="control icon-button" aria-label="关闭模型设置">
              <X />
            </Dialog.Close>
          </header>

          {loading && !drafts ? (
            <div className="skeleton" aria-label="正在读取模型设置" />
          ) : loadError && !drafts ? (
            <div className="agent-dialog-error">
              <p role="alert">读取模型设置失败，请重试。</p>
              <Button type="button" onClick={() => void loadSettings()}>
                <RefreshCw />
                <span>重试</span>
              </Button>
            </div>
          ) : (
            <>
              <div className="agent-preset-list" role="radiogroup" aria-label="模型服务商">
                {PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    role="radio"
                    aria-checked={selected === preset.id}
                    className="agent-preset"
                    disabled={formDisabled}
                    onClick={() => chooseProvider(preset.id)}
                  >
                    <strong>{preset.name}</strong>
                    <span className="text-caption text-muted">{preset.hint}</span>
                  </button>
                ))}
              </div>

              {selected === 'fake-agent' ? (
                <p className="agent-dialog-note text-secondary">
                  已选择本地演示 (fake-agent)：无需 Base URL、模型或 API Key，零 Token 输出 Markdown 与
                  LaTeX 示例。
                </p>
              ) : (
                <div className="agent-dialog-fields">
                  <p className="text-caption text-secondary">{selectedMeta.hint}</p>
                  <label className="agent-field">
                    <span>Base URL</span>
                    <input
                      className="field"
                      type="url"
                      aria-label="Base URL"
                      inputMode="url"
                      spellCheck={false}
                      autoComplete="off"
                      placeholder={placeholders.baseUrl}
                      value={draft?.baseUrl ?? ''}
                      disabled={formDisabled}
                      onChange={(event) => updateDraft('baseUrl', event.target.value)}
                    />
                  </label>
                  <label className="agent-field">
                    <span>Model</span>
                    <input
                      className="field"
                      type="text"
                      aria-label="Model"
                      spellCheck={false}
                      autoComplete="off"
                      placeholder={placeholders.model}
                      value={draft?.model ?? ''}
                      disabled={formDisabled}
                      onChange={(event) => updateDraft('model', event.target.value)}
                    />
                  </label>
                  <div className="agent-field">
                    <span className="flex items-center justify-between gap-2">
                      <span>API Key</span>
                      <span className="text-caption text-muted" data-testid="api-key-status">
                        <KeyRound className="inline" />
                        {draft?.hasApiKey ? '已配置' : '未配置'}
                      </span>
                    </span>
                    <div className="agent-key-row">
                      <input
                        className="field"
                        type="password"
                        aria-label="API Key"
                        autoComplete="new-password"
                        spellCheck={false}
                        placeholder={
                          draft?.hasApiKey
                            ? '已配置（留空则保留现有密钥）'
                            : '输入新的 API Key'
                        }
                        value={apiKeys[selected] ?? ''}
                        disabled={formDisabled}
                        onChange={(event) => updateApiKey(event.target.value)}
                      />
                      <Button
                        type="button"
                        className="danger"
                        aria-label="清除密钥 (null)"
                        title="清除密钥 (null)"
                        disabled={formDisabled || !draft?.hasApiKey}
                        onClick={() => void clearKey()}
                      >
                        {clearing ? '清除中…' : '清除密钥'}
                      </Button>
                    </div>
                  </div>
                </div>
              )}

              {error && <p role="alert">{error}</p>}
              {notice && (
                <p role="status" className="text-caption text-secondary">
                  {notice}
                </p>
              )}

              <footer className="agent-dialog-actions">
                <Dialog.Close className="control px-2" disabled={saving}>
                  取消
                </Dialog.Close>
                <Button
                  type="button"
                  className="primary"
                  disabled={formDisabled}
                  onClick={() => void save()}
                >
                  {saving ? '保存中…' : '保存设置'}
                </Button>
              </footer>
            </>
          )}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
