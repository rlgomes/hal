export interface WakeWordMatch {
  matched: boolean
  command: string
}

export type SttPipelineFn = (
  audio: Float32Array,
  options?: Record<string, unknown>
) => Promise<{ text?: string } | Array<{ text?: string }>>

export type SttPipelineLoader = (model: string) => Promise<SttPipelineFn>

const ARTIFACT_PATTERN = /\[[^\]]*\]|\([^)]*\)/g

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function cleanTranscript(raw: string): string {
  const withoutArtifacts = (raw || '')
    .replace(ARTIFACT_PATTERN, ' ')
    .replace(/\s+/g, ' ')
    .trim()

  if (!withoutArtifacts || /^[.,!?;:\-–—]+$/.test(withoutArtifacts)) {
    return ''
  }
  return withoutArtifacts
}

function buildWakeWordPattern(wakeWord: string): RegExp {
  const normalized = wakeWord.trim().toLowerCase().replace(/\s+/g, ' ')
  if (normalized === 'hal') {
    return /\b(?:hey[\s,]+)?(?:hal|hall|howl)\b[\s,.:;!?-]*/i
  }
  if (normalized === 'hey hal') {
    return /\bhey[\s,]+(?:hal|hall|howl|al)\b[\s,.:;!?-]*/i
  }
  const parts = normalized.split(' ').map(escapeRegex)
  return new RegExp(`\\b${parts.join('[\\s,]+')}\\b[\\s,.:;!?-]*`, 'i')
}

export function extractWakeWordCommand(
  transcript: string,
  wakeWord = 'hal'
): WakeWordMatch {
  const cleaned = cleanTranscript(transcript)
  if (!cleaned) {
    return { matched: false, command: '' }
  }

  const pattern = buildWakeWordPattern(wakeWord)
  const match = pattern.exec(cleaned)
  if (!match) {
    return { matched: false, command: '' }
  }

  const afterWakeWord = cleaned.slice(match.index + match[0].length).trim()
  return {
    matched: true,
    command: afterWakeWord
  }
}

async function defaultSttPipelineLoader(model: string): Promise<SttPipelineFn> {
  const transformers = await import('@huggingface/transformers')
  const pipe = await transformers.pipeline('automatic-speech-recognition', model, {
    dtype: 'q8'
  })
  return pipe as unknown as SttPipelineFn
}

export class WhisperTranscriber {
  private model: string
  private loader: SttPipelineLoader
  private pipelinePromise: Promise<SttPipelineFn> | null = null
  private loaded = false

  constructor(model = 'onnx-community/whisper-tiny.en', loader?: SttPipelineLoader) {
    this.model = model
    this.loader = loader || defaultSttPipelineLoader
  }

  public getModel(): string {
    return this.model
  }

  public isLoaded(): boolean {
    return this.loaded
  }

  public async ensureLoaded(): Promise<SttPipelineFn> {
    if (!this.pipelinePromise) {
      this.pipelinePromise = this.loader(this.model).then((pipe) => {
        this.loaded = true
        return pipe
      }).catch((err) => {
        this.pipelinePromise = null
        this.loaded = false
        throw err
      })
    }
    return this.pipelinePromise
  }

  public async transcribe(samples: Float32Array): Promise<string> {
    const pipe = await this.ensureLoaded()
    const result = await pipe(samples, { sampling_rate: 16000 })
    const rawText = Array.isArray(result)
      ? result.map(r => r.text || '').join(' ')
      : (result?.text || '')
    return cleanTranscript(rawText)
  }
}
