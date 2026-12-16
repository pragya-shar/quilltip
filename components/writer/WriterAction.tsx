'use client'

import { lazyPart } from '@/system/lazyPart'

/**
 * The header's one action: Edit profile for the writer, Follow for everyone
 * else. Neither can show before it is known who reads, so their code loads
 * after the page and its first load carries none of it. The header holds
 * the space (`.qt-writer__action`).
 */
export const WriterAction = lazyPart(() =>
  import('./WriterActionButtons').then((module) => module.WriterActionButtons)
).Part
