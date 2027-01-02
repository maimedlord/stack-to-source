import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Dialog } from '../ui/Dialogs'
import type { Model } from '../model'
import { type EngineClient, describeError } from './client'
import { EngineContext } from './context'
import { projectMap } from './map'
import { EnginePanel } from './Panel'
import { IndexedReader } from './Reader'
import type { EngineOptions } from './options'
import type { EngineTab, Entry, MapData, ViewOptions } from './types'

type Scene = { model: Model; view: ViewOptions; page: MapData; key: number }
const initial: MapData = {
  rows: [],
  crumbs: [],
  symbols: [],
  edges: [],
  offset: 0,
  pageSize: 120,
  more: false,
  clipped: false,
}
type Props = {
  client: EngineClient
  children: (scene: Scene) => ReactNode
  report: (message: string) => void
  restart: (options: EngineOptions, forget?: boolean) => Promise<void>
  leave: () => void
}

export function Session({ client, children, report, restart, leave }: Props) {
  const [status, setStatus] = useState(client.status)
  const [refresh, setRefresh] = useState(0)
  const [tab, open] = useState<EngineTab>()
  const [reader, setReader] = useState<{ file: Entry; line?: number }>()
  const [scene, setScene] = useState<Scene>(() => ({
    model: projectMap(status.title, initial, {}),
    page: initial,
    view: {},
    key: 0,
  }))
  const current = useRef<ViewOptions>({})
  const stack = useRef<ViewOptions[]>([])
  const seq = useRef(0)
  const navigate = useCallback(
    (view: ViewOptions, back = false, background = false) => {
      const n = ++seq.current
      if (!background) {
        open(undefined)
        setReader(undefined)
      }
      client
        .request<MapData>('view', view)
        .then((page) => {
          if (n !== seq.current || client.closed) return
          if (!background && !back) {
            if (stack.current.length >= 40) stack.current.shift()
            stack.current.push(current.current)
          }
          current.current = view
          setScene({ view, page, model: projectMap(client.status.title, page, view), key: n })
        })
        .catch((e) => {
          if (n !== seq.current || client.closed) return
          report(describeError(e))
          if (background && Object.keys(view).length) navigate({}, true, true)
        })
    },
    [client, report],
  )
  const last = useRef('')
  useEffect(() => {
    let live = true,
      timer: number
    async function poll() {
      try {
        const state = await client.control('status')
        if (!live) return
        setStatus(state)
        const firstInventory = state.phase === 'inventory' && state.epoch === 1
        const available = state.count.discovered + state.count.folders
        const key = state.epoch + ':' + state.phase + (firstInventory && available ? ':visible' : '')
        // Avoid resetting the camera for an unchanged automatic refresh.
        if (last.current !== key) {
          if (
            !last.current ||
            (!Object.keys(current.current).length &&
              (firstInventory || (state.epoch === 1 && state.phase === 'indexing'))) ||
            (state.phase === 'ready' &&
              (state.epoch === 1 ||
                state.count.changed ||
                state.count.removed ||
                state.count.windows ||
                state.count.errors))
          ) {
            navigate(current.current, true, true)
          }
          last.current = key
        }
        timer = window.setTimeout(poll, state.active ? 550 : 3000)
      } catch (e) {
        if (live && !client.closed) report(describeError(e))
      }
    }
    void poll()
    return () => {
      live = false
      clearTimeout(timer)
      seq.current++
    }
  }, [client, navigate, report, refresh])
  function action(name: string, args?: object) {
    client
      .control(name, args)
      .then((state) => {
        setStatus(state)
        setRefresh((n) => n + 1)
      })
      .catch((e) => report(describeError(e)))
  }
  return (
    <EngineContext.Provider
      value={{
        client,
        status,
        view: scene.view,
        page: scene.page,
        tab,
        hasOverlay: !!tab || !!reader,
        open,
        navigate,
        back: stack.current.length ? () => navigate(stack.current.pop()!, true) : undefined,
        read: (file, line) => setReader({ file, line }),
        action,
        include: (file) => {
          action('include', { id: file.id, include: !status.overrides.includes(file.path) })
          open('progress')
        },
      }}
    >
      {children(scene)}
      {tab && (
        <Dialog label="Repository index" extra="eng-dialog" close={() => open(undefined)}>
          <EnginePanel restart={restart} leave={leave} />
        </Dialog>
      )}
      {reader && (
        <Dialog label="Source viewer" wide extra="source" close={() => setReader(undefined)}>
          <IndexedReader
            entry={reader.file}
            target={{ id: '', line: reader.line }}
            close={() => setReader(undefined)}
            locate={(_, line) => navigate({ file: reader.file.id, line })}
          />
        </Dialog>
      )}
    </EngineContext.Provider>
  )
}
