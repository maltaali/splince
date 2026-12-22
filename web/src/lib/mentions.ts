/** Finding names behind an @ while writing and when showing a message. */
import type { AccountId } from '../../../shared/protocol.ts'
import type { Mentions } from '../core/model.ts'

export interface Candidate {
  account: AccountId
  /** What stands in the text, "@" included. */
  label: string
}

const isWord = (character: string | undefined) => !!character && /[\p{L}\p{N}_]/u.test(character)

/** Where any of these labels stands in the text. "@Ada Lovelace" is not also an "@Ada". */
function* find(text: string, labels: readonly string[]) {
  const longestFirst = [...new Set(labels)].sort((a, b) => b.length - a.length)
  for (let at = text.indexOf('@'); at >= 0; at = text.indexOf('@', at + 1)) {
    if (isWord(text[at - 1])) continue // An email address.
    const label = longestFirst.find((label) => text.startsWith(label, at) && !isWord(text[at + label.length]))
    if (!label) continue
    yield { at, label }
    at += label.length - 1
  }
}

/** Who a text mentions. Of people with the same name only those are meant who were `chosen`. */
export function mentionsIn(text: string, people: readonly Candidate[], chosen: ReadonlySet<AccountId>): Mentions | undefined {
  const mentions: Mentions = {}
  for (const { label } of find(text, people.map((person) => person.label))) {
    const named = people.filter((person) => person.label === label)
    const picked = named.filter(({ account }) => chosen.has(account))
    for (const { account } of picked.length ? picked : named) mentions[account] = label
  }
  return Object.keys(mentions).length ? mentions : undefined
}

export interface Part {
  text: string
  mention?: boolean
  link?: boolean
}
/** Splits a text at the names it mentions. */
export function splitMentions(text: string, mentions: Mentions = {}): Part[] {
  const parts: Part[] = []
  let end = 0
  for (const { at, label } of find(text, Object.values(mentions))) {
    parts.push({ text: text.slice(end, at) }, { text: label, mention: true })
    end = at + label.length
  }
  parts.push({ text: text.slice(end) })
  return parts.filter((part) => part.text)
}

/** The name being typed at the cursor, without its "@", or null. */
export function typedMention(text: string, cursor: number): string | null {
  const match = /(?:^|[^\p{L}\p{N}_])@([^\s@]*(?: [^\s@]+)?)$/u.exec(text.slice(0, cursor))
  return match ? match[1]! : null
}
