import { normalizeMoySkladMatchText as normalize } from './moySkladMatching'
import type { MoySkladProduct } from './types'

export const setSubgroups = ['Другое', 'x16', 'x30', 'x6', 'x6 МЕГА']
export function setSubgroup(path: string) {
  const parts = path.split('/').map(part => part.trim())
  const root = parts.findIndex(part => part.toLocaleLowerCase('ru') === 'наборы дрипов')
  if (root < 0) return null
  const name = parts[root + 1] || 'Другое'
  const normalize = (label: string) => label.toLocaleLowerCase('ru').replace(/^(?:х|×)(?=\d)/, 'x')
  return setSubgroups.find(label => normalize(label) === normalize(name)) ?? name
}

const mega = /^(мега|mega)$/
const coffee = (name: string) => normalize(name).split(' ')
  .filter(word => !mega.test(word) && !/^(набор|дрип|дрипов|дрипы|дриппакет|дриппакетов|пакет|пакетов|шт|[хx]?6)$/.test(word)).join(' ')

export function sixSets(products: MoySkladProduct[], existing: { moySkladProductId?: string; name: string; kind: string }[], excluded: string[]) {
  const hidden = new Set([...excluded, ...existing.map(item => item.moySkladProductId)])
  const active = products.filter(product => product.active && !hidden.has(product.id))
  const drips = active.filter(product => product.categories.includes('drips'))
  return active.flatMap(set => {
    const group = setSubgroup(set.group)
    if (!set.categories.includes('sets') || (group !== 'x6' && group !== 'x6 МЕГА')) return []
    const kind = group === 'x6 МЕГА' ? 'mega6' as const : 'x6' as const
    if (existing.some(item => item.kind === kind && normalize(item.name) === normalize(set.name))) return []
    const key = coffee(set.name)
    const candidates = drips.filter(item => normalize(item.name).split(' ').some(word => mega.test(word)) === (kind === 'mega6'))
    const matches = candidates.filter(item => key && coffee(item.name) === key)
    return [{ set, kind, candidates, match: matches.length === 1 ? matches[0] : undefined }]
  })
}
