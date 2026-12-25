import chip from "./stickers/chip.png"
import code from "./stickers/code.png"
import fan from "./stickers/fan.png"
import k180 from "./stickers/k180.png"
import layers from "./stickers/layers.png"
import pty from "./stickers/pty.png"
import wordmark from "./stickers/wordmark.png"
import "./stickers.css"

/** A cutout sticker centered at `left`/`top` (percent of the panel); `width` is a share of the panel's inline size. */
type Sticker = {
  src: string
  left: number
  top: number
  width: number
  angle: number
}

// PMT ISSUE [261225]: place the cropped sticker pack on the new-session welcome panel as the arch the user drew,
// leaving the wordmark and prompt open in the middle.
const STICKERS: readonly Sticker[] = [
  { src: pty, left: 10.5, top: 43, width: 8.6, angle: -22 },
  { src: layers, left: 21, top: 25, width: 9.6, angle: -12 },
  { src: chip, left: 33, top: 14, width: 9.6, angle: -6 },
  { src: wordmark, left: 50, top: 10.5, width: 17, angle: 0 },
  { src: k180, left: 67, top: 14, width: 10.4, angle: 6 },
  { src: code, left: 79, top: 25, width: 10, angle: 12 },
  { src: fan, left: 89.5, top: 43, width: 8.8, angle: 22 },
]

// PMT ISSUE [261225]: the welcome backdrop layer for the sticker arch; it is decorative only, so it stays out of
// hit testing and the accessibility tree.
export function NewSessionStickers() {
  return (
    // PMT ISSUE [261225]: paint behind the welcome grid in DOM order, clipped by the panel itself.
    <div data-component="new-session-stickers" aria-hidden="true">
      {STICKERS.map((sticker) => (
        <img
          src={sticker.src}
          alt=""
          draggable={false}
          style={{
            left: `${sticker.left}%`,
            top: `${sticker.top}%`,
            width: `min(${sticker.width}cqw, 20vh)`,
            transform: `translate(-50%, -50%) rotate(${sticker.angle}deg)`,
          }}
        />
      ))}
    </div>
  )
}
