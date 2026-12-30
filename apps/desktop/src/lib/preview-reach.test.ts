// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { setApiRequestConnection, setSessionOwnerResolver } from '@/api/client'
import type { PreviewTarget } from '@/store/preview'
import { $connection, $selectedStoredSessionId } from '@/store/session'

import { openReachable, reachablePreviewUrl } from './preview-reach'

const desktopWindow = window as unknown as { hermesDesktop?: Window['hermesDesktop'] }

function installBridge(reachPreviewUrl?: unknown) {
  desktopWindow.hermesDesktop = { reachPreviewUrl } as unknown as Window['hermesDesktop']
}

afterEach(() => {
  $connection.set(null)
  $selectedStoredSessionId.set(null)
  setApiRequestConnection(null)
  setSessionOwnerResolver(null)
  delete desktopWindow.hermesDesktop
})

describe('reachablePreviewUrl', () => {
  // On a local backend the agent's localhost IS this machine's localhost —
  // rewriting would break a URL that already works.
  it('leaves a local gateway alone without touching the bridge', async () => {
    const bridge = vi.fn()

    $connection.set({ mode: 'local' } as never)
    installBridge(bridge)

    expect(await reachablePreviewUrl('http://localhost:5173/')).toBe('http://localhost:5173/')
    expect(bridge).not.toHaveBeenCalled()
  })

  it('asks main to resolve the URL on a remote gateway', async () => {
    const bridge = vi.fn(async () => 'http://127.0.0.1:45173/')

    $connection.set({ mode: 'remote' } as never)
    installBridge(bridge)

    expect(await reachablePreviewUrl('http://localhost:5173/')).toBe('http://127.0.0.1:45173/')
    expect(bridge).toHaveBeenCalledWith('http://localhost:5173/')
  })

  it('falls back to the original when the bridge throws', async () => {
    $connection.set({ mode: 'remote' } as never)
    installBridge(
      vi.fn(async () => {
        throw new Error('no handler')
      })
    )

    expect(await reachablePreviewUrl('http://localhost:5173/')).toBe('http://localhost:5173/')
  })

  // An older Electron main predates the handler entirely.
  it('survives a bridge with no reach method', async () => {
    $connection.set({ mode: 'remote' } as never)
    installBridge(undefined)

    expect(await reachablePreviewUrl('http://localhost:5173/')).toBe('http://localhost:5173/')
  })

  it('ignores an empty url', async () => {
    $connection.set({ mode: 'remote' } as never)
    const bridge = vi.fn()

    installBridge(bridge)

    expect(await reachablePreviewUrl('')).toBe('')
    expect(bridge).not.toHaveBeenCalled()
  })
})

describe('openReachable', () => {
  const link = (url: string): PreviewTarget => ({ kind: 'url', label: 'dev', source: url, url })
  const localhost = link('http://localhost:5173/')
  const reached = { ...localhost, url: 'http://127.0.0.1:45173/' }

  beforeEach(() => {
    setSessionOwnerResolver(id =>
      id === 'chat-on-box-b' ? { connectionId: 'box-b', profile: 'default' } : { connectionId: 'local', profile: 'default' }
    )
  })

  it("reaches a localhost link on the machine it was written on, not the window's or the focused chat's", async () => {
    const bridge = vi.fn(async () => reached.url)
    const open = vi.fn()

    installBridge(bridge)
    // The window is on this computer; the chat in front, and with it every ambient request, is on box-b.
    $connection.set({ mode: 'local' } as never)
    $selectedStoredSessionId.set('chat-on-box-b')
    setApiRequestConnection('box-b')
    await openReachable(localhost, open)
    expect(bridge).toHaveBeenCalledExactlyOnceWith(localhost.url, { connectionId: 'box-b', profile: 'default' })
    expect(open).toHaveBeenLastCalledWith(reached)

    // A pinned note of a chat on this computer, and a terminal tab of this computer.
    await openReachable(localhost, open, { from: 'chat-here' })
    await openReachable(localhost, open, { from: { connectionId: 'local' } })
    expect(bridge).toHaveBeenCalledOnce()
    expect(open.mock.calls.slice(1)).toEqual([[localhost], [localhost]])
  })

  it('opens an ordinary link at once and drops a late answer that would replace something newer', async () => {
    const answers: ((url: string) => void)[] = []
    const open = vi.fn()

    installBridge(vi.fn(() => new Promise<string>(resolve => answers.push(resolve))))
    $connection.set({ mode: 'remote' } as never)
    $selectedStoredSessionId.set('chat-on-box-b')

    const slow = openReachable(localhost, open)

    await openReachable(link('https://example.com/'), open)
    answers[0](reached.url)
    await slow
    expect(open.mock.calls).toEqual([[link('https://example.com/')]])

    const switched = openReachable(localhost, open)

    $selectedStoredSessionId.set('another-chat')
    answers[1](reached.url)
    await switched
    expect(open).toHaveBeenCalledOnce()
  })
})
