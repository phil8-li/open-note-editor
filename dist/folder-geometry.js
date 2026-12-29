// src/folder-geometry.ts
var folderGeometry = {
  desktop: { width: 144, height: 112, pocketHeight: 80, pocketRadius: 30, perspective: 400, sheetWidth: 96, sheetHeight: 76, sheetRadius: 18 },
  phone: { width: 120, height: 94, pocketHeight: 67, pocketRadius: 26, perspective: 334, sheetWidth: 80, sheetHeight: 64, sheetRadius: 16 }
};
var folderMotion = { hinge: 240, lift: 240, close: 180, flight: 320, receipt: 150, reveal: 250 };
function folderLipY({ height, pocketHeight, perspective }, degrees = -33.75) {
  const angle = degrees * Math.PI / 180;
  const z = -pocketHeight * Math.sin(angle);
  return height / 2 + (height / 2 - pocketHeight * Math.cos(angle)) / (1 - z / perspective);
}
function flightProgress(elapsed) {
  if (elapsed <= 0 || elapsed >= 1) return Math.max(0, Math.min(1, elapsed));
  let low = 0, high = 1;
  for (let i = 0; i < 24; i++) {
    const t = (low + high) / 2;
    const x = 3 * (1 - t) ** 2 * t * 0.22 + 3 * (1 - t) * t * t * 0.36 + t ** 3;
    if (x < elapsed) low = t;
    else high = t;
  }
  return 1 - (1 - high) ** 3;
}
function folderFlightFrame({ progress: p, source, target, lipY, dock }) {
  const geometry = target.width <= 120 ? folderGeometry.phone : folderGeometry.desktop;
  const scale = target.height / geometry.height;
  const fit = Math.min(geometry.sheetWidth * target.width / geometry.width / source.width, geometry.sheetHeight * scale / source.height);
  const width = fit * source.width, height = fit * source.height;
  const x = target.x + (target.width - width) / 2;
  if (p < 0.6) {
    const q = p / 0.6, wave = Math.sin(Math.PI * q);
    return {
      x: source.x + (x - source.x) * q,
      y: source.y + (target.y + lipY - height - source.y) * q - Math.min(32, 0.24 * target.height) * wave,
      width: source.width + (width - source.width) * q,
      height: source.height + (height - source.height) * q,
      degrees: -3 * wave
    };
  }
  dock ??= { progress: p, lipY };
  const from = dock.lipY - height, to = (folderLipY(geometry) * scale + target.height) / 2;
  const weight = p >= 1 ? 1 : ((p - dock.progress) / (1 - dock.progress)) ** 2;
  return { x, y: target.y + from + (to - from) * weight, width, height, degrees: 0, dock };
}
export {
  flightProgress,
  folderFlightFrame,
  folderGeometry,
  folderLipY,
  folderMotion
};
