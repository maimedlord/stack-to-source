import { buildModel, type BuildRequest } from './build'
self.onmessage = (event: MessageEvent<BuildRequest>) => {
  try {
    self.postMessage({ model: buildModel(event.data) })
  } catch (err) {
    self.postMessage({ error: err instanceof Error ? err.message : 'Unable to analyze these files.' })
  }
}
