/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

import '@xyflow/react/dist/style.css'
import './index.css'

import { App } from './App'
import { NODE_SPECS } from '@scenvo/core'

import { useCanvasStore } from './store/canvasStore'
import { useProjectStore } from './store/projectStore'
import { useUiStore } from './store/uiStore'

const container = document.getElementById('root')
if (!container) throw new Error('Root element missing from index.html')

/**
 * End-to-end hook, development builds only.
 *
 * The browser tests drive the real UI for anything a person can do. Some states
 * have no UI at all — a generation is half-finished, an asset is mid-import — and
 * the only honest way to assert on how they render is to put the store into that
 * state directly.
 *
 * Reaching for these from inside the page with `import('/src/store/…')` does not
 * work: Vite serves that URL as a *second* module instance, so the test mutates a
 * store that nothing renders. This hook is the only handle on the instance the
 * app actually uses.
 *
 * Stripped from production builds by `import.meta.env.DEV`.
 */
if (import.meta.env.DEV) {
  Object.defineProperty(window, '__scenvo', {
    value: {
      canvas: useCanvasStore,
      project: useProjectStore,
      ui: useUiStore,
      specs: NODE_SPECS,
    },
    writable: false,
    configurable: true,
  })
}

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
