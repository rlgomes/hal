import { removeStopwords } from 'stopword'
import natural from 'natural'

export function extractKeywords(text: string): string[] {
  const tokenizer = new natural.WordTokenizer()
  const words = tokenizer.tokenize(text.toLowerCase()) || []
  
  // Remove stop words first
  const noStopWords = removeStopwords(words)
  
  // Stem the remaining words
  return noStopWords.map(word => natural.PorterStemmer.stem(word))
}
