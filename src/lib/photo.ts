/** Longest side of an uploaded problem photo, in pixels: enough to see the fault, small enough for a slow connection. */
const MAX_SIDE = 1600

/**
 * A phone photo as a smaller JPEG. Drawing it again also drops what the camera stored in the file,
 * such as the GPS position. Rejects when the browser cannot read the file as a picture.
 */
export async function toJpeg(file: Blob): Promise<File> {
  const img = await createImageBitmap(file)
  const scale = Math.min(1, MAX_SIDE / Math.max(img.width, img.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(img.width * scale))
  canvas.height = Math.max(1, Math.round(img.height * scale))
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('no canvas')
  ctx.fillStyle = '#fff' // JPEG has no transparency
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
  img.close()
  const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/jpeg', 0.85))
  if (!blob) throw new Error('not a picture')
  return new File([blob], 'photo.jpg', { type: 'image/jpeg' })
}
