/**
 * One spoken request reaches Hermes at most once. Words the live voice neither answered nor handed
 * over are shown in a notice with a Send button, or handed over by the app when the voice promised
 * the work; the voice's own hand-off can still come later, in words of its own. All of these name the
 * spoken turn they are for (`LiveTranscriptFragment.turn`), and whichever comes first takes it.
 */
import { translateNow } from '@/i18n'
import type { VoiceLiveDelegationOptions } from '@/lib/voice-live'
import { dismissNotification, notify } from '@/store/notifications'

import type { delegationPrompt } from './live-voice-prompt'

/** The notice, and the hand-off made for its words. */
export const UNANSWERED_ID = 'voice-unanswered'

type DelegationHeard = ReturnType<typeof delegationPrompt>

/** The words behind the notice, with what a hand-off of them needs. */
interface UnansweredTurn {
  heard: DelegationHeard
  utterance: number
}

/** The call whose notice is up. */
let showing: HandedOverTurns | null = null

/** One call's spoken turns that Hermes has. */
export class HandedOverTurns {
  /** Every turn up to this one has been handed over (or answered a card). */
  private through = 0
  private shown: null | UnansweredTurn = null

  /** These words are Hermes' now: their turn, and any before it, is not handed over again. Not so
   *  for a cancel, which takes no request, or a hand-off whose words are still being written. */
  take(heard: Pick<DelegationHeard, 'through'>, options?: VoiceLiveDelegationOptions): void {
    const written = heard.through?.turn ?? 0
    this.dismiss()

    if (options?.action !== 'cancel' && (options?.turn ?? 0) <= written) {
      this.through = Math.max(this.through, written)
    }
  }

  /** A hand-off for a turn that was already taken. A cancel is no request: it always counts. */
  isRepeat(options: undefined | VoiceLiveDelegationOptions): boolean {
    return options?.action !== 'cancel' && options?.turn !== undefined && options.turn <= this.through
  }

  /** The notice's words, when this hand-off is for them (Send, or the voice's late one): they go
   *  as they were shown, whatever was said since. */
  shownFor(delegationId: string, options: undefined | VoiceLiveDelegationOptions): null | UnansweredTurn {
    const turn = this.shown?.heard.through?.turn
    const late = turn !== undefined && options?.turn === turn && options.action !== 'cancel'

    return late || delegationId === UNANSWERED_ID ? this.shown : null
  }

  show(unanswered: UnansweredTurn, send: () => void): void {
    this.shown = unanswered
    showing = this
    notify({
      action: {
        label: translateNow('common.send'),
        onClick: () => {
          if (this.shown === unanswered) {
            send()
          }
        }
      },
      id: UNANSWERED_ID,
      kind: 'warning',
      message: translateNow('notifications.voice.liveNotHandedOffBody', unanswered.heard.said),
      title: translateNow('notifications.voice.liveNotHandedOff')
    })
  }

  /** The notice's words reached Hermes, newer ones did, or their call is over. */
  dismiss(): void {
    if (this.shown) {
      this.shown = null
      dismissNotification(UNANSWERED_ID)
    }
  }
}

/** The call is over: its notice goes with it. */
export function dismissUnanswered(): void {
  showing?.dismiss()
  showing = null
}
