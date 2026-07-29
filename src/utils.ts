export const STOP_WORDS = new Set([
  'a', 'an', 'the', 'and', 'but', 'or', 'for', 'nor', 'on', 'at', 'to', 'from', 'by', 'with',
  'what', 'where', 'when', 'who', 'why', 'how', 'is', 'are', 'was', 'were', 'be', 'been', 'being',
  'in', 'out', 'up', 'down', 'over', 'under', 'again', 'further', 'then', 'once', 'here', 'there',
  'all', 'any', 'both', 'each', 'few', 'more', 'most', 'other', 'some', 'such', 'no', 'nor', 'not',
  'only', 'own', 'same', 'so', 'than', 'too', 'very', 's', 't', 'can', 'will', 'just', 'don', 'should', 'now',
  'i', 'me', 'my', 'myself', 'we', 'our', 'ours', 'ourselves', 'you', 'your', 'yours', 'yourself', 'yourselves',
  'he', 'him', 'his', 'himself', 'she', 'her', 'hers', 'herself', 'it', 'its', 'itself', 'they', 'them', 'their',
  'theirs', 'themselves', 'do', 'does', 'did', 'doing', 'have', 'has', 'had', 'having', 'this', 'that', 'these', 'those'
])

export function extractKeywords(text: string): string[] {
  const words = text.toLowerCase().split(/[\s,.;!?()[\]{}:'"]+/)
  return words.filter(w => w.length > 0 && !STOP_WORDS.has(w))
}
