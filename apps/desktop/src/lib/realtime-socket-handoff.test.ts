// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { RealtimeSocketLiveSession } from './realtime-socket-live'
import type { VoiceLiveHandlers } from './voice-live'
import { clearLiveGrants } from './voice-live-grant'

// #171789: Grok Voice transcribed a request and nothing reached Hermes. The events below are xAI's
// documented ones (https://docs.x.ai/voice-realtime.ws.json: ids, field names, order), never a
// recording of the service. The variants that leave a status out are NOT in that schema: xAI's guide
// says to run a call on `response.function_call_arguments.done` alone.

class FakeSocket {
  static instances: FakeSocket[] = []
  onclose: ((event: { code: number }) => void) | null = null
  onmessage: ((event: { data: string }) => void) | null = null
  onopen: (() => void) | null = null
  readyState = 0
  sent: Array<Record<string, unknown>> = []

  constructor() {
    FakeSocket.instances.push(this)
  }

  close() {}

  send(data: string) {
    this.sent.push(JSON.parse(data) as Record<string, unknown>)
  }

  receive(...events: Array<Record<string, unknown>>) {
    for (const event of events) {
      this.onmessage?.({ data: JSON.stringify(event) })
    }
  }
}

const RESPONSE = 'resp_001'
const CALL = { arguments: '{"request":"what is on my calendar today"}', call_id: 'call_001', name: 'ask_hermes' }

const created = {
  response: { id: RESPONSE, object: 'realtime.response', output: [], status: 'in_progress' },
  type: 'response.created'
}

const argumentsDone = {
  ...CALL,
  item_id: 'msg_009',
  output_index: 0,
  response_id: RESPONSE,
  type: 'response.function_call_arguments.done'
}

const itemDone = (status?: string) => ({
  item: { ...CALL, id: 'msg_009', object: 'realtime.item', type: 'function_call', ...(status && { status }) },
  output_index: 0,
  response_id: RESPONSE,
  type: 'response.output_item.done'
})

const responseDone = (status?: string) => ({
  response: { id: RESPONSE, metadata: null, object: 'realtime.response', ...(status && { status }) },
  type: 'response.done'
})

const started = { type: 'input_audio_buffer.speech_started' }
const stopped = { type: 'input_audio_buffer.speech_stopped' }

const transcript = (text: string) => ({
  content_index: 0,
  item_id: 'msg_003',
  transcript: text,
  type: 'conversation.item.input_audio_transcription.completed'
})

const said = (text: string) => [started, stopped, transcript(text)]

const spoke = (delta: string) => ({
  content_index: 0,
  delta,
  item_id: 'msg_007',
  response_id: RESPONSE,
  type: 'response.output_audio_transcript.delta'
})

const ASK = 'what is on my calendar today'

async function connect() {
  const h = {
    onClosed: vi.fn<VoiceLiveHandlers['onClosed']>(),
    onDelegation: vi.fn<VoiceLiveHandlers['onDelegation']>(),
    onError: vi.fn<VoiceLiveHandlers['onError']>(),
    onUnanswered: vi.fn<NonNullable<VoiceLiveHandlers['onUnanswered']>>()
  }

  const session = new RealtimeSocketLiveSession('grok-live', h)
  const starting = session.start([])
  await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(1))
  const socket = FakeSocket.instances[0]
  socket.readyState = 1
  socket.onopen?.()
  await starting

  return { h, session, socket }
}

beforeEach(() => {
  clearLiveGrants()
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
  vi.useRealTimers()
  vi.unstubAllGlobals()
  Reflect.deleteProperty(window, 'hermesDesktop')
  Reflect.deleteProperty(window.navigator, 'mediaDevices')
})

describe('A finished Grok Voice call reaches Hermes', () => {
  it.each([
    ['documented: every status given', [argumentsDone, itemDone('completed'), responseDone('completed')]],
    ['arguments and the response alone', [argumentsDone, responseDone('completed')]],
    ['the finished item has no status', [argumentsDone, itemDone(), responseDone('completed')]],
    ['the item still says in_progress', [argumentsDone, itemDone('in_progress'), responseDone('completed')]],
    ['the response has no status', [argumentsDone, responseDone()]],
    ['neither has a status', [argumentsDone, itemDone(), responseDone()]],
    ['the call arrives after its response ended', [responseDone(), argumentsDone]]
  ])('%s', async (_name, events) => {
    const { h, session, socket } = await connect()
    socket.receive(created, ...events)

    expect(h.onDelegation).toHaveBeenCalledExactlyOnceWith('call_001', [], { action: 'ask', request: ASK })
    expect(socket.sent).toContainEqual({
      item: { call_id: 'call_001', output: '{"status":"working"}', type: 'function_call_output' },
      type: 'conversation.item.create'
    })
    session.close()
  })

  it.each([
    ['the item was cut', [argumentsDone, itemDone('cancelled'), responseDone('cancelled')]],
    ['the item has no status and the response was cut', [argumentsDone, itemDone(), responseDone('cancelled')]],
    ['the response was cut short', [argumentsDone, responseDone('incomplete')]]
  ])('a call the user cut off still starts nothing: %s', async (_name, events) => {
    const { h, session, socket } = await connect()
    socket.receive(created, ...events)

    expect(h.onDelegation).not.toHaveBeenCalled()
    session.close()
  })
})

describe('Words Grok Voice neither answered nor handed over are reported', () => {
  const after = async (events: Array<Record<string, unknown>>, ms = 60_000) => {
    const live = await connect()
    vi.useFakeTimers()
    live.socket.receive(...events)
    vi.advanceTimersByTime(ms)

    return live
  }

  it.each([
    ['no response at all', said(ASK)],
    ['an empty response', [...said(ASK), created, responseDone('completed')]],
    ['a response that never ends', [...said(ASK), created]],
    ['a call that was cut off', [...said(ASK), created, argumentsDone, itemDone('cancelled'), responseDone('cancelled')]]
  ])('%s: once', async (_name, events) => {
    const { h, session } = await after(events)

    expect(h.onDelegation).not.toHaveBeenCalled()
    expect(h.onUnanswered).toHaveBeenCalledExactlyOnceWith(false)
    session.close()
  })

  it('a promise to look it up with no hand-off is reported as a promise', async () => {
    const { h, session } = await after([
      ...said(ASK),
      created,
      spoke("I'll check your calendar."),
      responseDone('completed')
    ])

    expect(h.onUnanswered).toHaveBeenCalledExactlyOnceWith(true)
    session.close()
  })

  it.each([
    ['a spoken answer', [...said('hello there'), created, spoke('Hey, what can I do?'), responseDone('completed')]],
    ['a hand-off', [...said(ASK), created, argumentsDone, itemDone('completed'), responseDone('completed')]],
    [
      'a promise with its hand-off',
      [...said(ASK), created, spoke("I'll check your calendar."), argumentsDone, responseDone('completed')]
    ],
    [
      'an answer that ended before the words were written',
      [started, stopped, created, spoke('Hey, what can I do?'), responseDone('completed'), transcript('hello there')]
    ],
    ['noise without words', [started, stopped, transcript(' ')]]
  ])('nothing is reported after %s', async (_name, events) => {
    const { h, session } = await after(events)

    expect(h.onUnanswered).not.toHaveBeenCalled()
    session.close()
  })

  it('gives a model that reasons first its time, also when the words come during its response', async () => {
    const { h, session, socket } = await after([started, stopped, created, transcript(ASK)], 20_000)
    expect(h.onUnanswered).not.toHaveBeenCalled()

    socket.receive(spoke('Your first meeting is at nine.'), responseDone('completed'))
    vi.advanceTimersByTime(60_000)
    expect(h.onUnanswered).not.toHaveBeenCalled()
    session.close()
  })

  it('waits while the user is still talking, and stops with the call', async () => {
    const { h, session, socket } = await after(said('what is on'), 2_000)
    socket.receive(started)
    vi.advanceTimersByTime(60_000)
    expect(h.onUnanswered).not.toHaveBeenCalled()

    socket.receive(stopped, transcript('my calendar today'))
    session.close()
    vi.advanceTimersByTime(60_000)
    expect(h.onUnanswered).not.toHaveBeenCalled()
  })
})
