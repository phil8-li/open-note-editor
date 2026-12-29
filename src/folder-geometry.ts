/** Reference points, before the phone drawing is scaled to fit its container. */
export const folderGeometry = {
  desktop: { width: 144, height: 112, pocketHeight: 80, pocketRadius: 30, perspective: 400, sheetWidth: 96, sheetHeight: 76, sheetRadius: 18 },
  phone: { width: 120, height: 94, pocketHeight: 67, pocketRadius: 26, perspective: 334, sheetWidth: 80, sheetHeight: 64, sheetRadius: 16 },
} as const
export type FolderGeometry = typeof folderGeometry[keyof typeof folderGeometry]

/** Motion durations in milliseconds. */
export const folderMotion = { hinge: 240, lift: 240, close: 180, flight: 320, receipt: 150, reveal: 250 }
export type FolderMotion = Partial<typeof folderMotion>

/** Project a bottom hinge onto the art plane; the perspective origin is its center. */
export function folderLipY({ height, pocketHeight, perspective }: FolderGeometry, degrees = -33.75) {
  const angle = degrees * Math.PI / 180
  const z = -pocketHeight * Math.sin(angle)
  return height / 2 + (height / 2 - pocketHeight * Math.cos(angle)) / (1 - z / perspective)
}

/** Invert the x coordinate of cubic-bezier(.22, 1, .36, 1) for elapsed time 0..1. */
export function flightProgress(elapsed: number) {
  if (elapsed <= 0 || elapsed >= 1) return Math.max(0, Math.min(1, elapsed))
  let low = 0, high = 1
  for (let i = 0; i < 24; i++) {
    const t = (low + high) / 2
    const x = 3 * (1 - t) ** 2 * t * .22 + 3 * (1 - t) * t * t * .36 + t ** 3
    if (x < elapsed) low = t
    else high = t
  }
  return 1 - (1 - high) ** 3
}

type Rect = { x: number; y: number; width: number; height: number }
export type FolderDock = { progress: number; lipY: number }
export type FolderFlight = {
  /** Eased fraction; use flightProgress for linear time. */
  progress: number
  source: Rect
  /** Current viewport rectangle of the artwork, not the label. */
  target: Rect
  /** Current projected lip relative to target.y, in display pixels. */
  lipY: number
  /** Feed the returned sample into the next frame. */
  dock?: FolderDock
}

/** A card in viewport coordinates. The first docked frame meets the moving lip exactly. */
export function folderFlightFrame({ progress: p, source, target, lipY, dock }: FolderFlight) {
  const geometry = target.width <= 120 ? folderGeometry.phone : folderGeometry.desktop
  const scale = target.height / geometry.height
  const fit = Math.min(geometry.sheetWidth * target.width / geometry.width / source.width, geometry.sheetHeight * scale / source.height)
  const width = fit * source.width, height = fit * source.height
  const x = target.x + (target.width - width) / 2
  if (p < .6) {
    const q = p / .6, wave = Math.sin(Math.PI * q)
    return {
      x: source.x + (x - source.x) * q,
      y: source.y + (target.y + lipY - height - source.y) * q - Math.min(32, .24 * target.height) * wave,
      width: source.width + (width - source.width) * q,
      height: source.height + (height - source.height) * q,
      degrees: -3 * wave,
    }
  }
  dock ??= { progress: p, lipY }
  const from = dock.lipY - height, to = (folderLipY(geometry) * scale + target.height) / 2
  const weight = p >= 1 ? 1 : ((p - dock.progress) / (1 - dock.progress)) ** 2
  return { x, y: target.y + from + (to - from) * weight, width, height, degrees: 0, dock }
}
