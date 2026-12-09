#!/usr/bin/env bun

import { downloadModels } from "./embedding-assets"

/**
 * `bun install` hook: the preferred bge model is 110 MB, above git's per-file limit, so a checkout
 * fetches it instead of storing it. A failed download is not an install failure: the committed
 * fallback model keeps the vector channel working, and `resolveEmbedding` drops the missing path.
 * Set `VULKARA_SKIP_EMBEDDING_DOWNLOAD=1` on a network-restricted CI to skip the attempt entirely.
 */
if (process.env.VULKARA_SKIP_EMBEDDING_DOWNLOAD !== "1") await downloadModels()
