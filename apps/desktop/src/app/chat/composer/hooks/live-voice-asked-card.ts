/**
 * The card a live voice reads aloud (a clarify question or an approval the running turn is blocked
 * on) and the user's spoken answer to it. A card is asked once; the user's words answer it at most
 * once, and an utterance has ONE owner: the first claim on it (a delegation for it, the card it
 * answers, the aside it becomes) decides, and every later claim reads that decision, even one made
 * while the first is still awaiting the card's answer.
 */
import type { VoicePrompt, VoicePrompts } from '@/store/voice-prompts'

/** How many recent utterances' owners are remembered (claims for one arrive within seconds). */
const UTTERANCES_KEPT = 8

export class LiveAskedCard {
  /** The card asked aloud (its key), and the one already answered by voice. */
  private asked: null | string = null
  private answered: null | string = null
  /** The card whose answer picked nothing: read once more. It still takes answers meanwhile. */
  private unclear: null | string = null
  /** The last utterance that answered a question card. */
  private chosenIn: null | number = null
  /** What each recent utterance went to: whether it answered the asked card (null: no card was
   *  pending when it was first claimed). */
  private readonly owners = new Map<number, null | Promise<boolean>>()

  /** The session's cards, read when used (the composer passes a fresh object each render). */
  constructor(private readonly prompts: () => undefined | VoicePrompts) {}

  /** Card `prompt` must be read aloud: it was not yet, or the answer to it was unclear. */
  isDue(prompt: VoicePrompt): boolean {
    return prompt.key !== this.asked || prompt.key === this.unclear
  }

  /** What to say to ask `prompt`, now marked as asked. */
  ask(prompt: VoicePrompt): string {
    const again = prompt.key === this.unclear
    this.asked = prompt.key
    this.unclear = null

    return this.prompts()?.speech(prompt, again) ?? prompt.question
  }

  /** Utterance `id` answered a question card (known once its claim settled). */
  chosenBy(id: number): boolean {
    return this.chosenIn === id
  }

  /** Claim utterance `id`: whether its words answered the card asked aloud (null: no card was
   *  pending when it was first claimed). Decided once per utterance. */
  claim(id: number, text: string): null | Promise<boolean> {
    if (!this.owners.has(id)) {
      this.owners.set(id, this.answer(id, text))

      for (const old of this.owners.keys()) {
        if (this.owners.size <= UTTERANCES_KEPT) {
          break
        }

        this.owners.delete(old)
      }
    }

    return this.owners.get(id) ?? null
  }

  /** The user's words answering the card asked aloud: null when no asked card is pending, else
   *  whether they were for it (then nothing else may use them), clear or not. */
  private answer(id: number, text: string): null | Promise<boolean> {
    const prompts = this.prompts()
    const prompt: null | VoicePrompt = prompts?.pending() ?? null

    if (!prompts || !prompt || prompt.key !== this.asked || !text.trim()) {
      return null
    }

    if (this.answered === prompt.key) {
      return Promise.resolve(true)
    }

    this.answered = prompt.key

    return prompts.answer(prompt, text).then(
      answered => {
        if (answered !== true) {
          this.answered = null
        }

        if (answered === 'again') {
          this.unclear = prompt.key
        } else if (answered && prompt.kind === 'clarify') {
          this.chosenIn = id
        }

        return answered !== false
      },
      () => {
        this.answered = null

        return false
      }
    )
  }
}
