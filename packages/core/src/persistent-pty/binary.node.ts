export const available = true

export async function resolveBinary() {
  return process.env.VULKARA_PTY_BIN || "vulkara-pty"
}
