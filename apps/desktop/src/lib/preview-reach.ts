import { sessionOwnerRoute } from '@/api/client'
import { isRemoteGateway } from '@/lib/media'
import type { PreviewTarget } from '@/store/preview'
import { $activeSessionId } from '@/store/session'
import { $focusedStoredSessionId } from '@/store/session-focus'

/** Where an address was written: a chat (stored or runtime id), a gateway (a terminal tab's), or
 *  null for the window's own. */
export type AddressSource = null | string | { connectionId: string; profile?: string }

/** The machine an address from `from` means: undefined for this computer, null for the window's own
 *  remote gateway (main knows its route), else the gateway it was written on. */
function remoteMachine(from: AddressSource): null | undefined | { connectionId: string; profile?: string } {
  const owner = typeof from === 'string' ? sessionOwnerRoute(from) : from

  if (owner) {
    return owner.connectionId === 'local' ? undefined : owner
  }

  return isRemoteGateway() ? null : undefined
}

/** The addresses electron/preview-reach.ts forwards; URL has already normalized the host. */
export function isLoopbackUrl(url: string): boolean {
  try {
    const { hostname, protocol } = new URL(url)

    return /^https?:$/.test(protocol) && ['0.0.0.0', '127.0.0.1', '[::1]', 'localhost'].includes(hostname)
  } catch {
    return false
  }
}

/**
 * Make a URL loadable from THIS machine before the pane tries it.
 *
 * Against a remote gateway the agent's `localhost:5173` names the gateway's
 * loopback, not ours. Main owns the answer — it knows whether an SSH transport
 * is behind this connection and can open a forward through it — so the
 * renderer asks rather than guessing.
 *
 * Always resolves to a usable URL. A local gateway, a non-loopback host, a
 * remote with no tunnel to borrow, or a failed forward all return the original,
 * and the pane's own load error explains an address it still can't reach.
 */
export async function reachablePreviewUrl(url: string, from: AddressSource = null): Promise<string> {
  const machine = remoteMachine(from)

  if (!url || machine === undefined) {
    return url
  }

  try {
    return (await window.hermesDesktop?.reachPreviewUrl?.(url, ...(machine ? [machine] : []))) || url
  } catch {
    // An older Electron main has no such handler; the URL is no worse for it.
    return url
  }
}

let latestOpen = 0

/**
 * `open` a target the user picked, its localhost address reached on the machine it was written on
 * (`from`; the chat in front unless given). `source` and the label keep the address the link said.
 * A target that needs no forward opens at once. A late answer is dropped when another chat came to
 * the front, or when a newer open would lose its page to it (`newTab` replaces none).
 */
export async function openReachable(
  target: PreviewTarget,
  open: (target: PreviewTarget) => void,
  { from, newTab = false }: { from?: AddressSource; newTab?: boolean } = {}
): Promise<void> {
  const chat = $focusedStoredSessionId.get()
  const runtime = $activeSessionId.get()
  const machineOf = from === undefined ? chat : from
  const turn = newTab ? latestOpen : ++latestOpen

  if (target.kind !== 'url' || !isLoopbackUrl(target.url) || remoteMachine(machineOf) === undefined) {
    open(target)

    return
  }

  const url = await reachablePreviewUrl(target.url, machineOf)
  const front = $focusedStoredSessionId.get()
  // A new chat gets its stored id with its first message: still the same chat.
  const sameChat = front === chat || (!chat && Boolean(runtime) && $activeSessionId.get() === runtime)

  if (sameChat && (newTab || turn === latestOpen)) {
    open({ ...target, label: target.label || target.source, url })
  }
}
