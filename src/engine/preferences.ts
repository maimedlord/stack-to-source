import { engineOptions } from './options'
import type { Budget } from './planning'

export type Approval = 'ask' | 'auto'
const approvalKey = 'stack-to-source.engine.approval.v1'
const budgetPrefix = 'stack-to-source.engine.budget.v1.'

export function getApproval(): Approval {
  try {
    return localStorage.getItem(approvalKey) === 'auto' ? 'auto' : 'ask'
  } catch {
    return 'ask'
  }
}

export function setApproval(mode: Approval) {
  if (mode === getApproval()) return
  if (mode === 'auto') localStorage.setItem(approvalKey, mode)
  else localStorage.removeItem(approvalKey)
}

export function hasBudgets() {
  try {
    return Object.keys(localStorage).some((key) => key.startsWith(budgetPrefix))
  } catch {
    return false
  }
}

export function getBudget(id?: string): Budget | undefined {
  if (!id) return
  try {
    const value = JSON.parse(localStorage.getItem(budgetPrefix + id) || 'null')
    if (!value) return
    const { memory, workers } = engineOptions({ memory: value.memory, workers: value.workers })
    return { memory, workers }
  } catch {
    // A private browser or invalid record must never block a manual launch.
    return
  }
}

export function setBudget(id: string, budget?: Budget) {
  if (budget) {
    const { memory, workers } = engineOptions(budget)
    localStorage.setItem(budgetPrefix + id, JSON.stringify({ memory, workers }))
  } else if (getBudget(id)) localStorage.removeItem(budgetPrefix + id)
}
