// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { LiveTranscriptFragment, VoiceLiveHandlers } from '@/lib/voice-live'
import { $notifications, clearNotifications } from '@/store/notifications'
import type { VoicePrompt } from '@/store/voice-prompts'

import { useVoiceLiveConversation } from './use-voice-live-conversation'

const transport = vi.hoisted(() => ({
  context: [] as LiveTranscriptFragment[],
  handlers: [] as VoiceLiveHandlers[],
  spoken: [] as string[]
}))

vi.mock('@/lib/realtime-socket-live', () => ({
  RealtimeSocketLiveSession: class {
    activeDelegationId: null | string = null
    close = vi.fn()
    connected = true
    dropQueuedSpeech = vi.fn()
    instruct = vi.fn()
    progress = vi.fn()
    sessionId: null | string = null
    setMuted = vi.fn()
    speak = vi.fn((_delegationId: null | string, text: string) => {
      transport.spoken.push(text)
    })
    think = vi.fn()
    wrapUp = vi.fn()

    contextWindow = () => [...transport.context]
    userWordsSettled = () => true

    constructor(_engine: string, handlers: VoiceLiveHandlers) {
      transport.handlers.push(handlers)
    }

    async start(): Promise<void> {}
  }
}))

const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))

let at = 0

/** The user says `text`: it is in the call's transcript and the app hears it. */
const say = (text: string) => {
  at += 1_000
  const fragment: LiveTranscriptFragment = { endMs: at, speaker: 'user', startMs: at - 500, text: `${text} ` }
  transport.context.push(fragment)
  act(() => transport.handlers.at(-1)?.onTranscript?.(fragment))
}

const unanswered = (promised: boolean) => act(async () => transport.handlers.at(-1)?.onUnanswered?.(promised))

async function mountCall(extra: Partial<Parameters<typeof useVoiceLiveConversation>[0]> = {}) {
  const onSubmit = vi.fn()

  const hook = renderHook(({ busy }) =>
    useVoiceLiveConversation({
      busy,
      consumePendingResponse: vi.fn(),
      enabled: true,
      mode: 'grok-live',
      onSubmit,
      pendingResponse: () => null,
      seedHistory: () => [],
      ...extra
    }), { initialProps: { busy: false } }
  )

  await act(async () => {
    await hook.result.current.start()
  })

  return { hook, onSubmit }
}

const notice = () => $notifications.get().find(item => item.title === 'Your request was not passed on')

beforeEach(() => {
  vi.useFakeTimers()
  clearNotifications()
  transport.context.length = 0
  transport.handlers.length = 0
  transport.spoken.length = 0
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('Words the voice left without an answer or a hand-off (#171789)', () => {
  it('are said and shown, and Send hands over exactly them', async () => {
    const { onSubmit } = await mountCall()
    say('What is on my calendar today?')
    await unanswered(false)

    expect(onSubmit).not.toHaveBeenCalled()
    expect(transport.spoken).toEqual(['I heard you, but I could not pass that on. Please say it again.'])
    expect(notice()?.message).toBe('Heard: “What is on my calendar today?”. Send it now, or say it again.')

    await act(async () => notice()?.action?.onClick())
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith('What is on my calendar today?', expect.any(String))
    expect(notice()).toBeUndefined()
  })

  it('said again, they reach Hermes once and the notice goes', async () => {
    const { onSubmit } = await mountCall()
    say('What is on my calendar today?')
    await unanswered(false)
    say('What is on my calendar?')
    await act(async () => transport.handlers.at(-1)?.onDelegation('call_1', transport.context, { action: 'ask', request: 'calendar' }))

    expect(onSubmit.mock.calls.map(([prompt]) => prompt)).toEqual(['What is on my calendar?'])
    expect(notice()).toBeUndefined()
  })

  it('go to Hermes at once when the voice promised the work', async () => {
    const { onSubmit } = await mountCall()
    say('What is on my calendar today?')
    await unanswered(true)

    expect(onSubmit).toHaveBeenCalledExactlyOnceWith('What is on my calendar today?', expect.any(String))
    expect(notice()).toBeUndefined()
  })

  it.each(['Okay, thanks.', 'Stop.'])('%j asks for nothing: no notice', async words => {
    const { onSubmit } = await mountCall()
    say(words)
    await unanswered(false)

    expect(onSubmit).not.toHaveBeenCalled()
    expect(transport.spoken).toEqual([])
    expect(notice()).toBeUndefined()
  })

  it('the notice ends with the call', async () => {
    const { hook } = await mountCall()
    say('What is on my calendar today?')
    await unanswered(false)
    await act(async () => hook.result.current.end())

    expect(notice()).toBeUndefined()
  })
})

it('an unclear answer to a card is no new task: the card is read again and takes the next one (#176125)', async () => {
  const prompt: VoicePrompt = {
    choices: ['Cancel', 'Send'],
    key: 'clarify:r1:q0',
    kind: 'clarify',
    question: 'Send the invoice to Dana?',
    sessionId: 's1'
  }

  let pending: null | VoicePrompt = null
  const answer = vi.fn(async (_prompt: VoicePrompt, words: string) => {
    if (words.trim() !== 'Cancel.') {
      return 'again' as const
    }

    pending = null

    return true
  })

  const onInterrupt = vi.fn()
  const { hook, onSubmit } = await mountCall({
    onInterrupt,
    voicePrompts: { answer, pending: () => pending, speech: (p, again) => (again ? `Again: ${p.question}` : p.question) }
  })

  say('Invoice Dana for the March work.')
  await act(async () => transport.handlers.at(-1)?.onDelegation('call_1', transport.context, { action: 'ask' }))
  hook.rerender({ busy: true })
  await wait(3_000)
  pending = prompt
  await wait(3_000)
  expect(transport.spoken).toEqual(['Send the invoice to Dana?'])

  // The voice kept this one to itself; the next one it hands off as if it were a task.
  say("Don't send it.")
  await wait(6_000)
  expect(transport.spoken).toEqual(['Send the invoice to Dana?', 'Again: Send the invoice to Dana?'])

  say('Cancel.')
  await act(async () => transport.handlers.at(-1)?.onDelegation('call_2', transport.context, { action: 'ask' }))
  await wait(1_000)

  expect(answer.mock.calls.map(([, words]) => words.trim())).toEqual(["Don't send it.", 'Cancel.'])
  expect(onSubmit).toHaveBeenCalledOnce()
  expect(onInterrupt).not.toHaveBeenCalled()

  // "Cancel" was the card's option, not the phrase that ends the chat; said again, it is.
  await wait(6_000)
  expect(hook.result.current.status).not.toBe('idle')
  say('Cancel.')
  await wait(6_000)
  expect(hook.result.current.status).toBe('idle')
})
