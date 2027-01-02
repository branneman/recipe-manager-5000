import { builtinEnvironments } from 'vitest/environments'

const jsdom = builtinEnvironments.jsdom

// Vitest's jsdom environment replaces the global AbortController/AbortSignal
// with jsdom's own realm versions, but leaves Request/Response/fetch as Node's
// (undici). Node's Request brand-checks an init signal with `instanceof`
// against Node's own AbortSignal class, so any library that builds a request
// from the global abort classes — react-router's data APIs do exactly this on
// every navigation — throws "RequestInit: Expected signal (...) to be an
// instance of AbortSignal".
//
// Fix: capture Node's abort classes before the jsdom globals are installed and
// restore them afterwards, so both sides of that call live in the same realm.
const capture = (global) => ({
  AbortController: global.AbortController,
  AbortSignal: global.AbortSignal,
})

const restore = (global, captured) => {
  global.AbortController = captured.AbortController
  global.AbortSignal = captured.AbortSignal
}

export default {
  name: 'jsdom-node-abort',
  transformMode: jsdom.transformMode,
  async setup(global, options) {
    const captured = capture(global)
    const environment = await jsdom.setup(global, options)
    restore(global, captured)
    return environment
  },
  async setupVM(options) {
    const captured = capture(globalThis)
    const environment = await jsdom.setupVM(options)
    restore(environment.getVmContext(), captured)
    return environment
  },
}
