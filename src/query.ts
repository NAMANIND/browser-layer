import { cellsOf, rowsOf, TABLES, type Node } from './reader.js'
import { index, type Records } from './data.js'

// query (docs/PLANS.md): the agent says which table it wants, one clause each, separated by ; or a new line:
//   from <url> [all pages] · follow [<column>] · want <label>, <label> · where <column><op><value>
export type Spec = { from: string; all: boolean; follow: boolean; via?: string; want: string[]; where: string[] }

export function parseSpec(text: string): Spec {
  const spec: Spec = { from: '', all: false, follow: false, want: [], where: [] }
  for (const clause of text.split(/[;\n]/).map(c => c.trim()).filter(Boolean)) {
    const [verb, ...rest] = clause.split(/\s+/)
    const arg = rest.join(' ')
    if (verb === 'from') [spec.from, spec.all] = [rest[0] ?? '', rest.slice(1).join(' ') === 'all pages']
    else if (verb === 'follow') [spec.follow, spec.via] = [true, arg || undefined]
    else if (verb === 'want') spec.want.push(...arg.split(',').map(w => w.trim()).filter(Boolean))
    else if (verb === 'where') spec.where.push(arg)
    else throw new Error(`a query's clauses are from, follow, want and where, not "${clause}"`)
  }
  if (!spec.from) throw new Error('a query starts with: from <url> [all pages]')
  if (spec.want.length && !spec.follow) throw new Error('want reads the pages follow goes to: add a follow clause')
  return spec
}

// A label before a colon longer than this is a sentence, not a label.
const LABEL_CHARS = 40

// What a page states as label and value, each label once, from the shapes that say it: a table row whose first
// cell is a header (HTML table model), a description list's term and its definition (HTML), and a line of text that
// opens with a label and a colon.
export function factsOf(root: Node, textOf: (n: Node) => string, lines: string[]): [string, string][] {
  const found = new Map<string, string>()
  const add = (label: string, value: string) => {
    const l = label.trim().replace(/:$/, '')
    if (l && value.trim() && l.length <= LABEL_CHARS && !found.has(l)) found.set(l, value.trim())
  }
  const walk = (n: Node) => {
    if (n.term) add(n.term, textOf(n))
    if (TABLES.has(n.role ?? '')) for (const row of rowsOf(n)) {
      const [head, ...data] = cellsOf(row)
      if ((head?.header || head?.rowHeader) && data.length && !data.some(c => c.header || c.rowHeader)) add(textOf(head), data.map(textOf).join(' '))
    }
    n.children?.forEach(walk)
  }
  walk(root)
  for (const line of lines) {
    const m = line.match(new RegExp(`^(\\p{L}[^:]{0,${LABEL_CHARS - 1}}):\\s+(\\S.*)$`, 'u'))
    if (m) add(m[1], m[2])
  }
  return [...found]
}

const URL_IN = /https?:\/\/[^\s]+/

// The page a record leads to: the first address in its row, or in the column the query names.
export const addressOf = (list: Records, row: string[], via?: string) => (via ? row[index(list, via)] : row.join('\t')).match(URL_IN)?.[0]

const plain = (cell: string) => cell.replace(/\s*\(?https?:\/\/[^\s)]+\)?/g, '')

// The table: the list's columns without their addresses, then each wanted label (all of them when none is named),
// then the page the facts came from. A wanted name that is neither a fact nor a column of the list is reported, not
// fatal: the list's own columns are in the table, and a name the agent meant for one of them is still answered.
// Only when nothing asked for exists is it an error, naming what does.
export function joined(list: Records, pages: Map<string, [string, string][]>, spec: Spec): { table: Records; notFound: string[] } {
  const seen = [...new Set([...pages.values()].flatMap(f => f.map(([l]) => l)))]
  const inList = (w: string) => { try { return index(list, w) >= 0 } catch { return false } }
  const facts = (w: string) => seen.filter(l => l.toLowerCase().includes(w.toLowerCase()))
  const found = spec.want.filter(w => inList(w) || facts(w).length)
  if (spec.want.length && !found.length) {
    const columns = list.columns.map((c, i) => `${c}${list.names[i] ? ` ${list.names[i]}` : ''} "${plain(list.rows[0]?.[i] ?? '')}"`)
    throw new Error(`no fact is labelled "${spec.want[0]}"; the pages have: ${seen.slice(0, 20).join(', ')}; the list's columns: ${columns.join(', ')}`)
  }
  const labels = spec.want.length ? [...new Set(found.flatMap(facts))] : seen
  const names = [...list.names, ...labels, 'page']
  const columns = names.map((_, i) => `c${i + 1}`)
  const rows = list.rows.map(row => {
    const page = addressOf(list, row, spec.via) ?? ''
    const byLabel = new Map(pages.get(page))
    return [...row.map(plain), ...labels.map(l => byLabel.get(l) ?? ''), page]
  })
  return { table: { columns, names, rows }, notFound: spec.want.filter(w => !found.includes(w)) }
}
