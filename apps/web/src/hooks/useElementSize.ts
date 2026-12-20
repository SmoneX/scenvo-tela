/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Measures an element's content box.
 *
 * Used wherever a child has to be laid out against the real size of its
 * container — fitting a crop inside a node, for instance. CSS alone cannot do
 * "largest box of aspect A inside a box of unknown size" reliably once the
 * content is absolutely positioned, and getting it wrong stretches the picture.
 *
 * Two details matter for cost:
 *
 *  - the ResizeObserver's own `contentRect` is used instead of calling
 *    `getBoundingClientRect()`. Reading layout inside the observer forces a
 *    synchronous reflow on every callback, which is exactly the kind of work
 *    that turns a canvas of images into a stutter;
 *  - both paths report *layout* pixels, not visual ones. The canvas scales its
 *    viewport with a transform, and a `getBoundingClientRect()` measurement
 *    would come back multiplied by the zoom — so the fit computed here would
 *    change shape as the user zoomed.
 */

import { useCallback, useRef, useState } from 'react'

export interface ElementSize {
  width: number
  height: number
}

export function useElementSize<T extends HTMLElement = HTMLDivElement>(): [
  (node: T | null) => void,
  ElementSize,
] {
  const [size, setSize] = useState<ElementSize>({ width: 0, height: 0 })
  const observer = useRef<ResizeObserver | null>(null)

  /**
   * The callback ref owns the observer's whole lifecycle.
   *
   * React calls a callback ref with `null` when the element unmounts, so
   * disconnecting there *is* the cleanup — and it is the only cleanup that
   * survives StrictMode. There used to be a companion
   * `useEffect(() => () => observer.disconnect(), [])`, and on mount StrictMode
   * runs effect → cleanup → effect: the simulated cleanup disconnected the
   * observer the ref had just attached, and nothing re-attached it. The element
   * was then measured exactly once, at mount, forever.
   *
   * The symptom was quiet and specific: an image node measured the *empty*
   * frame's box, the frame then resized itself to the picture, and the picture
   * kept the fit it had computed for the old box — so it sat letterboxed inside a
   * node that had been shaped for it.
   */
  const ref = useCallback((node: T | null) => {
    observer.current?.disconnect()
    observer.current = null
    if (!node) return

    const apply = (width: number, height: number) => {
      setSize((current) =>
        Math.abs(current.width - width) < 0.5 && Math.abs(current.height - height) < 0.5
          ? current
          : { width, height },
      )
    }

    // `clientWidth`/`clientHeight` are layout pixels and cost no reflow here:
    // the element has just been mounted, so the layout is already clean.
    apply(node.clientWidth, node.clientHeight)

    observer.current = new ResizeObserver((entries) => {
      const entry = entries[0]
      if (!entry) return
      apply(entry.contentRect.width, entry.contentRect.height)
    })
    observer.current.observe(node)
  }, [])

  return [ref, size]
}
