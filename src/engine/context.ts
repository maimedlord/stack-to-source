import { createContext, useContext, useEffect, useState } from 'react'
import { fileID, type Model } from '../model'
import { describeError, type EngineClient } from './client'
import type { EngineTab, Entry, MapData, Position, SourcePage, Status, ViewOptions } from './types'

export type EngineContextValue = {
  client: EngineClient
  status: Status
  view: ViewOptions
  page: MapData
  tab?: EngineTab
  hasOverlay: boolean
  open: (tab?: EngineTab) => void
  navigate: (request: ViewOptions, back?: boolean) => void
  back?: () => void
  read: (file: Entry, line?: number) => void
  include: (file: Entry) => void
  action: (name: string, args?: object) => void
}
export const EngineContext = createContext<EngineContextValue | undefined>(undefined)
export const useEngine = () => useContext(EngineContext)
export function usePage(file: Entry | undefined, { at, before, line }: Position = {}, explicit = false) {
  const client = useEngine()?.client
  const [result, setResult] = useState<{
    file?: Entry
    page?: SourcePage
    error?: string
    key: string
  }>()
  const key = [at, before, line, explicit].join('/')
  useEffect(() => {
    if (
      !client ||
      !file ||
      file.kind !== 'file' ||
      (!explicit &&
        (!file.included ||
          file.tag === 'protected' ||
          ['binary', 'oversized', 'changed', 'unavailable'].includes(file.state)))
    )
      return
    let current = true
    client.read(file, { at, before, line }, explicit && file.tag === 'protected').then(
      (page) => {
        if (current) setResult({ file, page, key })
      },
      (err) => {
        if (current) setResult({ file, error: describeError(err), key })
      },
    )
    return () => {
      current = false
    }
  }, [client, file, key, at, before, line, explicit])
  return result?.file === file && result?.key === key ? result : undefined
}
export function useExcerpt(model: Model, path?: string, line?: number) {
  const file = path ? model.index?.get(fileID(path)) : undefined
  const result = usePage(file, { line })
  if (!path || !line) return ''
  const text = result?.page?.text ?? model.files.get(path)
  return text?.split('\n')[line - (result?.page?.first || 1)]?.trim().slice(0, 1200) || ''
}
