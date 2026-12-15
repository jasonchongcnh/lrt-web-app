// Bound the scaled image to its viewport, centering any axis that still fits.
export function clampImageTransform(transform, viewport, image) {
  const scale = Number.isFinite(transform.scale) ? Math.min(5, Math.max(1, transform.scale)) : 1;
  const limit = (imageSize, viewportSize) => Math.max(0, (imageSize * scale - viewportSize) / 2);
  const bound = (value, maximum) => maximum === 0 ? 0 : Number.isFinite(value) ? Math.min(maximum, Math.max(-maximum, value)) : 0;
  return {
    scale,
    x: scale === 1 ? 0 : bound(transform.x, limit(image.width, viewport.width)),
    y: scale === 1 ? 0 : bound(transform.y, limit(image.height, viewport.height)),
  };
}
