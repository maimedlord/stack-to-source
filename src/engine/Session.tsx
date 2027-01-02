import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Dialog } from '../ui/Dialogs'
import type { Model } from '../model'
import { type EngineClient, describeError, SessionEnded } from './client'
import { EngineContext } from './context'
import { projectMap } from './map'
import { EnginePanel } from './Panel'
import { Scan } from './Scan'
import { Assessment } from './Assessment'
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
  const [connection, setConnection] = useState('')
  const [refresh, setRefresh] = useState(0)
  const [tab, open] = useState<EngineTab>()
  const [expanded, expand] = useState(true)
  const scanning = status.active && (expanded || status.reviewPending)
  const minimize = () => expand(false)
  function cancel() {
    void client.close().catch((err) => report(describeError(err)))
    leave()
  }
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
        const state = await client.control(
          'status',
          client.config.snapshot ? { foreground: !document.hidden } : {},
        )
        if (!live) return
        setConnection('')
        setStatus(state)
        if (!state.active) expand(false)
        if (state.phase === 'error' && last.current !== state.epoch + ':error') {
          last.current = state.epoch + ':error'
          open('progress')
        }
        const firstInventory = state.phase === 'inventory' && !state.reviewPending && state.epoch === 1
        const available = state.count.discovered + state.count.folders
        const key = state.epoch + ':' + state.phase + (firstInventory && available ? ':visible' : '')
        // Avoid resetting the camera for an unchanged automatic refresh.
        if (last.current !== key && !state.reviewPending) {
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
        timer = window.setTimeout(
          poll,
          state.phase === 'assessment'
            ? 1400
            : state.phase === 'inventory'
              ? 260
              : state.active
                ? 450
                : 3000,
        )
      } catch (e) {
        if (!live || client.closed) return
        if (e instanceof SessionEnded) {
          setConnection(describeError(e))
          return
        }
        setConnection('Progress updates interrupted. Reconnecting to the local engine…')
        timer = window.setTimeout(poll, 1800)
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
        hasOverlay: !!tab || !!reader || scanning,
        open: (target) => {
          if (target === 'progress' && status.active && !tab) expand(true)
          else open(target)
        },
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
      {scanning && (
        <Dialog
          key={status.phase === 'assessment' ? 'review' : 'progress'}
          label={status.phase === 'assessment' ? 'Repository assessment' : 'Repository progress'}
          extra={'eng-scan' + (status.phase === 'assessment' ? ' assessing' : '')}
          close={status.reviewPending ? cancel : minimize}
        >
          {connection && (
            <div role="alert" className="eng-error">
              {connection}
            </div>
          )}
          {status.phase === 'assessment' ? (
            <Assessment
              status={status}
              client={client}
              cancel={cancel}
              approve={async (budget, acceptWarnings) => {
                const state = await client.control('approve', {
                  ...budget,
                  epoch: status.epoch,
                  acceptWarnings,
                })
                setStatus(state)
                setRefresh((n) => n + 1)
              }}
            />
          ) : (
            <Scan cancel={cancel} minimize={status.reviewPending ? undefined : minimize} />
          )}
        </Dialog>
      )}
      {connection && !scanning && (
        <div role="alert" className="toast panel">
          {connection}
        </div>
      )}
      {tab && !scanning && (
        <Dialog label="Repository index" extra="eng-dialog" close={() => open(undefined)}>
          <EnginePanel restart={restart} leave={cancel} />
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
