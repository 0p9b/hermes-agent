/** Responses whose turn is remembered (a call arrives within a response or two of its words). */
const RESPONSES_KEPT = 64

/**
 * Which spoken turn a response, and so a tool call in it, answers. A turn is one thing the user said
 * that had words; noise that only opened the microphone is none. A model can hand a turn over long
 * after the app gave up on it, so the call must name the turn it is for, not the newest one.
 */
export class SpokenTurns {
  /** Turns heard so far: the number of the newest one. */
  count = 0
  /** The user spoke and their words have not transcribed yet. */
  pending = false
  private readonly responses = new Map<string, number>()

  speechStarted(): void {
    this.pending = true
  }

  /** The final transcript of what the user said. */
  words(text: string | undefined): void {
    this.pending = false

    if (text?.trim()) {
      this.count += 1
    }
  }

  /** A response begun while words are being written answers those: the next turn. */
  responseCreated(responseId: string): void {
    this.responses.set(responseId, this.count + (this.pending ? 1 : 0))

    if (this.responses.size > RESPONSES_KEPT) {
      this.responses.delete(this.responses.keys().next().value as string)
    }
  }

  /** The turn `responseId` answers. One whose speech turned out to be noise answers the turn before. */
  of(responseId: string): number {
    const newest = this.count + (this.pending ? 1 : 0)

    return Math.min(this.responses.get(responseId) ?? newest, newest)
  }
}
