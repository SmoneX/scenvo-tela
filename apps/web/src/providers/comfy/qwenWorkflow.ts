/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Builds a ComfyUI prompt for the five Qwen Image 2.1 turbo modes.
 *
 * The imported workflow is the user's own tuning: the turbo UNet, any task
 * LoRA, their sigma schedule. This builder keeps that chain and branches
 * around the encoder:
 *
 * - **text** — no reference at all: the prompt drives the encoder's own empty
 *   latent, which the workflow hands to the sampler (slot 2). A chosen aspect
 *   resizes that empty latent to its frame first; `auto` keeps the workflow's
 *   square.
 * - **edit** — the source and any wired references go straight to
 *   `TextEncodeQwenImage21`, whose empty latent is what a full-image edit wants.
 * - **outpaint** — `ImagePadForOutpaint` grows the canvas and returns the border
 *   as a mask. The padded frame is VAE-encoded, the border is denoised, and the
 *   original interior is pasted back over the result, so its pixels survive.
 * - **remove** — a green copy of the picture is composited through the painted
 *   mask; the prompt then asks for that green area to be removed.
 * - **inpaint** — the same latent plumbing, without the green overlay, so the
 *   prompt describes what should appear.
 *
 * The masked branches cannot mask the core encoder's latent: it is all zeros by
 * design, because this model regenerates the whole frame from its references. A
 * noise mask on zeros keeps zeros outside the painted area, which decodes to a
 * flat beige frame. They instead VAE-encode the picture at the encoder's working
 * size, mask that real latent, and composite the untouched original back — a
 * crop/restore pattern built only from nodes that ship with ComfyUI.
 */

import {
  outpaintPadPixels,
  outpaintSize,
  qwenWorkingSize,
  randomSeed,
  textImageSize,
  type ImageEditParams,
} from '@scenvo/core'

import {
  findOne,
  loadMedia,
  pruneUnreachable,
  type ApiGraph,
  type UploadedMedia,
} from './apiGraph'

/** `TextEncodeQwenImage21` autogrows this many reference slots. */
export const QWEN_MAX_IMAGES = 16

/** `ImagePadForOutpaint` feathering, in pixels. */
const OUTPAINT_FEATHER = 40

/**
 * Extra denoise margin around a painted mask, in working pixels.
 *
 * The brush edge is feathered when the mask is saved; growing the sampler's mask
 * lets the model replace the soft band instead of leaving a tinted rim.
 */
const MASK_GROW = 12

export interface QwenBuildOptions {
  /** Prompt text using `<image1>`, `<image2>`, … to point at references. */
  prompt: string
  params: ImageEditParams
  /** Images in wire order; the first one is the picture being edited. */
  references: UploadedMedia[]
  /** Painted mask, required by the removal and repaint modes. */
  mask?: UploadedMedia
  /** Source dimensions, used to turn outpaint percentages into pixels. */
  sourceSize?: { width: number; height: number }
  filenamePrefix?: string
}

export interface QwenAnchors {
  encode: string
  sampler: string
  seed: string
  seedInput: string
  decode: string
  vae: string
  output: string
}

export interface BuiltQwenPrompt {
  graph: ApiGraph
  anchors: QwenAnchors
  nodeCount: number
}

export function resolveQwenAnchors(graph: ApiGraph): QwenAnchors {
  const encode = findOne(graph, 'TextEncodeQwenImage21')
  if (!encode) throw new Error('The image workflow has no TextEncodeQwenImage21 node.')

  const sampler = findOne(graph, 'SamplerCustomAdvanced')
  if (!sampler) throw new Error('The image workflow has no SamplerCustomAdvanced node.')

  // `RandomNoise.noise_seed`, not `seed`: the sampler behind it is
  // `SamplerCustomAdvanced`, which takes noise as a separate node.
  const seed = findOne(graph, 'RandomNoise') ?? findOne(graph, 'KSampler')
  if (!seed) throw new Error('The image workflow has no noise source to take a seed from.')
  const seedInput = 'seed' in (graph[seed]?.inputs ?? {}) ? 'seed' : 'noise_seed'

  const decode = findOne(graph, 'VAEDecode')
  if (!decode) throw new Error('The image workflow has no VAEDecode node.')
  const vaeLink = graph[decode]!.inputs.vae
  const vae = Array.isArray(vaeLink) && typeof vaeLink[0] === 'string' ? vaeLink[0] : null
  if (!vae) throw new Error('The image workflow has no VAE connected to VAEDecode.')

  const output = findOne(graph, 'SaveImage')
  if (!output) throw new Error('The image workflow has no SaveImage node.')

  return { encode, sampler, seed, seedInput, decode, vae, output }
}

/** Node id for an injected node, kept clear of the imported graph's numbering. */
function injected(name: string): string {
  return `scenvo_${name}`
}

function referenceNodeId(index: number): string {
  return injected(`edit_image_${index + 1}`)
}

interface Size {
  width: number
  height: number
}

/** Scales an image to an exact size on the encoder's working grid. */
function scaleImage(
  graph: ApiGraph,
  id: string,
  image: [string, number],
  size: Size,
  method: 'lanczos' | 'bilinear' = 'lanczos',
): [string, number] {
  graph[id] = {
    class_type: 'ImageScale',
    inputs: {
      image,
      upscale_method: method,
      width: size.width,
      height: size.height,
      crop: 'disabled',
    },
  }
  return [id, 0]
}

/** Red channel of a white-on-black mask image, as a MASK. */
function maskFromImage(graph: ApiGraph, id: string, image: [string, number]): [string, number] {
  graph[id] = { class_type: 'ImageToMask', inputs: { image, channel: 'red' } }
  return [id, 0]
}

/** Expands a mask so the sampler covers the antialiased brush edge. */
function growMask(
  graph: ApiGraph,
  id: string,
  mask: [string, number],
  expand: number,
): [string, number] {
  graph[id] = {
    class_type: 'GrowMask',
    inputs: { mask, expand, tapered_corners: true },
  }
  return [id, 0]
}

/**
 * Encodes the reference at the sampler's size and restricts the denoise to the
 * mask. Outside it the sampler blends back the encoded reference instead of the
 * core encoder's zeros, which is what keeps the frame from turning flat.
 */
function encodeMasked(
  graph: ApiGraph,
  anchors: QwenAnchors,
  image: [string, number],
  mask: [string, number],
): [string, number] {
  const encoded = injected('encoded_latent')
  const masked = injected('masked_latent')
  graph[encoded] = {
    class_type: 'VAEEncode',
    inputs: { pixels: image, vae: [anchors.vae, 0] },
  }
  graph[masked] = {
    class_type: 'SetLatentNoiseMask',
    inputs: { samples: [encoded, 0], mask },
  }
  return [masked, 0]
}

export function buildQwenPrompt(source: ApiGraph, options: QwenBuildOptions): BuiltQwenPrompt {
  const { prompt, params, references, mask, sourceSize } = options
  const graph = structuredClone(source)
  const anchors = resolveQwenAnchors(graph)

  const encode = graph[anchors.encode]!
  encode.inputs.prompt = prompt
  encode.inputs.resolution = params.resolution

  // A null seed means "surprise me"; resolving it here keeps every run from
  // reusing the workflow's fixed seed.
  graph[anchors.seed]!.inputs[anchors.seedInput] = params.seed ?? randomSeed()

  if (options.filenamePrefix) {
    graph[anchors.output]!.inputs.filename_prefix = options.filenamePrefix
  }

  // The autogrow inputs are flat keys (`images.image_1`), so the previous
  // graph's slots have to be cleared before the new ones are added — otherwise
  // a removed reference keeps its loader and ComfyUI validates it.
  for (const key of Object.keys(encode.inputs)) {
    if (key.startsWith('images.')) delete encode.inputs[key]
  }

  // Text-to-image draws from the prompt alone, so a wired picture is ignored
  // rather than smuggled in as a reference it did not ask for.
  const accepted = params.mode === 'text' ? [] : references.slice(0, QWEN_MAX_IMAGES)
  const loaders: { media: UploadedMedia; source: [string, number] }[] = []
  for (const [index, media] of accepted.entries()) {
    const built = loadMedia(media, referenceNodeId(index))
    Object.assign(graph, built.nodes)
    loaders.push({ media, source: built.source })
  }

  let firstImage: [string, number] | null = null

  if (params.mode === 'text') {
    // Nothing to attach: the sampler keeps the encoder's empty latent, which is
    // the only latent the workflow ever gives it for a full-frame run. A chosen
    // aspect only resizes that zero latent onto the frame — its 64 channels come
    // from the encoder, so no stock empty-latent node can stand in for it.
    const frame = textImageSize(params.resolution, params.aspect)
    if (frame) {
      const latent = injected('text_latent')
      graph[latent] = {
        class_type: 'LatentUpscale',
        inputs: {
          samples: [anchors.encode, 2],
          upscale_method: 'nearest-exact',
          // `LatentUpscale` reads its size on the 8px grid the core latents use,
          // but this VAE compresses 16 pixels into one cell: halving the frame
          // makes the latent decode back to the requested size instead of 2× it.
          width: frame.width / 2,
          height: frame.height / 2,
          crop: 'disabled',
        },
      }
      graph[anchors.sampler]!.inputs.latent_image = [latent, 0]
    }
    firstImage = null
  } else if (params.mode === 'outpaint') {
    const own = loaders[0]?.source
    if (!own) throw new Error('Outpainting needs a source picture.')

    const left = outpaintPadPixels(sourceSize?.width ?? 0, params.pad.left)
    const top = outpaintPadPixels(sourceSize?.height ?? 0, params.pad.top)
    const right = outpaintPadPixels(sourceSize?.width ?? 0, params.pad.right)
    const bottom = outpaintPadPixels(sourceSize?.height ?? 0, params.pad.bottom)

    const pad = injected('pad')
    graph[pad] = {
      class_type: 'ImagePadForOutpaint',
      inputs: { image: own, left, top, right, bottom, feathering: OUTPAINT_FEATHER },
    }

    const padded: [string, number] = [pad, 0]
    const padMask: [string, number] = [pad, 1]
    const paddedSize = sourceSize ? outpaintSize(sourceSize, params.pad) : null
    const working = paddedSize ? qwenWorkingSize(paddedSize, params.resolution) : null
    const scaled = Boolean(
      paddedSize &&
        working &&
        (working.width !== paddedSize.width || working.height !== paddedSize.height),
    )

    let reference = padded
    let latentMask = padMask
    if (scaled && working) {
      reference = scaleImage(graph, injected('padded_scaled'), padded, working)
      const maskImage = injected('pad_mask_image')
      graph[maskImage] = { class_type: 'MaskToImage', inputs: { mask: padMask } }
      const scaledMaskImage = scaleImage(
        graph,
        injected('pad_mask_scaled_image'),
        [maskImage, 0],
        working,
        'bilinear',
      )
      latentMask = maskFromImage(graph, injected('pad_mask_scaled'), scaledMaskImage)
    }

    graph[anchors.sampler]!.inputs.latent_image = encodeMasked(graph, anchors, reference, latentMask)
    firstImage = reference

    let decoded: [string, number] = [anchors.decode, 0]
    if (scaled && paddedSize) {
      decoded = scaleImage(graph, injected('decoded_padded'), decoded, paddedSize)
    }

    if (sourceSize && paddedSize) {
      // The border was denoised; the original interior is pasted back on top of
      // it, so only the extension is new. The inverted pad mask fades the seam.
      const inverted = injected('inverted_pad_mask')
      graph[inverted] = { class_type: 'InvertMask', inputs: { mask: padMask } }
      const interior = injected('interior_mask')
      graph[interior] = {
        class_type: 'CropMask',
        inputs: {
          mask: [inverted, 0],
          x: left,
          y: top,
          width: sourceSize.width,
          height: sourceSize.height,
        },
      }
      const restored = injected('restored')
      graph[restored] = {
        class_type: 'ImageCompositeMasked',
        inputs: {
          destination: decoded,
          source: own,
          x: left,
          y: top,
          resize_source: false,
          mask: [interior, 0],
        },
      }
      graph[anchors.output]!.inputs.images = [restored, 0]
    }
  } else if (params.mode === 'remove' || params.mode === 'inpaint') {
    const own = loaders[0]?.source
    if (!own) throw new Error('A masked workflow needs a source picture.')
    if (!mask) throw new Error('Paint a mask before running this workflow.')

    const maskLoad = loadMedia(mask, injected('mask_image'))
    Object.assign(graph, maskLoad.nodes)
    const nativeMask = maskFromImage(graph, injected('mask_native'), maskLoad.source)

    let overlayMask = nativeMask
    if (params.mode === 'remove') {
      // The green marker has to be solid and strictly inside the repaint: a
      // soft, partly green rim is exactly what the model leaves behind.
      const solid = injected('mask_solid')
      graph[solid] = {
        class_type: 'ThresholdMask',
        inputs: { mask: nativeMask, value: 0.5 },
      }
      overlayMask = [solid, 0]
    }

    let reference = own
    if (params.mode === 'remove') {
      const size = injected('source_size')
      const green = injected('green')
      const composite = injected('green_over')
      graph[size] = { class_type: 'GetImageSize', inputs: { image: own } }
      // 0x00ff00, the colour the remove prompt asks the model to take away.
      graph[green] = {
        class_type: 'EmptyImage',
        inputs: { width: [size, 0], height: [size, 1], batch_size: 1, color: 0x00ff00 },
      }
      graph[composite] = {
        class_type: 'ImageCompositeMasked',
        inputs: {
          destination: own,
          source: [green, 0],
          x: 0,
          y: 0,
          resize_source: true,
          mask: overlayMask,
        },
      }
      reference = [composite, 0]
    }

    const working = sourceSize ? qwenWorkingSize(sourceSize, params.resolution) : null
    const scaled = Boolean(
      sourceSize &&
        working &&
        (working.width !== sourceSize.width || working.height !== sourceSize.height),
    )

    let latentBase = nativeMask
    if (scaled && working) {
      reference = scaleImage(graph, injected('source_scaled'), reference, working)
      const scaledMaskImage = scaleImage(
        graph,
        injected('mask_scaled_image'),
        maskLoad.source,
        working,
        'bilinear',
      )
      latentBase = maskFromImage(graph, injected('mask_scaled'), scaledMaskImage)
    }

    const latentMask = growMask(graph, injected('mask_grown'), latentBase, MASK_GROW)

    graph[anchors.sampler]!.inputs.latent_image = encodeMasked(graph, anchors, reference, latentMask)
    firstImage = reference

    let decoded: [string, number] = [anchors.decode, 0]
    if (scaled && sourceSize) {
      decoded = scaleImage(graph, injected('decoded_source'), decoded, sourceSize)
    }
    const restored = injected('restored')
    graph[restored] = {
      class_type: 'ImageCompositeMasked',
      inputs: {
        destination: own,
        source: decoded,
        x: 0,
        y: 0,
        resize_source: false,
        mask: nativeMask,
      },
    }
    graph[anchors.output]!.inputs.images = [restored, 0]
  } else {
    firstImage = loaders[0]?.source ?? null
  }

  if (firstImage) encode.inputs['images.image_1'] = firstImage
  for (const [index, loader] of loaders.entries()) {
    // The first loader is already wired by the mode branch above.
    if (index === 0) continue
    encode.inputs[`images.image_${index + 1}`] = loader.source
  }

  const pruned = pruneUnreachable(graph, anchors.output)
  return { graph: pruned, anchors, nodeCount: Object.keys(pruned).length }
}
