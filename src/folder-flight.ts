import { flightProgress, folderFlightFrame, type FolderDock } from "./folder-geometry.js"

/** Only the visual copy crosses layers. Keep the source's slot in the grid even if the move fails. */
export function flyCard(card: HTMLElement, folder: HTMLElement, duration: number, arrive: () => void) {
  const doc = card.ownerDocument
  const art = folder.querySelector<HTMLElement>(".ods-folder-art")!
  const stage = art.querySelector<HTMLElement>(".ods-folder-stage")!
  const flap = stage.querySelector<HTMLElement>(".ods-folder-flap")!
  const pocket = stage.querySelector<HTMLElement>(".ods-folder-incoming")!
  const source = card.getBoundingClientRect()
  const copy = card.cloneNode(true) as HTMLElement
  copy.inert = true
  copy.draggable = false
  copy.setAttribute("aria-hidden", "true")
  copy.dataset.slot = "note-flight"
  delete copy.dataset.moving
  copy.removeAttribute("id")
  for (const child of copy.querySelectorAll("[id]")) child.removeAttribute("id")
  copy.style.width = `${source.width}px`
  copy.style.height = `${source.height}px`
  doc.body.append(copy)
  const start = performance.now()
  let dock: FolderDock | undefined, animation: number
  const step = (time: number) => {
    const target = art.getBoundingClientRect()
    if (!target.width || !source.width || !source.height || time >= start + duration) {
      copy.remove()
      arrive()
      return
    }
    const frame = folderFlightFrame({ source, target, progress: flightProgress((time - start) / duration),
      lipY: flap.getBoundingClientRect().top - target.top, dock })
    let { x, y } = frame
    let scale = frame.width / source.width
    if (frame.dock) {
      // The doubled stage automatically follows a scrolling destination after docking.
      if (!dock) pocket.append(copy)
      dock = frame.dock
      const ratio = stage.offsetWidth / target.width
      x = (x - target.x) * ratio
      y = (y - target.y) * stage.offsetHeight / target.height
      scale *= ratio
    }
    const tx = x + (scale - 1) * source.width / 2
    const ty = y + (scale - 1) * source.height / 2
    copy.style.transform = `translate(${tx}px, ${ty}px) scale(${scale}) rotate(${frame.degrees}deg)`
    animation = requestAnimationFrame(step)
  }
  step(start)
  return () => {
    cancelAnimationFrame(animation)
    copy.remove()
  }
}
