import stripAnsi from 'strip-ansi'

export interface SpeechChunkOptions {
  firstChunkMinWords?: number
  firstChunkMinChars?: number
  firstChunkClauseMinWords?: number
  firstChunkClauseMinChars?: number
  firstChunkMaxChars?: number
  minChunkWords?: number
  minChunkChars?: number
  maxChunkChars?: number
  minTailWords?: number
  minTailChars?: number
}

interface ResolvedSpeechChunkOptions {
  firstChunkMinWords: number
  firstChunkMinChars: number
  firstChunkClauseMinWords: number
  firstChunkClauseMinChars: number
  firstChunkMaxChars: number
  minChunkWords: number
  minChunkChars: number
  maxChunkChars: number
  minTailWords: number
  minTailChars: number
}

const DEFAULT_CHUNK_OPTIONS: ResolvedSpeechChunkOptions = {
  firstChunkMinWords: 4,
  firstChunkMinChars: 24,
  firstChunkClauseMinWords: 5,
  firstChunkClauseMinChars: 24,
  firstChunkMaxChars: 100,
  minChunkWords: 4,
  minChunkChars: 30,
  maxChunkChars: 180,
  minTailWords: 3,
  minTailChars: 16
}

const ABBREVIATIONS = new Set([
  'mr',
  'mrs',
  'ms',
  'dr',
  'prof',
  'sr',
  'jr',
  'st',
  'mt',
  'vs',
  'etc',
  'inc',
  'ltd',
  'corp',
  'dept',
  'est',
  'fig',
  'no',
  'vol',
  'al',
  'jan',
  'feb',
  'mar',
  'apr',
  'jun',
  'jul',
  'aug',
  'sep',
  'sept',
  'oct',
  'nov',
  'dec',
  'e.g',
  'i.e'
])

const CLOSING_PUNCTUATION = new Set(['"', '\'', '”', '’', ')', ']'])
const CLAUSE_PUNCTUATION = new Set([',', ';', ':', '—', '–'])
const CONJUNCTION_REGEX = /\s+(and|but|or|so|because|which|while|that)\s+/gi

function resolveChunkOptions(options: SpeechChunkOptions = {}): ResolvedSpeechChunkOptions {
  return {
    firstChunkMinWords: options.firstChunkMinWords ?? DEFAULT_CHUNK_OPTIONS.firstChunkMinWords,
    firstChunkMinChars: options.firstChunkMinChars ?? DEFAULT_CHUNK_OPTIONS.firstChunkMinChars,
    firstChunkClauseMinWords: options.firstChunkClauseMinWords ?? DEFAULT_CHUNK_OPTIONS.firstChunkClauseMinWords,
    firstChunkClauseMinChars: options.firstChunkClauseMinChars ?? DEFAULT_CHUNK_OPTIONS.firstChunkClauseMinChars,
    firstChunkMaxChars: options.firstChunkMaxChars ?? DEFAULT_CHUNK_OPTIONS.firstChunkMaxChars,
    minChunkWords: options.minChunkWords ?? DEFAULT_CHUNK_OPTIONS.minChunkWords,
    minChunkChars: options.minChunkChars ?? DEFAULT_CHUNK_OPTIONS.minChunkChars,
    maxChunkChars: options.maxChunkChars ?? DEFAULT_CHUNK_OPTIONS.maxChunkChars,
    minTailWords: options.minTailWords ?? DEFAULT_CHUNK_OPTIONS.minTailWords,
    minTailChars: options.minTailChars ?? DEFAULT_CHUNK_OPTIONS.minTailChars
  }
}

function countWords(text: string): number {
  const trimmed = text.trim()
  if (!trimmed) return 0
  return trimmed.split(/\s+/).length
}

function isSentenceBoundary(text: string, punctIndex: number): boolean {
  const char = text[punctIndex]
  let end = punctIndex
  let wordStart = punctIndex - 1

  if (char !== '.' && char !== '!' && char !== '?') {
    return false
  }

  // Skip through ellipsis or repeated punctuation (e.g. ..., ?!)
  if (punctIndex + 1 < text.length && (text[punctIndex + 1] === '.' || text[punctIndex + 1] === '!' || text[punctIndex + 1] === '?')) {
    return false
  }

  while (end + 1 < text.length && CLOSING_PUNCTUATION.has(text[end + 1])) {
    end++
  }

  // Must be followed by whitespace (not part of decimal, version, or URL)
  if (end + 1 >= text.length || !/\s/.test(text[end + 1])) {
    return false
  }

  if (char === '.') {
    while (wordStart >= 0 && !/\s/.test(text[wordStart])) {
      wordStart--
    }
    const token = text.slice(wordStart + 1, punctIndex)
    const normalizedToken = token.replace(/^["'“(]+/, '').toLowerCase()

    if (!normalizedToken) return false
    if (ABBREVIATIONS.has(normalizedToken)) return false
    if (/^\d+$/.test(normalizedToken)) return false
    if (/^(?:[a-z]\.)+[a-z]?$/.test(normalizedToken)) return false
  }

  return true
}

function advancePastClosers(text: string, punctIndex: number): number {
  let end = punctIndex
  while (end + 1 < text.length && CLOSING_PUNCTUATION.has(text[end + 1])) {
    end++
  }
  return end + 1
}

function isClauseBoundary(text: string, index: number): number | null {
  const char = text[index]

  if (CLAUSE_PUNCTUATION.has(char)) {
    const splitEnd = advancePastClosers(text, index)
    if (splitEnd < text.length && /\s/.test(text[splitEnd])) {
      return splitEnd
    }
    return null
  }

  // Spaced hyphen acting as a dash (" - ")
  if (char === '-' && index > 0 && index + 1 < text.length && /\s/.test(text[index - 1]) && /\s/.test(text[index + 1])) {
    return index + 1
  }

  return null
}

function hasSufficientTail(text: string, splitIndex: number, opts: ResolvedSpeechChunkOptions): boolean {
  const tail = text.slice(splitIndex).trim()
  if (!tail) return false
  return countWords(tail) >= opts.minTailWords && tail.length >= opts.minTailChars
}

function findAdaptiveSplitIndex(
  text: string,
  isFirst: boolean,
  opts: ResolvedSpeechChunkOptions,
  requireTail: boolean
): number | null {
  const maxChars = isFirst ? opts.firstChunkMaxChars : opts.maxChunkChars
  const minWords = isFirst ? opts.firstChunkMinWords : opts.minChunkWords
  const minChars = isFirst ? opts.firstChunkMinChars : opts.minChunkChars
  const scanLimit = Math.min(text.length, maxChars)
  let fallbackClauseSplit: number | null = null
  let fallbackSentenceSplit: number | null = null

  for (let i = 0; i < scanLimit; i++) {
    if (isSentenceBoundary(text, i)) {
      const splitEnd = advancePastClosers(text, i)
      const prefix = text.slice(0, splitEnd).trim()
      const tailOk = !requireTail || hasSufficientTail(text, splitEnd, opts)

      if (countWords(prefix) >= minWords && prefix.length >= minChars && tailOk) {
        return splitEnd
      }
      if (tailOk) {
        fallbackSentenceSplit = splitEnd
      }
    }

    const clauseSplit = isClauseBoundary(text, i)
    if (clauseSplit !== null) {
      const prefix = text.slice(0, clauseSplit).trim()
      const tailOk = !requireTail || hasSufficientTail(text, clauseSplit, opts)

      if (
        isFirst &&
        countWords(prefix) >= opts.firstChunkClauseMinWords &&
        prefix.length >= opts.firstChunkClauseMinChars &&
        tailOk
      ) {
        return clauseSplit
      }

      if (countWords(prefix) >= minWords && prefix.length >= minChars && tailOk) {
        fallbackClauseSplit = clauseSplit
      }
    }
  }

  // Only force a split if remaining text exceeds maxChars
  if (text.length <= maxChars) {
    return null
  }

  if (fallbackSentenceSplit !== null) {
    return fallbackSentenceSplit
  }

  if (fallbackClauseSplit !== null) {
    return fallbackClauseSplit
  }

  // Look for a natural conjunction near maxChars for long unpunctuated spans
  let bestConjunctionSplit: number | null = null
  CONJUNCTION_REGEX.lastIndex = 0
  let match = CONJUNCTION_REGEX.exec(text)
  while (match !== null) {
    const idx = match.index
    if (idx > scanLimit) break
    const prefix = text.slice(0, idx).trim()
    const tailOk = !requireTail || hasSufficientTail(text, idx, opts)
    if (countWords(prefix) >= minWords && prefix.length >= minChars && tailOk) {
      bestConjunctionSplit = idx
    }
    match = CONJUNCTION_REGEX.exec(text)
  }

  if (bestConjunctionSplit !== null) {
    return bestConjunctionSplit
  }

  // Final fallback: last whitespace before maxChars
  const lastSpace = text.lastIndexOf(' ', scanLimit)
  if (lastSpace >= minChars) {
    return lastSpace
  }

  return null
}

export function splitTextIntoSpeechChunks(
  text: string,
  options: SpeechChunkOptions = {}
): string[] {
  const opts = resolveChunkOptions(options)
  const normalized = text.replace(/\s+/g, ' ').trim()
  const chunks: string[] = []
  let remaining = normalized

  if (!remaining) {
    return []
  }

  while (remaining.length > 0) {
    const isFirst = chunks.length === 0
    const splitIndex = findAdaptiveSplitIndex(remaining, isFirst, opts, true)

    if (splitIndex === null || splitIndex <= 0 || splitIndex >= remaining.length) {
      chunks.push(remaining)
      break
    }

    const head = remaining.slice(0, splitIndex).trim()
    const tail = remaining.slice(splitIndex).trim()

    if (!head) {
      chunks.push(remaining)
      break
    }

    chunks.push(head)
    remaining = tail
  }

  return chunks
}

export function cleanSpeechFragment(text: string): string {
  const stripped = stripAnsi(text)
  const codeBlockRegex = /```[\s\S]*?```/g
  const inlineCodeRegex = /`([^`]+)`/g
  const urlRegex = /https?:\/\/\S+/g

  return stripped
    .replace(codeBlockRegex, ' code block omitted ')
    .replace(inlineCodeRegex, '$1')
    .replace(urlRegex, ' link ')
    .replace(/[*_~#]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

export class SpeechChunkBuffer {
  private opts: ResolvedSpeechChunkOptions
  private rawBuffer = ''
  private speechBuffer = ''
  private inCodeBlock = false
  private emittedCount = 0

  constructor(options: SpeechChunkOptions = {}) {
    this.opts = resolveChunkOptions(options)
  }

  private drainRawIntoSpeech(isFinal: boolean): void {
    const stripped = stripAnsi(this.rawBuffer)
    let cursor = 0
    let pending = ''

    this.rawBuffer = ''

    while (cursor < stripped.length) {
      const fenceIndex = stripped.indexOf('```', cursor)

      if (fenceIndex === -1) {
        const rest = stripped.slice(cursor)
        if (!isFinal) {
          // Hold up to 2 trailing backticks in case a triple-backtick fence splits across tokens
          const trailingTicksMatch = rest.match(/`{1,2}$/)
          if (trailingTicksMatch) {
            const safeLen = rest.length - trailingTicksMatch[0].length
            if (!this.inCodeBlock) {
              pending += rest.slice(0, safeLen)
            }
            this.rawBuffer = trailingTicksMatch[0]
            break
          }
        }

        if (!this.inCodeBlock) {
          pending += rest
        }
        break
      }

      if (!this.inCodeBlock) {
        pending += stripped.slice(cursor, fenceIndex)
        this.inCodeBlock = true
      } else {
        pending += ' code block omitted '
        this.inCodeBlock = false
      }

      cursor = fenceIndex + 3
    }

    if (isFinal && this.inCodeBlock) {
      pending += ' code block omitted '
      this.inCodeBlock = false
    }

    if (pending) {
      this.speechBuffer += pending
    }
  }

  private normalizeSpeechPrefix(text: string): string {
    return text
      .replace(/`([^`]+)`/g, '$1')
      .replace(/https?:\/\/\S+/g, ' link ')
      .replace(/[*_~#]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
  }

  public push(delta: string): string[] {
    const emitted: string[] = []

    if (!delta) return emitted

    this.rawBuffer += delta
    this.drainRawIntoSpeech(false)

    // Avoid splitting inside an unclosed inline backtick span or partial URL
    while (this.speechBuffer.length > 0) {
      const normalized = this.speechBuffer.replace(/\s+/g, ' ').trimStart()
      const isFirst = this.emittedCount === 0
      const splitIndex = findAdaptiveSplitIndex(normalized, isFirst, this.opts, false)

      if (splitIndex === null || splitIndex <= 0) {
        break
      }

      const candidateHead = normalized.slice(0, splitIndex)
      const backtickCount = (candidateHead.match(/`/g) || []).length
      if (backtickCount % 2 === 1) {
        break
      }

      const cleaned = this.normalizeSpeechPrefix(candidateHead)
      const remainder = normalized.slice(splitIndex).trimStart()
      this.speechBuffer = remainder

      if (cleaned) {
        emitted.push(cleaned)
        this.emittedCount++
      }
    }

    return emitted
  }

  public flush(): string[] {
    const emitted: string[] = []

    this.drainRawIntoSpeech(true)
    const cleaned = this.normalizeSpeechPrefix(this.speechBuffer)
    this.speechBuffer = ''

    if (!cleaned) {
      return emitted
    }

    const finalChunks = splitTextIntoSpeechChunks(cleaned, {
      ...this.opts,
      firstChunkMinWords: this.emittedCount === 0 ? this.opts.firstChunkMinWords : this.opts.minChunkWords,
      firstChunkMinChars: this.emittedCount === 0 ? this.opts.firstChunkMinChars : this.opts.minChunkChars,
      firstChunkMaxChars: this.emittedCount === 0 ? this.opts.firstChunkMaxChars : this.opts.maxChunkChars
    })

    for (const chunk of finalChunks) {
      emitted.push(chunk)
      this.emittedCount++
    }

    return emitted
  }
}
