// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { clearLiveGrants } from '@/lib/voice-live-grant'
import { $notifications, clearNotifications } from '@/store/notifications'

import { useVoiceLiveConversation } from './use-voice-live-conversation'

// The real hook over the real Grok Voice transport: only the socket is a stand-in. Its events are
// xAI's documented ones, never a recording. The model hands a request over late and in its own words.

class FakeSocket {
  static instances: FakeSocket[] = []
  onclose: ((event: { code: number }) => void) | null = null
  onmessage: ((event: { data: string }) => void) | null = null
  onopen: (() => void) | null = null
  readyState = 0

  constructor() {
    FakeSocket.instances.push(this)
  }

  close() {}
  send() {}
}

const ASK = 'Send the invoice to Dana.'
const REWORDED = 'Email the invoice to Dana'

const started = { type: 'input_audio_buffer.speech_started' }
const stopped = { type: 'input_audio_buffer.speech_stopped' }

const transcript = (text: string) => ({
  item_id: `msg_${text.length}`,
  transcript: text,
  type: 'conversation.item.input_audio_transcription.completed'
})

const said = (text: string) => [started, stopped, transcript(text)]
const created = (id: string) => ({ response: { id, status: 'in_progress' }, type: 'response.created' })
const done = (id: string) => ({ response: { id, status: 'completed' }, type: 'response.done' })

const spoke = (id: string, delta: string) => ({
  delta,
  item_id: `item_${id}`,
  response_id: id,
  type: 'response.output_audio_transcript.delta'
})

const call = (id: string, request = REWORDED, name = 'ask_hermes') => ({
  arguments: JSON.stringify(name === 'steer_hermes' ? { message: request } : { request }),
  call_id: `call_${id}_${request.length}`,
  name,
  response_id: id,
  type: 'response.function_call_arguments.done'
})

const tick = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))

async function inCall() {
  const onSubmit = vi.fn()

  const hook = renderHook(
    ({ busy }) =>
      useVoiceLiveConversation({
        busy,
        consumePendingResponse: vi.fn(),
        enabled: true,
        mode: 'grok-live',
        onSubmit,
        pendingResponse: () => null,
        seedHistory: () => []
      }),
    { initialProps: { busy: false } }
  )

  await act(async () => {
    const starting = hook.result.current.start()
    await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(1))
    FakeSocket.instances[0].readyState = 1
    FakeSocket.instances[0].onopen?.()
    await starting
  })
  vi.useFakeTimers()

  const receive = async (...events: Array<Record<string, unknown>>) => {
    act(() => events.forEach(event => FakeSocket.instances[0].onmessage?.({ data: JSON.stringify(event) })))
    await tick(100)
  }

  await receive({ type: 'session.updated' })

  return { hook, receive, submitted: () => onSubmit.mock.calls.map(([prompt]) => prompt as string) }
}

const notice = () => $notifications.get().find(item => item.id === 'voice-unanswered')
const pressSend = () => act(async () => notice()?.action?.onClick())

beforeEach(() => {
  clearLiveGrants()
  clearNotifications()
  FakeSocket.instances = []
  vi.stubGlobal('WebSocket', FakeSocket)
  Object.defineProperty(window, 'hermesDesktop', {
    configurable: true,
    value: {
      api: vi.fn(async () => ({
        ok: true,
        session_update: { session: {}, type: 'session.update' },
        token: 'ephemeral-xai',
        url: 'wss://api.x.ai/v1/realtime?model=grok-voice-latest'
      }))
    }
  })
  Object.defineProperty(window.navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia: async () => ({ getAudioTracks: () => [], getTracks: () => [] }) }
  })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  Reflect.deleteProperty(window, 'hermesDesktop')
  Reflect.deleteProperty(window.navigator, 'mediaDevices')
})

describe('One spoken request reaches Hermes at most once', () => {
  it('Send, then the hand-off in a follow-up response', async () => {
    const { receive, submitted } = await inCall()
    await receive(...said(ASK), created('r1'), done('r1'))
    await tick(5_000)
    await pressSend()
    await receive(created('r2'), call('r2'), done('r2'))
    await tick(10_000)

    expect(submitted()).toEqual([ASK])
  })

  it('Send, then the hand-off of the one response that was still running', async () => {
    const { receive, submitted } = await inCall()
    await receive(...said(ASK), created('r1'))
    await tick(31_000)
    await pressSend()
    await receive(call('r1'), done('r1'))
    await tick(10_000)

    expect(submitted()).toEqual([ASK])
  })

  it('the automatic hand-over of promised work, then the late one', async () => {
    const { receive, submitted } = await inCall()
    await receive(...said(ASK), created('r1'), spoke('r1', "I'll send it."), done('r1'))
    await tick(5_000)
    expect(submitted()).toEqual([ASK])

    await receive(created('r2'), call('r2'), done('r2'))
    await tick(10_000)
    expect(submitted()).toEqual([ASK])
  })

  it('the late hand-off first: it takes the shown words, and Send does nothing more', async () => {
    const { receive, submitted } = await inCall()
    await receive(...said(ASK), created('r1'), done('r1'))
    await tick(5_000)
    const send = notice()?.action?.onClick
    await receive(created('r2'), call('r2'), done('r2'))
    await act(async () => send?.())

    expect(submitted()).toEqual([ASK])
    expect(notice()).toBeUndefined()
  })

  it('pressing Send twice', async () => {
    const { receive, submitted } = await inCall()
    await receive(...said(ASK), created('r1'), done('r1'))
    await tick(5_000)
    const send = notice()?.action?.onClick
    await act(async () => {
      send?.()
      send?.()
    })

    expect(submitted()).toEqual([ASK])
  })

  it('a second hand-off of the same words, and a late one as a change to the task', async () => {
    const { hook, receive, submitted } = await inCall()
    await receive(...said(ASK), created('r1'), call('r1', 'Send the invoice'), done('r1'))
    hook.rerender({ busy: true })
    await receive(created('r2'), call('r2'), call('r2', 'Use email', 'steer_hermes'), done('r2'))
    await tick(10_000)

    expect(submitted()).toEqual([ASK])
  })

  it.each([
    ['whose words are blank', [transcript(' ')]],
    ['that is never transcribed', []]
  ])('noise %s does not make the late hand-off a new request', async (_name, end) => {
    const { receive, submitted } = await inCall()
    await receive(...said(ASK), created('r1'), done('r1'))
    await tick(5_000)
    await pressSend()
    await receive(started, stopped, created('r2'), call('r2'), done('r2'), ...end)
    await tick(10_000)

    expect(submitted()).toEqual([ASK])
  })

  it('the late hand-off comes while the user already says something else', async () => {
    const { receive, submitted } = await inCall()
    await receive(...said(ASK), created('r1'))
    await tick(31_000)
    await pressSend()
    await receive(...said('Check my calendar for tomorrow.'), call('r1'), done('r1'))
    expect(submitted()).toEqual([ASK])

    await receive(created('r2'), call('r2', "Check tomorrow's calendar"), done('r2'))
    await tick(10_000)
    expect(submitted()).toEqual([ASK, 'Check my calendar for tomorrow.'])
  })
})

describe('A new request still goes through', () => {
  it('the same words said again later', async () => {
    const { receive, submitted } = await inCall()
    await receive(...said(ASK), created('r1'), done('r1'))
    await tick(5_000)
    await pressSend()
    await tick(60_000)
    await receive(...said(ASK), created('r2'), call('r2'), done('r2'))
    await tick(10_000)

    expect(submitted()).toEqual([ASK, ASK])
  })

  it('the first one of a call, handed over before its words are written, does not wait for them', async () => {
    const { receive, submitted } = await inCall()
    await receive(started, stopped, created('r1'), call('r1'), done('r1'))

    expect(submitted()).toEqual([REWORDED])
  })

  it('one whose hand-off comes before its words', async () => {
    const { receive, submitted } = await inCall()
    await receive(...said(ASK), created('r1'), done('r1'))
    await tick(5_000)
    await pressSend()
    await receive(started, stopped, created('r2'), call('r2', "Check tomorrow's calendar"), done('r2'))
    expect(submitted()).toEqual([ASK])

    await receive(transcript('Check my calendar for tomorrow.'))
    expect(submitted()).toEqual([ASK, 'Check my calendar for tomorrow.'])
  })

  it('Send hands over the words it shows, not what was said since', async () => {
    const { receive, submitted } = await inCall()
    await receive(...said(ASK), created('r1'), done('r1'))
    await tick(5_000)
    await receive(...said('Check my calendar for tomorrow.'))
    await pressSend()
    expect(submitted()).toEqual([ASK])

    await receive(created('r2'), call('r2', "Check tomorrow's calendar"), done('r2'))
    expect(submitted()).toEqual([ASK, 'Check my calendar for tomorrow.'])
  })

  it.each(['Hello there.', 'Merci beaucoup.'])('%j asks for nothing: no notice', async words => {
    const { receive } = await inCall()
    await receive(...said(words))
    await tick(12_000)

    expect(notice()).toBeUndefined()
  })
})
