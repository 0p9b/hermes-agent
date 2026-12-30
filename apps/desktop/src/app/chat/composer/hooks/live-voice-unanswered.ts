/** The notice for words the live voice neither answered nor handed over, one click from being sent. */
import { translateNow } from '@/i18n'
import { dismissNotification, notify } from '@/store/notifications'

/** The notice, and the hand-off made for its words. */
export const UNANSWERED_ID = 'voice-unanswered'

let shown = false

export function showUnanswered(words: string, send: () => void): void {
  shown = true
  notify({
    action: { label: translateNow('common.send'), onClick: send },
    id: UNANSWERED_ID,
    kind: 'warning',
    message: translateNow('notifications.voice.liveNotHandedOffBody', words),
    title: translateNow('notifications.voice.liveNotHandedOff')
  })
}

/** The words behind the notice reached Hermes, or their call is over. */
export function dismissUnanswered(): void {
  if (shown) {
    shown = false
    dismissNotification(UNANSWERED_ID)
  }
}
