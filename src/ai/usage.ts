import type { Profile, Result } from './providers'
export type Totals = {
  month: string
  requests: number
  input: number
  output: number
  cost: number
  estimated: number
  unpriced: number
}
export type Usage = {
  input: number
  output: number
  cost: number
  estimated: boolean
  unpriced: boolean
}
export const monthKey = () => new Date().toISOString().slice(0, 7)
export const emptyTotals = (month = monthKey()): Totals => ({
  month,
  requests: 0,
  input: 0,
  output: 0,
  cost: 0,
  estimated: 0,
  unpriced: 0,
})
export const bytes = (text: string) => new TextEncoder().encode(text).length
export const money = (n: number) =>
  n > 0 && n < 0.0001
    ? '< $0.0001'
    : '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 })
export function quote(p: Profile, input: number, output: number, estimated: boolean): Usage {
  return {
    input,
    output,
    cost: (input * p.inputRate + output * p.outputRate) / 1e6,
    estimated,
    unpriced: !p.inputRate || !p.outputRate,
  }
}
// Hold enough for one token per input byte plus framing and the entire output
// allowance. Model-specific tokenization and invoicing can still differ.
export function reservation(p: Profile, length: number) {
  return quote(p, length + 128, p.maxOutput, true)
}
export function measured(p: Profile, hold: Usage, result: Result): Usage {
  return quote(
    p,
    result.input ?? hold.input,
    result.output ?? hold.output,
    result.input === undefined || result.output === undefined,
  )
}
export function add(t: Totals, u: Usage, n = 1): Totals {
  return {
    month: t.month,
    requests: t.requests + n,
    input: t.input + u.input * n,
    output: t.output + u.output * n,
    cost: Math.max(0, t.cost + n * u.cost),
    estimated: t.estimated + Number(u.estimated) * n,
    unpriced: t.unpriced + Number(u.unpriced) * n,
  }
}
