// src/folder-flight.ts
import { flightProgress, folderFlightFrame } from "./folder-geometry.js";
function flyCard(card, folder, duration, arrive) {
  const doc = card.ownerDocument;
  const art = folder.querySelector(".ods-folder-art");
  const stage = art.querySelector(".ods-folder-stage");
  const flap = stage.querySelector(".ods-folder-flap");
  const pocket = stage.querySelector(".ods-folder-incoming");
  const source = card.getBoundingClientRect();
  const copy = card.cloneNode(true);
  copy.inert = true;
  copy.draggable = false;
  copy.setAttribute("aria-hidden", "true");
  copy.dataset.slot = "note-flight";
  delete copy.dataset.moving;
  copy.removeAttribute("id");
  for (const child of copy.querySelectorAll("[id]")) child.removeAttribute("id");
  copy.style.width = `${source.width}px`;
  copy.style.height = `${source.height}px`;
  doc.body.append(copy);
  const start = performance.now();
  let dock, animation;
  const step = (time) => {
    const target = art.getBoundingClientRect();
    if (!target.width || !source.width || !source.height || time >= start + duration) {
      copy.remove();
      arrive();
      return;
    }
    const frame = folderFlightFrame({
      source,
      target,
      progress: flightProgress((time - start) / duration),
      lipY: flap.getBoundingClientRect().top - target.top,
      dock
    });
    let { x, y } = frame;
    let scale = frame.width / source.width;
    if (frame.dock) {
      if (!dock) pocket.append(copy);
      dock = frame.dock;
      const ratio = stage.offsetWidth / target.width;
      x = (x - target.x) * ratio;
      y = (y - target.y) * stage.offsetHeight / target.height;
      scale *= ratio;
    }
    const tx = x + (scale - 1) * source.width / 2;
    const ty = y + (scale - 1) * source.height / 2;
    copy.style.transform = `translate(${tx}px, ${ty}px) scale(${scale}) rotate(${frame.degrees}deg)`;
    animation = requestAnimationFrame(step);
  };
  step(start);
  return () => {
    cancelAnimationFrame(animation);
    copy.remove();
  };
}
export {
  flyCard
};
