/**
 * Which option of a question card a spoken answer names. A wrong pick can approve what the user just
 * refused, so an answer that refuses, or names two options, picks nothing: `unclearChoice` then keeps
 * the card open and it is read again.
 */

/** Words that turn an option down, in the app's languages. */
const REFUSALS = new Set(
  [
    'no nope nah not never neither nor none nothing without except cancel stop abort refuse reject deny negative wait',
    'nein nee nicht nichts nie niemals kein keine keinen keinem keiner keines weder ohne außer statt anstatt abbrechen stopp',
    'non ne pas jamais aucun aucune ni sans sauf annule annuler annulez arrête arrêtez',
    'nunca jamás ningún ninguno ninguna tampoco nada sin salvo excepto cancela cancelar',
    'не нет ни никогда нельзя без кроме отмена отмени отменить стоп',
    'لا ليس ليست لن لم بدون إلغاء',
    'não nem niet geen nej inte ikke'
  ]
    .join(' ')
    .split(' ')
)

const REFUSING_PHRASES = ['anything but', 'hold off', 'hold on', 'instead of', 'rather than', 'plutôt que', 'au lieu', 'en vez de']

/** Chinese and Japanese are written without spaces between words. */
const REFUSES_UNSPACED = /[不别別勿没沒莫]|取消|ない|なく|ません|いいえ|やめ|だめ|ダメ|駄目|違う|嫌|キャンセル/
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u

/** An option that is only a "no", and the leading "no" that agrees with an option like "Don't send". */
const PLAIN_NO = /^(?:no|nope|nein|non|нет|لا|いいえ|不)$/
const LEADING_NO = /^ *(?:(?:no|nope|nein|non|нет|لا) )+/
const NEGATIVE_LABEL = /^(?:do not|no|not|nicht|keine?n?|ne|не|لا) |^n'/
/** "No problem" agrees. */
const NO_THAT_AGREES = /^ *\| (?:problem|problema|problème|worries)\b/

/** Words that add nothing to a bare refusal ("no, don't do that", "non merci"). */
const FILLERS = new Set(
  'do it that this so please thanks thank you i um uh well oh okay ok hermes danke bitte das merci ça gracias eso'.split(' ')
)

const ORDINALS: Readonly<Record<string, number>> = { fifth: 4, first: 0, fourth: 3, second: 1, third: 2 }
const NUMBERS: Readonly<Record<string, number>> = { five: 4, four: 3, one: 0, three: 2, two: 1 }
/** "One second" and "on second thought" name no position. */
const HESITATES = /(?:^| )(?:(?:one|a) second|second thoughts?)(?= |$)/

/** A share of a label too short to say the label was meant ("the", "for"). */
const LABEL_WORD_MIN_CHARS = 4
/** A bare number is a position only in a short answer ("no, two"), not in "a table for two". */
const NUMBER_ANSWER_MAX_WORDS = 4

/** Text as words to compare: "Don’t send!", "dont send" and "do not send" are the same words. */
const plain = (text: string) =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[^\p{L}\p{M}\p{N}\s']/gu, ' ')
    .replace(/\b(ai|are|ca|could|did|do|does|had|has|have|is|must|should|was|were|wo|would)n'?t\b/g, '$1 not')
    .replace(/\bcannot\b/g, 'ca not')
    .replace(/\s+/g, ' ')
    .trim()

const has = (said: string, words: string) =>
  UNSPACED.test(words) ? said.includes(words) : ` ${said} `.includes(` ${words} `)

const refuses = (said: string) =>
  said.split(' ').some(word => REFUSALS.has(word) || word.startsWith("n'")) ||
  REFUSING_PHRASES.some(phrase => has(said, phrase)) ||
  REFUSES_UNSPACED.test(said)

/** What is said around `label`, a bar where it stood. */
const around = (said: string, label: string) =>
  UNSPACED.test(label) ? said.replaceAll(label, ' | ') : ` ${said} `.replaceAll(` ${label} `, ' | ')

/** The index an answer's position names ("the second one", "last", "option 2", "two"), else -1. */
function position(said: string, count: number, bareNumberWithin = 1): number {
  const words = said.split(' ')
  const ordinal = HESITATES.test(said) ? undefined : words.find(word => Object.hasOwn(ORDINALS, word) || word === 'last')

  if (ordinal) {
    return ordinal === 'last' ? count - 1 : ORDINALS[ordinal]
  }

  const numberAt = (word: string | undefined) =>
    word && /^\d+$/.test(word) ? Number(word) - 1 : word && Object.hasOwn(NUMBERS, word) ? NUMBERS[word] : -1

  const at = words.findIndex(word => /^(?:option|number|choice)$/.test(word))

  if (at >= 0) {
    return numberAt(words[at + 1])
  }

  return words.length <= bareNumberWithin ? numberAt(words.find(word => numberAt(word) >= 0)) : -1
}

/** The options whose label was said, the longest first: "Paris, Texas" is not "Paris". */
const namedOptions = (said: string, choices: readonly string[]) =>
  choices
    .map(choice => ({ choice, label: plain(choice) }))
    .filter(({ label }) => label && has(said, label))
    .sort((a, b) => b.label.length - a.label.length)

/** The choice an answer names clearly: its label, an ordinal ("the second one", "last"), or "option 2".
 *  Null for one it refuses ("don't send it"), for two at once, and for words that name none. */
export function spokenChoice(transcript: string, choices: readonly string[]): null | string {
  const said = plain(transcript)
  // The whole label said wins, also when it refuses ("Cancel", "Don't send").
  const whole = choices.find(choice => plain(choice) === said)

  if (whole !== undefined) {
    return whole
  }

  const [named, ...others] = namedOptions(said, choices)

  if (named) {
    const rest = around(said, named.label)

    if (PLAIN_NO.test(named.label)) {
      const answersNo = rest.trimStart().startsWith('|') && !NO_THAT_AGREES.test(rest)

      return answersNo && !others.length && position(said, choices.length, NUMBER_ANSWER_MAX_WORDS) < 0
        ? named.choice
        : null
    }

    const besides = NEGATIVE_LABEL.test(named.label) ? rest.replace(LEADING_NO, '') : rest

    return refuses(besides) || others.some(({ label }) => has(besides, label)) ? null : named.choice
  }

  return refuses(said) ? null : (choices[position(said, choices.length)] ?? null)
}

/** For an answer that picked nothing: whether it is about the options (it refuses or hesitates over
 *  one, names two, or is a bare "no"), so the card must be asked again. Anything else ("somewhere
 *  quieter", "none of those") is an answer of the user's own. */
export function unclearChoice(transcript: string, choices: readonly string[]): boolean {
  const said = plain(transcript)
  const words = said.split(' ')

  if (!choices.length || !said) {
    return false
  }

  if (HESITATES.test(said) || namedOptions(said, choices).length) {
    return true
  }

  if (!refuses(said)) {
    return false
  }

  const labelWords = choices.flatMap(choice => plain(choice).split(' ')).filter(word => word.length >= LABEL_WORD_MIN_CHARS)

  return (
    words.every(word => FILLERS.has(word) || refuses(word)) ||
    position(said, choices.length, NUMBER_ANSWER_MAX_WORDS) >= 0 ||
    labelWords.some(word => words.includes(word))
  )
}
