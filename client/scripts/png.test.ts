import { decodePng, encodePng } from './png.ts'
import type { PngImage } from './png.ts'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { deflateSync } from 'node:zlib'

// The zero-dep PNG codec (phase 3, Task 3.4): 8-bit RGB and RGBA,
// non-interlaced only, everything else refused loudly. node:zlib does the
// inflate/deflate; the chunk parsing, the five unfilter types and the CRC32
// are implemented here.

const REPO = dirname(dirname(import.meta.dirname))
const PUBLIC = join(REPO, 'public')

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

// --- test-local PNG construction -------------------------------------------------------
// Written independently of png.ts so the two implementations check each other.
// Anchored to an external value below, not only to each other.

const crc32Of = (bytes: Uint8Array): number => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    table[n] = c >>> 0
  }
  let crc = 0xffffffff
  for (const byte of bytes) {
    crc = (table[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

const ascii = (text: string): Uint8Array =>
  Uint8Array.from(text, (char) => char.charCodeAt(0))

const chunk = (type: string, data: Uint8Array): Uint8Array => {
  const out = new Uint8Array(12 + data.length)
  const view = new DataView(out.buffer)
  view.setUint32(0, data.length)
  out.set(ascii(type), 4)
  out.set(data, 8)
  view.setUint32(8 + data.length, crc32Of(out.subarray(4, 8 + data.length)))
  return out
}

const concat = (parts: readonly Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

// A PNG built by hand, with correct CRCs, so a refusal test reaches the
// refusal it names rather than tripping over a stale CRC.
const pngOf = (options: {
  width: number
  height: number
  bitDepth: number
  colorType: number
  interlace: number
  idat: Uint8Array
}): Uint8Array => {
  const ihdr = new Uint8Array(13)
  const view = new DataView(ihdr.buffer)
  view.setUint32(0, options.width)
  view.setUint32(4, options.height)
  ihdr[8] = options.bitDepth
  ihdr[9] = options.colorType
  ihdr[10] = 0 // compression: deflate
  ihdr[11] = 0 // filter: adaptive
  ihdr[12] = options.interlace
  return concat([
    Uint8Array.from(SIGNATURE),
    chunk('IHDR', ihdr),
    chunk('IDAT', options.idat),
    chunk('IEND', new Uint8Array(0)),
  ])
}

// The five row filters, applied in the ENCODE direction here (the test knows
// the raw rows; png.ts must undo them on decode). bpp is bytes per pixel.
const filterRow = (
  filter: number,
  raw: Uint8Array,
  prior: Uint8Array,
  bpp: number,
): Uint8Array => {
  const out = new Uint8Array(raw.length)
  const paeth = (a: number, b: number, c: number): number => {
    const p = a + b - c
    const pa = Math.abs(p - a)
    const pb = Math.abs(p - b)
    const pc = Math.abs(p - c)
    if (pa <= pb && pa <= pc) return a
    return pb <= pc ? b : c
  }
  for (let i = 0; i < raw.length; i++) {
    const left = i >= bpp ? (raw[i - bpp] ?? 0) : 0
    const up = prior[i] ?? 0
    const upLeft = i >= bpp ? (prior[i - bpp] ?? 0) : 0
    const predictor =
      filter === 0
        ? 0
        : filter === 1
          ? left
          : filter === 2
            ? up
            : filter === 3
              ? Math.floor((left + up) / 2)
              : paeth(left, up, upLeft)
    out[i] = ((raw[i] ?? 0) - predictor) & 0xff
  }
  return out
}

// --- fixtures ---------------------------------------------------------------------------

const rgbImage = (): PngImage => ({
  width: 3,
  height: 2,
  bitDepth: 8,
  colorType: 2,
  interlace: 0,
  pixels: Uint8Array.from([
    243, 238, 217, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15,
  ]),
})

const rgbaImage = (): PngImage => ({
  width: 2,
  height: 2,
  bitDepth: 8,
  colorType: 6,
  interlace: 0,
  pixels: Uint8Array.from([
    243, 238, 217, 255, 1, 2, 3, 128, 4, 5, 6, 0, 7, 8, 9, 255,
  ]),
})

const pixelAt = (image: PngImage, x: number, y: number): number[] => {
  const channels = image.colorType === 2 ? 3 : 4
  const at = (y * image.width + x) * channels
  return [...image.pixels.slice(at, at + channels)]
}

describe('crc32Of() — the test-local reference', () => {
  it('matches the well-known IEND chunk CRC, an external anchor', () => {
    // The CRC of the bytes "IEND" (an empty IEND chunk) is published in every
    // PNG reference: AE 42 60 82.
    assert.equal(crc32Of(ascii('IEND')), 0xae426082)
  })
})

describe('encodePng() + decodePng() round-trip', () => {
  it('round-trips a small synthetic RGB image byte-for-byte', () => {
    const image = rgbImage()
    assert.deepEqual(decodePng(encodePng(image)), image)
  })

  it('round-trips a small synthetic RGBA image byte-for-byte', () => {
    const image = rgbaImage()
    assert.deepEqual(decodePng(encodePng(image)), image)
  })

  it('stamps a correct CRC32 on every chunk it writes', () => {
    const bytes = encodePng(rgbImage())
    assert.deepEqual([...bytes.slice(0, 8)], SIGNATURE)
    let offset = 8
    const seen: string[] = []
    while (offset < bytes.length) {
      const view = new DataView(bytes.buffer, bytes.byteOffset + offset)
      const length = view.getUint32(0)
      const type = String.fromCharCode(...bytes.slice(offset + 4, offset + 8))
      const expected = view.getUint32(8 + length)
      assert.equal(
        crc32Of(bytes.slice(offset + 4, offset + 8 + length)),
        expected,
        `chunk ${type} carries a wrong CRC`,
      )
      seen.push(type)
      offset += 12 + length
    }
    assert.deepEqual(seen, ['IHDR', 'IDAT', 'IEND'])
  })

  it('refuses an image whose pixel buffer does not match its dimensions', () => {
    const image = { ...rgbImage(), pixels: new Uint8Array(4) }
    assert.throws(() => encodePng(image), /pixels/)
  })
})

describe('decodePng()', () => {
  it('decodes the committed 512 source: 512×512, 8-bit RGB, non-interlaced, brand corners', async () => {
    const image = decodePng(
      await readFile(join(PUBLIC, 'android-chrome-512x512.png')),
    )
    assert.equal(image.width, 512)
    assert.equal(image.height, 512)
    assert.equal(image.bitDepth, 8)
    assert.equal(image.colorType, 2)
    assert.equal(image.interlace, 0)
    assert.equal(image.pixels.length, 512 * 512 * 3)
    // Measured 2027-01-02: every corner and edge pixel is exactly the brand
    // background rgb(243,238,217) = #f3eed9.
    for (const [x, y] of [
      [0, 0],
      [511, 0],
      [0, 511],
      [511, 511],
    ]) {
      assert.deepEqual(
        pixelAt(image, x, y),
        [243, 238, 217],
        `corner ${x},${y}`,
      )
    }
  })

  it('decodes the committed 192 source: 192×192, 8-bit RGB, non-interlaced', async () => {
    const image = decodePng(
      await readFile(join(PUBLIC, 'android-chrome-192x192.png')),
    )
    assert.equal(image.width, 192)
    assert.equal(image.height, 192)
    assert.equal(image.bitDepth, 8)
    assert.equal(image.colorType, 2)
    assert.equal(image.interlace, 0)
    assert.deepEqual(pixelAt(image, 0, 0), [243, 238, 217])
  })

  it('undoes all five row filter types', () => {
    // One row per filter type, 0..4, over deterministic non-trivial bytes.
    const width = 5
    const height = 5
    const bpp = 3
    const rows: Uint8Array[] = []
    for (let y = 0; y < height; y++) {
      rows.push(
        Uint8Array.from(
          { length: width * bpp },
          (_, i) => (y * 37 + i * 11 + 5) & 0xff,
        ),
      )
    }
    const zero = new Uint8Array(width * bpp)
    const scanlines: Uint8Array[] = []
    for (let y = 0; y < height; y++) {
      const raw = rows[y] ?? zero
      const prior = y === 0 ? zero : (rows[y - 1] ?? zero)
      scanlines.push(Uint8Array.from([y, ...filterRow(y, raw, prior, bpp)]))
    }
    const png = pngOf({
      width,
      height,
      bitDepth: 8,
      colorType: 2,
      interlace: 0,
      idat: deflateSync(concat(scanlines)),
    })
    const image = decodePng(png)
    assert.equal(image.width, width)
    assert.equal(image.height, height)
    assert.deepEqual(image.pixels, concat(rows))
  })

  it('refuses an interlaced PNG with a clear message', () => {
    const png = pngOf({
      width: 1,
      height: 1,
      bitDepth: 8,
      colorType: 2,
      interlace: 1,
      idat: deflateSync(Uint8Array.from([0, 243, 238, 217])),
    })
    assert.throws(() => decodePng(png), /interlace/i)
  })

  it('refuses a palette PNG with a clear message', () => {
    const png = pngOf({
      width: 1,
      height: 1,
      bitDepth: 8,
      colorType: 3,
      interlace: 0,
      idat: deflateSync(Uint8Array.from([0, 0])),
    })
    assert.throws(() => decodePng(png), /color type 3/)
  })

  it('refuses a 16-bit PNG with a clear message', () => {
    const png = pngOf({
      width: 1,
      height: 1,
      bitDepth: 16,
      colorType: 2,
      interlace: 0,
      idat: deflateSync(new Uint8Array(7)),
    })
    assert.throws(() => decodePng(png), /bit depth 16/)
  })

  it('refuses a truncated file with a clear message', () => {
    const whole = encodePng(rgbImage())
    const truncated = whole.slice(0, whole.length - 10)
    assert.throws(() => decodePng(truncated), /truncated/i)
  })

  it('refuses a file that is not a PNG with a clear message', () => {
    assert.throws(
      () => decodePng(Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8])),
      /not a PNG|signature/i,
    )
  })

  it('refuses a corrupt zlib stream with a clear message', () => {
    const png = pngOf({
      width: 2,
      height: 2,
      bitDepth: 8,
      colorType: 2,
      interlace: 0,
      idat: Uint8Array.from([0xde, 0xad, 0xbe, 0xef]),
    })
    assert.throws(() => decodePng(png), /inflate|zlib|corrupt/i)
  })
})
