/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

import '@xyflow/react/dist/style.css'
import '@/index.css'

import { Lab } from '@/lab/Lab'

const container = document.getElementById('root')
if (!container) throw new Error('Root element missing from lab.html')

createRoot(container).render(
  <StrictMode>
    <Lab />
  </StrictMode>,
)
