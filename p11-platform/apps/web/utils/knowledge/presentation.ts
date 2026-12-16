export function fileSize(bytes: number) {
  if (bytes < 1024) return bytes.toLocaleString('en-US') + (bytes === 1 ? ' byte' : ' bytes')
  const unit = bytes < 1024 ** 2 ? 'KB' : bytes < 1024 ** 3 ? 'MB' : 'GB'
  const divisor = unit === 'KB' ? 1024 : unit === 'MB' ? 1024 ** 2 : 1024 ** 3
  return (bytes / divisor).toLocaleString('en-US', {maximumFractionDigits: 1}) + ' ' + unit
}

type QA = { question: string; answer: string }

/** Only split unambiguous records. Never discard a preamble or a partial answer. */
export function faqPairs(value: string): QA[] {
  const text = value.trim()
  if (text.startsWith('[')) {
    try {
      const items = JSON.parse(text)
      if (!Array.isArray(items)) return []
      const rows = items.map(item => {
        if (!item || Object.keys(item).some(key => !['q','a','question','answer'].includes(key))) return null
        const question = item.question ?? item.q
        const answer = item.answer ?? item.a
        if (typeof question !== 'string' || typeof answer !== 'string' || !question.trim() || !answer.trim()) return null
        return { question, answer }
      })
      return rows.every(row => row !== null) ? rows : []
    } catch { return [] }
  }
  if (!/^Q(?:uestion)?\s*:/i.test(text)) {
    // Plain imported FAQs have no labels. Require a complete sentence boundary
    // and a common question opening. Fall back to the original for ambiguity.
    const starts = [...text.matchAll(/(?:^|[.!]\s+)((?:Is|Are|What|When|Where|Which|Who|Why|How|Do|Does|Can|Will|May|Could|Has|Have)\s+[^?!.\n]{1,180}\?)\s+/g)]
    if (starts.length < 2 || starts[0].index !== 0 || starts.length !== text.split('?').length - 1) return []
    const rows = starts.map((part, index) => {
      const next = starts[index+1]
      const end = next ? next.index! + next[0].indexOf(next[1]) : text.length
      return { question:part[1], answer:text.slice(part.index!+part[0].length, end).trim() }
    })
    return rows.every(row=>row.answer) ? rows : []
  }
  const rows: QA[] = []
  for (const section of text.split(/\s+(?=Q(?:uestion)?\s*:)/i)) {
    const match = section.match(/^Q(?:uestion)?\s*:\s*([\s\S]+?)\s+A(?:nswer)?\s*:\s*([\s\S]+)$/i)
    if (!match || !match[1].trim() || !match[2].trim()) return []
    rows.push({ question: match[1], answer: match[2] })
  }
  return rows
}
