import { decodePng, encodePng } from './png.ts'
import type { PngImage } from './png.ts'
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

// The maskable-icon generator (phase 3, Task 3.4, spec §8.5). A maskable icon
// is cropped to a circle by the launcher, so its content must sit inside the
// safe circle — the central 80% diameter, i.e. within 40% of the size from
// the image center. The existing icons' content reaches farther out (measured
// 2027-01-02: ~277 px from the center at 512 px, against a safe radius of
// 204.8 px), so the content is scaled about the image center by
// safeRadius / maxContentCornerDistance (≈ 0.74 at 512) onto the brand
// background — which the sources already use: every corner pixel is exactly
// rgb(243,238,217) = #f3eed9, so the scaled icon's background is seamless.
// Nearest-neighbor resampling is acceptable for these flat-color logos.
//
// Run directly, it regenerates all four files in client/icons/ from the
// read-only public/ sources:
//
//   node client/scripts/maskable-icons.ts
//
// The two `any` variants are straight copies; the two maskable variants are
// generated. The outputs are committed.

const CLIENT = dirname(import.meta.dirname)
const REPO = dirname(CLIENT)
const PUBLIC = join(REPO, 'public')
const ICONS = join(CLIENT, 'icons')

// The safe circle's radius as a fraction of the icon size: the central 80%
// diameter (phase-3 plan, spec §8.5).
const SAFE_FRACTION = 0.4

const channelsOf = (image: PngImage): number => (image.colorType === 2 ? 3 : 4)

// The content bounding box against the background color, in pixel indices,
// or null when every pixel is the background.
const contentBoundsOf = (
  image: PngImage,
  background: Uint8Array,
): { minX: number; minY: number; maxX: number; maxY: number } | null => {
  const channels = channelsOf(image)
  let minX = image.width
  let minY = image.height
  let maxX = -1
  let maxY = -1
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      const at = (y * image.width + x) * channels
      let differs = false
      for (let c = 0; c < channels; c++) {
        if (image.pixels[at + c] !== background[c]) {
          differs = true
          break
        }
      }
      if (!differs) continue
      if (x < minX) minX = x
      if (x > maxX) maxX = x
      if (y < minY) minY = y
      if (y > maxY) maxY = y
    }
  }
  return maxX < 0 ? null : { minX, minY, maxX, maxY }
}

// The scale that brings the source's content inside the safe circle of a
// size×size icon: safeRadius / maxDist, where maxDist is the distance from
// the image center to the farthest corner of the content bounding box.
// Continuous coordinates throughout: pixel (x, y) covers [x, x+1)² and the
// image center is (width/2, height/2).
export const maskableScaleOf = (source: PngImage, size: number): number => {
  const background = source.pixels.slice(0, channelsOf(source))
  const bounds = contentBoundsOf(source, background)
  if (bounds === null) {
    throw new Error(
      'the source icon has no content: every pixel is the background color',
    )
  }
  const cx = source.width / 2
  const cy = source.height / 2
  let maxDist = 0
  for (const [x, y] of [
    [bounds.minX, bounds.minY],
    [bounds.maxX + 1, bounds.minY],
    [bounds.minX, bounds.maxY + 1],
    [bounds.maxX + 1, bounds.maxY + 1],
  ]) {
    maxDist = Math.max(maxDist, Math.hypot((x ?? 0) - cx, (y ?? 0) - cy))
  }
  return (SAFE_FRACTION * size) / maxDist
}

// The maskable variant of a decoded source icon at the given size: the
// content resampled (nearest-neighbor) about the image center by the scale
// above, onto a canvas filled with the source's own corner color — for the
// brand icons exactly #f3eed9, so the background is seamless.
export const generateMaskable = (source: PngImage, size: number): PngImage => {
  const channels = channelsOf(source)
  const background = source.pixels.slice(0, channels)
  const scale = maskableScaleOf(source, size)
  const pixels = new Uint8Array(size * size * channels)
  for (let i = 0; i < size * size; i++) {
    pixels.set(background, i * channels)
  }
  const cx = source.width / 2
  const cy = source.height / 2
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // The destination pixel's center, mapped back into the source.
      const sx = Math.floor(cx + (x + 0.5 - size / 2) / scale)
      const sy = Math.floor(cy + (y + 0.5 - size / 2) / scale)
      if (sx < 0 || sy < 0 || sx >= source.width || sy >= source.height) {
        continue // outside the source: the canvas background stays
      }
      pixels.set(
        source.pixels.subarray(
          (sy * source.width + sx) * channels,
          (sy * source.width + sx + 1) * channels,
        ),
        (y * size + x) * channels,
      )
    }
  }
  return {
    width: size,
    height: size,
    bitDepth: 8,
    colorType: source.colorType,
    interlace: 0,
    pixels,
  }
}

const main = async (): Promise<void> => {
  await mkdir(ICONS, { recursive: true })
  for (const size of [192, 512]) {
    const source = join(PUBLIC, `android-chrome-${size}x${size}.png`)
    // The `any` variant: a straight copy of the public/ source.
    await copyFile(source, join(ICONS, `icon-${size}.png`))
    // The maskable variant: the content scaled into the safe circle.
    const image = decodePng(await readFile(source))
    const scale = maskableScaleOf(image, size)
    await writeFile(
      join(ICONS, `icon-maskable-${size}.png`),
      encodePng(generateMaskable(image, size)),
    )
    console.log(
      `client/icons/icon-maskable-${size}.png written (content scale ${scale.toFixed(4)})`,
    )
  }
}

if (import.meta.main) await main()
