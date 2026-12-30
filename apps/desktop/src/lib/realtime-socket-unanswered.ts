import { promisesWork } from './voice-live-promise'

/** The server never started a response to the user's words. */
const NO_RESPONSE_MS = 10_000
/** A response started and is still running (the model may reason before it speaks). */
const RESPONSE_MS = 30_000
/** Its response ended with nothing said or handed over: another one may still follow. */
const FOLLOW_UP_MS = 4_000

/**
 * Whether the user's words got anything: a spoken answer or a tool call. A model that does neither
 * leaves the call silent with no event to say so, and the user's request is lost without a word
 * (#171789). Fires once per such turn; `promised` when the voice said it would do the work ("I'll
 * check that.") and never handed it over.
 */
export class UnansweredWords {
  private words = false
  private handled = false
  private reply = ''
  private answerId = ''
  private responding = false
  private timer: number | undefined = undefined
  private readonly onUnanswered: (promised: boolean) => void

  constructor(onUnanswered: (promised: boolean) => void) {
    this.onUnanswered = onUnanswered
  }

  userSpeechStarted(): void {
    this.words = false
    this.handled = false
    this.reply = ''
    this.answerId = ''
    this.responding = false
    window.clearTimeout(this.timer)
  }

  /** The user's final transcript: it can come after the response to it began, or ended. */
  userWords(): void {
    this.words = true
    this.wait(this.responding ? RESPONSE_MS : NO_RESPONSE_MS)
  }

  responseCreated(responseId: string): void {
    this.answerId = responseId
    this.responding = true
    this.reply = ''
    this.wait(RESPONSE_MS)
  }

  replyText(delta: string): void {
    this.reply += delta
  }

  /** The words are dealt with: a tool call ran, or the voice answered them. */
  settled(): void {
    this.handled = true
    window.clearTimeout(this.timer)
  }

  responseDone(responseId: string): void {
    if (this.answerId && responseId && responseId !== this.answerId) {
      return
    }

    this.responding = false

    if (this.reply.trim() && !promisesWork(this.reply)) {
      this.settled()
    } else {
      this.wait(FOLLOW_UP_MS)
    }
  }

  dispose(): void {
    window.clearTimeout(this.timer)
  }

  private wait(ms: number): void {
    window.clearTimeout(this.timer)

    if (this.words && !this.handled) {
      this.timer = window.setTimeout(() => {
        this.settled()
        this.onUnanswered(promisesWork(this.reply))
      }, ms)
    }
  }
}
