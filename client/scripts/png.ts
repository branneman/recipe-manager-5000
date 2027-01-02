import { deflateSync, inflateSync } from 'node:zlib'

// The zero-dep PNG codec (phase 3, Task 3.4) behind the maskable-icon
// generator. node:zlib does the inflate/deflate; the chunk parsing, the five
// unfilter types and the CRC32 are implemented here, so the repo gains no
// dependency for icon tooling.
//
// Supported: 8-bit RGB (color type 2) and RGBA (color type 6), non-interlaced.
// Everything else — palette, grayscale, 16-bit, interlaced, unknown critical
// chunks — is refused loudly: the generator must never silently misread a
// source icon. Decode does not verify chunk CRCs (the sources are committed,
// reviewed files, and a corrupt zlib stream or scanline length still throws);
// encode stamps a correct CRC32 on every chunk it writes, so other tools
// accept the output.

export type PngImage = {
  width: number
  height: number
  bitDepth: 8
  colorType: 2 | 6
  interlace: 0
  // Row-major, left to right, top to bottom, no row filter bytes:
  // width * height * channels bytes, channels = 3 (RGB) or 4 (RGBA).
  pixels: Uint8Array
}

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

const channelsOf = (colorType: 2 | 6): number => (colorType === 2 ? 3 : 4)

// --- CRC32 --------------------------------------------------------------------------------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    table[n] = c >>> 0
  }
  return table
})()

const crc32Of = (bytes: Uint8Array): number => {
  let crc = 0xffffffff
  for (const byte of bytes) {
    crc = (CRC_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

// --- decode --------------------------------------------------------------------------------

const paeth = (a: number, b: number, c: number): number => {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  if (pa <= pb && pa <= pc) return a
  return pb <= pc ? b : c
}

// Undoes one row's filter in place. `filter` is the row's filter-type byte,
// `bpp` the bytes per pixel (bit depth 8, so channels), `prior` the previous
// UNFILTERED row (zeros for the first row).
const unfilterRow = (
  filter: number,
  row: Uint8Array,
  prior: Uint8Array,
  bpp: number,
): void => {
  for (let i = 0; i < row.length; i++) {
    const left = i >= bpp ? (row[i - bpp] ?? 0) : 0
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
              : filter === 4
                ? paeth(left, up, upLeft)
                : null
    if (predictor === null) {
      throw new Error(`unsupported row filter type ${filter}`)
    }
    row[i] = ((row[i] ?? 0) + predictor) & 0xff
  }
}

export const decodePng = (bytes: Uint8Array): PngImage => {
  for (let i = 0; i < SIGNATURE.length; i++) {
    if (bytes[i] !== SIGNATURE[i]) {
      throw new Error('not a PNG: the 8-byte signature does not match')
    }
  }
  let offset = SIGNATURE.length
  let header: {
    width: number
    height: number
    bitDepth: number
    colorType: number
    interlace: number
  } | null = null
  const idat: Uint8Array[] = []
  let ended = false
  while (offset < bytes.length) {
    if (offset + 12 > bytes.length) {
      throw new Error(
        `truncated PNG: the chunk at offset ${offset} overruns the file`,
      )
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset + offset)
    const length = view.getUint32(0)
    if (offset + 12 + length > bytes.length) {
      throw new Error(
        `truncated PNG: the chunk at offset ${offset} overruns the file`,
      )
    }
    const type = String.fromCharCode(...bytes.slice(offset + 4, offset + 8))
    const data = bytes.slice(offset + 8, offset + 8 + length)
    if (type === 'IHDR') {
      if (header !== null || offset !== SIGNATURE.length) {
        throw new Error('a PNG carries exactly one IHDR, as its first chunk')
      }
      if (length !== 13) {
        throw new Error(`a PNG's IHDR is 13 bytes, not ${length}`)
      }
      const ihdr = new DataView(data.buffer, data.byteOffset)
      header = {
        width: ihdr.getUint32(0),
        height: ihdr.getUint32(4),
        bitDepth: data[8] ?? 0,
        colorType: data[9] ?? 0,
        interlace: data[12] ?? 0,
      }
      if (data[10] !== 0 || data[11] !== 0) {
        throw new Error('unsupported PNG compression or filter method')
      }
    } else if (type === 'IDAT') {
      idat.push(data)
    } else if (type === 'IEND') {
      ended = true
      break
    } else if (type[0] === type[0]?.toUpperCase()) {
      // Unknown CRITICAL chunk (uppercase first letter): a decoder that
      // ignores it would misread the image, so refuse loudly. Ancillary
      // chunks (lowercase first letter: gAMA, tEXt, …) are skipped.
      throw new Error(`unsupported critical PNG chunk ${JSON.stringify(type)}`)
    }
    offset += 12 + length
  }
  if (header === null) {
    throw new Error('not a PNG: no IHDR chunk')
  }
  if (!ended) {
    throw new Error('truncated PNG: no IEND chunk')
  }
  if (idat.length === 0) {
    throw new Error('not a PNG: no IDAT chunk')
  }
  const { width, height, bitDepth, colorType, interlace } = header
  if (bitDepth !== 8) {
    throw new Error(
      `unsupported bit depth ${bitDepth}: only 8-bit PNGs are supported`,
    )
  }
  if (colorType !== 2 && colorType !== 6) {
    throw new Error(
      `unsupported color type ${colorType}: only 8-bit RGB (2) and RGBA (6) PNGs are supported`,
    )
  }
  if (interlace !== 0) {
    throw new Error(
      `unsupported interlace method ${interlace}: only non-interlaced PNGs are supported`,
    )
  }
  if (width === 0 || height === 0) {
    throw new Error(`a PNG's dimensions are non-zero, not ${width}×${height}`)
  }

  const channels = channelsOf(colorType)
  const stride = width * channels
  let inflated: Uint8Array
  try {
    inflated = inflateSync(concatBytes(idat))
  } catch (error) {
    throw new Error(
      `corrupt PNG: the IDAT zlib stream does not inflate (${error instanceof Error ? error.message : String(error)})`,
      { cause: error },
    )
  }
  if (inflated.length !== height * (stride + 1)) {
    throw new Error(
      `corrupt PNG: ${inflated.length} inflated bytes for a ${width}×${height} image, expected ${height * (stride + 1)}`,
    )
  }
  const pixels = new Uint8Array(height * stride)
  const zero = new Uint8Array(stride)
  for (let y = 0; y < height; y++) {
    const filter = inflated[y * (stride + 1)] ?? 0
    const row = pixels.subarray(y * stride, (y + 1) * stride)
    row.set(inflated.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)))
    unfilterRow(
      filter,
      row,
      y === 0 ? zero : pixels.subarray((y - 1) * stride, y * stride),
      channels,
    )
  }
  return { width, height, bitDepth, colorType, interlace, pixels }
}

const concatBytes = (parts: readonly Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

// --- encode --------------------------------------------------------------------------------

const chunkBytes = (type: string, data: Uint8Array): Uint8Array => {
  const out = new Uint8Array(12 + data.length)
  const view = new DataView(out.buffer)
  view.setUint32(0, data.length)
  for (let i = 0; i < 4; i++) {
    out[4 + i] = type.charCodeAt(i)
  }
  out.set(data, 8)
  view.setUint32(8 + data.length, crc32Of(out.subarray(4, 8 + data.length)))
  return out
}

// Filter-0 rows only: the icons are flat-color logo art, so the slightly
// larger IDAT costs nothing and keeps the encoder simple.
export const encodePng = (image: PngImage): Uint8Array => {
  const { width, height, bitDepth, colorType, interlace, pixels } = image
  if (
    bitDepth !== 8 ||
    interlace !== 0 ||
    (colorType !== 2 && colorType !== 6)
  ) {
    throw new Error(
      'only 8-bit RGB and RGBA non-interlaced images can be encoded',
    )
  }
  if (width <= 0 || height <= 0) {
    throw new Error(
      `an image's dimensions are positive, not ${width}×${height}`,
    )
  }
  const channels = channelsOf(colorType)
  if (pixels.length !== width * height * channels) {
    throw new Error(
      `an image's pixels buffer is width*height*channels = ${width * height * channels} bytes, not ${pixels.length}`,
    )
  }
  const ihdr = new Uint8Array(13)
  const view = new DataView(ihdr.buffer)
  view.setUint32(0, width)
  view.setUint32(4, height)
  ihdr[8] = bitDepth
  ihdr[9] = colorType
  // ihdr[10] compression 0, ihdr[11] filter 0, ihdr[12] interlace 0.
  const scanlines = new Uint8Array(height * (width * channels + 1))
  for (let y = 0; y < height; y++) {
    // scanlines[y * (stride + 1)] is the filter byte, already 0.
    scanlines.set(
      pixels.subarray(y * width * channels, (y + 1) * width * channels),
      y * (width * channels + 1) + 1,
    )
  }
  return concatBytes([
    Uint8Array.from(SIGNATURE),
    chunkBytes('IHDR', ihdr),
    chunkBytes('IDAT', deflateSync(scanlines)),
    chunkBytes('IEND', new Uint8Array(0)),
  ])
}
