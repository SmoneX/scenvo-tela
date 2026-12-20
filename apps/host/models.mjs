/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Model catalog and local inspection.
 *
 * The catalog is a compatibility reference (packs and source metadata only,
 * sizes are informational). This Host module never downloads weights and the
 * open-source edition has no downloader at all: it only lists, checks and
 * removes files under modelsDir.
 */

import fsp from 'node:fs/promises'
import path from 'node:path'

export const MODEL_FOLDERS = [
  'diffusion_models',
  'text_encoders',
  'vae',
  'loras',
  'vae_approx',
  'refmods',
  'plato_keys',
  'model_patches',
]

export const CATALOG_PACKS = {
  minimal: {
    label: '极简包（6–16GB 显存）',
    summary: 'INT4 DiT + 4bit 文本编码器 + 视频/音频 VAE，够跑 Ref2VA 视频与 I2V',
    ids: ['dit-ref2va-int4', 'text-qwen3vl-32b-int4', 'vae-video-int8-convrot', 'vae-audio-fp32'],
  },
  standard: {
    label: '标准包（16–24GB 显存）',
    summary: '在极简包上补 FL2VA、H3-Image 静图 DiT 与 2D 图像 VAE',
    ids: [
      'dit-ref2va-int4',
      'dit-fl2va-int4',
      'dit-image-int4',
      'text-qwen3vl-32b-int4',
      'vae-video-int8-convrot',
      'vae-audio-fp32',
      'vae-image-ostris-fp16',
    ],
  },
  nvfp4: {
    label: 'Blackwell NVFP4 包（48GB+ 显存）',
    summary: 'NVFP4 DiT + NVFP4-AWQ 文本编码器，sm_120/sm_121 专用',
    requiresArch: ['sm_120', 'sm_121'],
    ids: [
      'dit-ref2va-nvfp4',
      'dit-fl2va-nvfp4',
      'dit-image-nvfp4',
      'text-qwen3vl-32b-nvfp4-awq',
      'vae-video-int8-convrot',
      'vae-audio-fp32',
      'vae-image-ostris-fp16',
    ],
  },
}

export const CATALOG = [
  {
    id: 'dit-ref2va-int4',
    role: 'diffusion',
    label: 'DiT Ref2VA INT4（11.77 GB）',
    repo: 'sfumato-ai/MiniMax-H3-INT4',
    file: 'dit/minimax-h3-ref2va-int4.safetensors',
    name: 'minimax-h3-ref2va-int4.safetensors',
    target: 'diffusion_models',
    sizeBytes: 12640000000,
    license: 'MiniMax-H3 Community License',
  },
  {
    id: 'dit-fl2va-int4',
    role: 'diffusion',
    label: 'DiT FL2VA INT4（11.78 GB）',
    repo: 'sfumato-ai/MiniMax-H3-INT4',
    file: 'dit/minimax-h3-fl2va-int4.safetensors',
    name: 'minimax-h3-fl2va-int4.safetensors',
    target: 'diffusion_models',
    sizeBytes: 12640000000,
    license: 'MiniMax-H3 Community License',
  },
  {
    id: 'dit-image-int4',
    role: 'diffusion',
    label: 'DiT H3-Image INT4（11.79 GB）',
    repo: 'sfumato-ai/MiniMax-H3-INT4',
    file: 'dit/minimax-h3-image-int4.safetensors',
    name: 'minimax-h3-image-int4.safetensors',
    target: 'diffusion_models',
    sizeBytes: 12660000000,
    license: 'MiniMax-H3 Community License',
  },
  {
    id: 'dit-ref2va-nvfp4',
    role: 'diffusion',
    label: 'DiT Ref2VA NVFP4（12.83 GB）',
    repo: 'sfumato-ai/MiniMax-H3-NVFP4',
    file: 'dit/minimax-h3-ref2va-nvfp4.safetensors',
    name: 'minimax-h3-ref2va-nvfp4.safetensors',
    target: 'diffusion_models',
    sizeBytes: 13780000000,
    license: 'MiniMax-H3 Community License',
  },
  {
    id: 'dit-fl2va-nvfp4',
    role: 'diffusion',
    label: 'DiT FL2VA NVFP4（12.83 GB）',
    repo: 'sfumato-ai/MiniMax-H3-NVFP4',
    file: 'dit/minimax-h3-fl2va-nvfp4.safetensors',
    name: 'minimax-h3-fl2va-nvfp4.safetensors',
    target: 'diffusion_models',
    sizeBytes: 13780000000,
    license: 'MiniMax-H3 Community License',
  },
  {
    id: 'dit-image-nvfp4',
    role: 'diffusion',
    label: 'DiT H3-Image NVFP4（12.83 GB）',
    repo: 'sfumato-ai/MiniMax-H3-NVFP4',
    file: 'dit/minimax-h3-image-nvfp4.safetensors',
    name: 'minimax-h3-image-nvfp4.safetensors',
    target: 'diffusion_models',
    sizeBytes: 13780000000,
    license: 'MiniMax-H3 Community License',
  },
  {
    id: 'text-qwen3vl-32b-int4',
    role: 'text',
    label: 'Qwen3-VL 32B 文本编码器 W4A8（14.73 GB）',
    repo: 'sfumato-ai/MiniMax-H3-INT4',
    file: 'text_encoders/qwen3vl_32b_minimax_h3_int4.safetensors',
    name: 'qwen3vl_32b_minimax_h3_int4.safetensors',
    target: 'text_encoders',
    sizeBytes: 15820000000,
    license: 'Qwen License',
  },
  {
    id: 'text-qwen3vl-32b-nvfp4-awq',
    role: 'text',
    label: 'Qwen3-VL 32B 文本编码器 NVFP4-AWQ（15.69 GB）',
    repo: 'Comfy-Org/MiniMax-H3',
    file: 'text_encoders/qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors',
    name: 'qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors',
    target: 'text_encoders',
    sizeBytes: 16850000000,
    license: 'Qwen License',
  },
  {
    id: 'vae-video-int8-convrot',
    role: 'vae',
    label: '视频 VAE INT8 convrot（2.81 GB）',
    repo: 'Comfy-Org/MiniMax-H3',
    file: 'vae/minimax_h3_video_vae_int8_convrot.safetensors',
    name: 'minimax_h3_video_vae_int8_convrot.safetensors',
    target: 'vae',
    sizeBytes: 3020000000,
    license: 'MiniMax-H3 Community License',
  },
  {
    id: 'vae-audio-fp32',
    role: 'vae',
    label: '音频 VAE FP32（0.61 GB）',
    repo: 'Comfy-Org/MiniMax-H3',
    file: 'vae/minimax_h3_audio_vae_fp32.safetensors',
    name: 'minimax_h3_audio_vae_fp32.safetensors',
    target: 'vae',
    sizeBytes: 649000000,
    license: 'MiniMax-H3 Community License',
  },
  {
    id: 'vae-image-ostris-fp16',
    role: 'vae',
    label: '2D 图像 VAE（ostris，1.11 GB）',
    repo: 'ostris/ostris_h3_image_vae',
    file: 'ostris_h3_image_vae_fp16.safetensors',
    name: 'ostris_h3_image_vae_fp16.safetensors',
    target: 'vae',
    sizeBytes: 1190000000,
    license: 'MiniMax-H3 Community License',
  },
  {
    id: 'lora-anyflow2-ref2va',
    role: 'lora',
    label: 'AnyFlow 2.0 Ref2VA 4 步加速 LoRA（2.78 GB，Apache-2.0）',
    repo: 'sfumato-ai/AnyFlow2-H3-safetensors',
    file: 'anyflow2_h3_ref2va_33b_4step_bf16.safetensors',
    name: 'anyflow2_h3_ref2va_33b_4step_bf16.safetensors',
    target: 'loras',
    sizeBytes: 2781163424,
    license: 'Apache-2.0',
  },
  {
    id: 'vae-taeh3-preview',
    role: 'vae',
    label: 'TAEH3 实时预览解码器（约 9.9 MB，可选）',
    repo: 'sfumato-ai/TAEH3',
    file: 'taeh3_decoder_int8.safetensors',
    name: 'taeh3_decoder_int8.safetensors',
    target: 'vae_approx',
    sizeBytes: 9900000,
    license: '见仓库',
  },
]

export const CATALOG_BY_ID = new Map(CATALOG.map((m) => [m.id, m]))

export function catalog() {
  return { packs: CATALOG_PACKS, models: CATALOG, folders: MODEL_FOLDERS }
}

function safeJoinModelsDir(modelsDir, folder, name) {
  if (!MODEL_FOLDERS.includes(folder)) throw new Error(`不允许的模型子目录: ${folder}`)
  if (!/^[A-Za-z0-9._\- ]+$/.test(name) || name.includes('..')) throw new Error(`非法文件名: ${name}`)
  const root = path.resolve(modelsDir)
  const dest = path.resolve(root, folder, name)
  if (!dest.startsWith(root + path.sep)) throw new Error('路径越界')
  return dest
}

export function modelPath(cfg, entry) {
  return safeJoinModelsDir(cfg.modelsDir, entry.target, entry.name)
}

export async function listInstalled(cfg) {
  const out = []
  let freeBytes = null
  try {
    const stats = await fsp.statfs(cfg.modelsDir)
    freeBytes = Number(stats.bavail) * Number(stats.bsize)
  } catch {
    /* modelsDir may not exist yet */
  }
  for (const folder of MODEL_FOLDERS) {
    const dir = path.join(cfg.modelsDir, folder)
    let names = []
    try {
      names = await fsp.readdir(dir)
    } catch {
      continue
    }
    for (const name of names) {
      if (!/\.safetensors$/i.test(name)) continue
      try {
        const stat = await fsp.stat(path.join(dir, name))
        if (!stat.isFile()) continue
        const known = CATALOG.find((m) => m.target === folder && m.name === name)
        out.push({
          folder,
          name,
          size: stat.size,
          mtime: stat.mtimeMs,
          modelId: known?.id ?? null,
          label: known?.label ?? name,
          license: known?.license ?? null,
        })
      } catch {
        /* raced with a rename; skip */
      }
    }
  }
  out.sort((a, b) => a.folder.localeCompare(b.folder) || a.name.localeCompare(b.name))
  return { installed: out, freeBytes, modelsDir: cfg.modelsDir }
}

export async function removeInstalled(cfg, folder, name) {
  const dest = safeJoinModelsDir(cfg.modelsDir, folder, name)
  await fsp.rm(dest, { force: true })
  await fsp.rm(`${dest}.part`, { force: true })
  return { ok: true }
}

