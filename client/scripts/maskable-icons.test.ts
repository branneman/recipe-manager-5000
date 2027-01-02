import { generateMaskable, maskableScaleOf } from './maskable-icons.ts'
import { decodePng } from './png.ts'
import type { PngImage } from './png.ts'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'

// The maskable-icon generator (phase 3, Task 3.4): the existing icons'
// content scaled about the image center into the maskable safe circle — the
// central 80% diameter, so within 40% of the size from the center — onto the
// brand background, which the sources already use (measured 2027-01-02: every
// corner pixel is exactly rgb(243,238,217) = #f3eed9).

const REPO = dirname(dirname(import.meta.dirname))
const PUBLIC = join(REPO, 'public')
const ICONS = join(REPO, 'client', 'icons')

const BACKGROUND = [243, 238, 217]
const SAFE_FRACTION = 0.4

const channelsOf = (image: PngImage): number => (image.colorType === 2 ? 3 : 4)

const pixelAt = (image: PngImage, x: number, y: number): number[] => {
  const channels = channelsOf(image)
  const at = (y * image.width + x) * channels
  return [...image.pixels.slice(at, at + channels)]
}

const isBackground = (pixel: readonly number[]): boolean =>
  pixel.every((channel, i) => channel === BACKGROUND[i])

// The assertions every generated icon must satisfy (brief step 3): dimensions
// correct, every corner pixel exactly the background, every non-background
// pixel inside the safe circle, content non-empty.
const assertMaskable = (image: PngImage, size: number): void => {
  assert.equal(image.width, size, 'width')
  assert.equal(image.height, size, 'height')
  for (const [x, y] of [
    [0, 0],
    [size - 1, 0],
    [0, size - 1],
    [size - 1, size - 1],
  ]) {
    assert.deepEqual(pixelAt(image, x, y), BACKGROUND, `corner ${x},${y}`)
  }
  const safeSquared = (SAFE_FRACTION * size) ** 2
  let content = 0
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const pixel = pixelAt(image, x, y)
      if (isBackground(pixel)) continue
      content += 1
      // Pixel centers against the image center, in continuous coordinates.
      const dx = x + 0.5 - size / 2
      const dy = y + 0.5 - size / 2
      assert.ok(
        dx * dx + dy * dy <= safeSquared,
        `pixel (${x},${y}) = rgb(${pixel.join(',')}) lies outside the safe circle`,
      )
    }
  }
  assert.ok(content > 0, 'the content is non-empty')
}

// A synthetic source: 100×100 RGB on the brand background, content a rect
// centered on the image center, its corner 40 px from the center.
const syntheticSource = (): PngImage => {
  const size = 100
  const pixels = new Uint8Array(size * size * 3)
  for (let i = 0; i < size * size; i++) {
    pixels.set(BACKGROUND, i * 3)
  }
  for (let y = 30; y < 70; y++) {
    for (let x = 30; x < 70; x++) {
      pixels.set([200, 40, 40], (y * size + x) * 3)
    }
  }
  return {
    width: size,
    height: size,
    bitDepth: 8,
    colorType: 2,
    interlace: 0,
    pixels,
  }
}

describe('generateMaskable()', () => {
  it('scales synthetic content about the center into the safe circle', () => {
    const image = generateMaskable(syntheticSource(), 100)
    assertMaskable(image, 100)
    // The content stays centered: its bounding box is centered on the image
    // center (nearest-neighbor rounding allows a pixel of slack).
    let minX = 100
    let minY = 100
    let maxX = -1
    let maxY = -1
    for (let y = 0; y < 100; y++) {
      for (let x = 0; x < 100; x++) {
        if (isBackground(pixelAt(image, x, y))) continue
        minX = Math.min(minX, x)
        minY = Math.min(minY, y)
        maxX = Math.max(maxX, x)
        maxY = Math.max(maxY, y)
      }
    }
    assert.ok(maxX >= 0, 'content exists')
    assert.ok(
      Math.abs((minX + maxX + 1) / 2 - 50) <= 1.5,
      `content horizontally centered, bbox ${minX}..${maxX}`,
    )
    assert.ok(
      Math.abs((minY + maxY + 1) / 2 - 50) <= 1.5,
      `content vertically centered, bbox ${minY}..${maxY}`,
    )
  })

  it('shrinks content that starts outside the safe circle', () => {
    // The worst case for the safe circle: content filling the source except a
    // one-pixel background border, so the content bbox's own corner pixels
    // are content and sit farthest from the center.
    const size = 100
    const source = syntheticSource()
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        if (x === 0 || y === 0 || x === size - 1 || y === size - 1) continue
        source.pixels.set([200, 40, 40], (y * size + x) * 3)
      }
    }
    const image = generateMaskable(source, size)
    assertMaskable(image, size)
  })

  it('refuses a source with no content at all', () => {
    const blank = syntheticSource()
    for (let i = 0; i < blank.pixels.length; i += 3) {
      blank.pixels.set(BACKGROUND, i)
    }
    assert.throws(() => generateMaskable(blank, 100), /no content/)
  })

  it('computes the expected scale on the committed 512 source (measured ≈ 0.74)', async () => {
    const source = decodePng(
      await readFile(join(PUBLIC, 'android-chrome-512x512.png')),
    )
    const scale = maskableScaleOf(source, 512)
    // Measured 2027-01-02: content reaches ~277 px from the center, the safe
    // radius is 0.4*512 = 204.8 px, so the scale is roughly 0.74.
    assert.ok(
      scale > 0.7 && scale < 0.78,
      `expected a scale near 0.74, got ${scale}`,
    )
  })
})

describe('the committed client/icons/ files', () => {
  for (const size of [192, 512]) {
    it(`icon-${size}.png is a straight copy of the public/ source`, async () => {
      const committed = await readFile(join(ICONS, `icon-${size}.png`))
      const source = await readFile(
        join(PUBLIC, `android-chrome-${size}x${size}.png`),
      )
      assert.deepEqual(committed, source)
    })

    it(`icon-maskable-${size}.png keeps every content pixel inside the safe circle`, async () => {
      const image = decodePng(
        await readFile(join(ICONS, `icon-maskable-${size}.png`)),
      )
      assertMaskable(image, size)
    })
  }
})
