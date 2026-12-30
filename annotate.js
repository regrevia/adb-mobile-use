/**
 * 把界面文本树的 ref 号画到截图上：一张图里同时有画面和编号。
 *
 * 用途只有一个——模型（或人）看着图说「第 37 个」，这个 37 就是 adb_ui 里那行的 ref，
 * 能直接喂给 adb_tap ref=37。所以编号必须和文本树用的是同一套编号，不能自己另排。
 *
 * 解码走宿主已有的 ffmpeg（镜像通道在用），编码自己写一个最小 PNG：不引第三方库，
 * 也不依赖 sips（Windows/Linux 没有）。一屏 900px 图约 20–40ms。
 *
 * @module annotate
 */

import { execFile } from 'node:child_process'
import { deflateSync } from 'node:zlib'

/** 3×5 点阵：只画编号，够用且不会糊成一团。 */
const GLYPHS = {
  0: ['111', '101', '101', '101', '111'],
  1: ['010', '110', '010', '010', '111'],
  2: ['111', '001', '111', '100', '111'],
  3: ['111', '001', '111', '001', '111'],
  4: ['101', '101', '111', '001', '001'],
  5: ['111', '100', '111', '001', '111'],
  6: ['111', '100', '111', '101', '111'],
  7: ['111', '001', '001', '001', '001'],
  8: ['111', '101', '111', '101', '111'],
  9: ['111', '101', '111', '001', '111'],
}

/** 框线颜色：亮玫红，深色/浅色界面上都看得见。 */
const BORDER = [255, 45, 85]
/** 编号底色（与框线同色，编号用白字）。 */
const CHIP = [255, 45, 85]
const DIGIT = [255, 255, 255]

/**
 * 用 ffmpeg 把一张 jpg/png 解成 rgb24 原始像素。
 * @param {string} path - 本机图片路径。
 * @param {{width: number, height: number, ffmpeg?: string, timeout?: number}} options - 图片尺寸（必须与文件一致，由截图那一步读到的为准）。
 * @returns {Promise<Buffer>} width*height*3 字节。
 */
export function decodeRgb(path, options) {
  const width = Math.round(options.width)
  const height = Math.round(options.height)
  const ffmpeg = options.ffmpeg ?? process.env.FFMPEG ?? 'ffmpeg'
  const need = width * height * 3
  return new Promise((resolve, reject) => {
    execFile(
      ffmpeg,
      ['-y', '-loglevel', 'error', '-i', path, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'],
      { encoding: 'buffer', maxBuffer: Math.max(64 << 20, need * 2), timeout: options.timeout ?? 20_000 },
      (error, stdout) => {
        if (error) {
          reject(new Error(`解图失败：${String(error.message || error).slice(0, 160)}`))
          return
        }
        if (!Buffer.isBuffer(stdout) || stdout.length < need) {
          reject(new Error(`解图失败：拿到 ${stdout?.length ?? 0} 字节，按 ${width}x${height} 需要 ${need}`))
          return
        }
        resolve(stdout.subarray(0, need))
      },
    )
  })
}

/** PNG 的 CRC32（表只算一次）。 */
const CRC_TABLE = (() => {
  const table = new Int32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c
  }
  return table
})()

/**
 * 算一段 chunk 的 CRC32。
 * @param {Buffer} buffer - chunk 类型 + 数据。
 * @returns {number} CRC。
 */
function crc32(buffer) {
  let crc = -1
  for (let i = 0; i < buffer.length; i += 1) crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8)
  return (crc ^ -1) >>> 0
}

/**
 * 组一个 PNG chunk。
 * @param {string} type - 4 字节类型。
 * @param {Buffer} data - 内容。
 * @returns {Buffer} 整个 chunk。
 */
function chunk(type, data) {
  const head = Buffer.alloc(8)
  head.writeUInt32BE(data.length, 0)
  head.write(type, 4, 'latin1')
  const tail = Buffer.alloc(4)
  tail.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type, 'latin1'), data])), 0)
  return Buffer.concat([head, data, tail])
}

/**
 * rgb24 → PNG（8 位真彩，无 alpha，每行 filter 0）。
 * @param {{width: number, height: number, rgb: Buffer}} image - 像素。
 * @returns {Buffer} PNG 文件内容。
 */
export function encodePng(image) {
  const width = Math.round(image.width)
  const height = Math.round(image.height)
  const stride = width * 3
  const raw = Buffer.alloc((stride + 1) * height)
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0
    image.rgb.copy(raw, y * (stride + 1) + 1, y * stride, y * stride + stride)
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 2
  ihdr[10] = 0
  ihdr[11] = 0
  ihdr[12] = 0
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  return Buffer.concat([signature, chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 6 })), chunk('IEND', Buffer.alloc(0))])
}

/**
 * 在 rgb 缓冲上画一条实心矩形（自动裁剪到画面内）。
 * @param {Buffer} rgb - 像素。
 * @param {number} width - 图宽。
 * @param {number} height - 图高。
 * @param {number} x - 左。
 * @param {number} y - 上。
 * @param {number} w - 宽。
 * @param {number} h - 高。
 * @param {number[]} color - [r,g,b]。
 */
function fillRect(rgb, width, height, x, y, w, h, color) {
  const x0 = Math.max(0, Math.round(x))
  const y0 = Math.max(0, Math.round(y))
  const x1 = Math.min(width, Math.round(x + w))
  const y1 = Math.min(height, Math.round(y + h))
  for (let row = y0; row < y1; row += 1) {
    let at = (row * width + x0) * 3
    for (let col = x0; col < x1; col += 1) {
      rgb[at] = color[0]
      rgb[at + 1] = color[1]
      rgb[at + 2] = color[2]
      at += 3
    }
  }
}

/**
 * 画空心矩形（四边各 thickness 像素）。
 * @param {Buffer} rgb - 像素。
 * @param {number} width - 图宽。
 * @param {number} height - 图高。
 * @param {{x: number, y: number, w: number, h: number}} box - 框（图坐标）。
 * @param {number} thickness - 线宽。
 * @param {number[]} color - [r,g,b]。
 */
function strokeRect(rgb, width, height, box, thickness, color) {
  const t = Math.max(1, Math.round(thickness))
  fillRect(rgb, width, height, box.x, box.y, box.w, t, color)
  fillRect(rgb, width, height, box.x, box.y + box.h - t, box.w, t, color)
  fillRect(rgb, width, height, box.x, box.y, t, box.h, color)
  fillRect(rgb, width, height, box.x + box.w - t, box.y, t, box.h, color)
}

/**
 * 画一串数字（3×5 点阵放大）。
 * @param {Buffer} rgb - 像素。
 * @param {number} width - 图宽。
 * @param {number} height - 图高。
 * @param {string} text - 数字串。
 * @param {number} x - 左上。
 * @param {number} y - 左上。
 * @param {number} scale - 每个点几像素。
 * @returns {number} 画出来占的宽度。
 */
function drawDigits(rgb, width, height, text, x, y, scale) {
  const advance = 4 * scale
  let cursor = x
  for (const char of text) {
    const glyph = GLYPHS[char]
    if (glyph !== undefined) {
      for (let row = 0; row < 5; row += 1) {
        for (let col = 0; col < 3; col += 1) {
          if (glyph[row][col] === '1') fillRect(rgb, width, height, cursor + col * scale, y + row * scale, scale, scale, DIGIT)
        }
      }
    }
    cursor += advance
  }
  return cursor - x
}

/**
 * 同一块区域被父子节点重复描述是常态（外层容器 + 里面的文字）：框叠在一起只会糊成一团，
 * 只保留第一个，后面的记进 skipped，让调用方知道「图上少画了几个」。
 * @param {{x: number, y: number, w: number, h: number}} box - 候选框。
 * @param {Array<{x: number, y: number, w: number, h: number}>} drawn - 已经画过的框。
 * @returns {boolean} 是否与已画的框几乎重合。
 */
function overlaps(box, drawn) {
  for (const other of drawn) {
    const dx = Math.abs(other.x - box.x)
    const dy = Math.abs(other.y - box.y)
    const dw = Math.abs(other.w - box.w)
    const dh = Math.abs(other.h - box.h)
    if (dx <= 3 && dy <= 3 && dw <= 3 && dh <= 3) return true
  }
  return false
}

/**
 * 两矩形是否相交（编号之间只要沾上就算撞，叠一像素也会糊）。
 * @param {{x: number, y: number, w: number, h: number}} a - 甲。
 * @param {{x: number, y: number, w: number, h: number}} b - 乙。
 * @returns {boolean} 是否相交。
 */
function hits(a, b) {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
}

/**
 * 给编号找一块不压别人的地方。状态栏那种十几个 20px 小控件挤在一条线上，
 * 都贴在框左上角会糊成一条黑杠，「第几个」就看不清了；先往右让，再往下换行，
 * 实在没地方就回到原位硬画（宁可压一点，也不能让编号消失）。
 * @param {object} input - 入参。
 * @param {number} input.x - 首选左上 x。
 * @param {number} input.y - 首选左上 y。
 * @param {number} input.w - 编号宽。
 * @param {number} input.h - 编号高。
 * @param {number} input.width - 图宽。
 * @param {number} input.height - 图高。
 * @param {Array<{x: number, y: number, w: number, h: number}>} input.taken - 已经放下的编号。
 * @returns {{x: number, y: number, w: number, h: number}} 落点。
 * @example
 * placeChip({ x: 4, y: 2, w: 9, h: 7, width: 400, height: 900, taken: [] })
 */
export function placeChip({ x, y, w, h, width, height, taken }) {
  /* 同一行先往右让，再往左让，然后才换行；换行也先试上一行。状态栏一排小控件高度接近，
     只肯往下找的话编号会被一路挤到状态栏外面去，和图上的框就对不上了。 */
  const rows = [0]
  const cols = [0]
  for (let i = 1; i <= 3; i += 1) cols.push(i, -i)
  for (let i = 1; i <= 12; i += 1) rows.push(i, -i)
  for (const row of rows) {
    for (const col of cols) {
      const spot = { x: x + col * (w + 2), y: y + row * (h + 1), w, h }
      if (spot.x < 0 || spot.y < 0 || spot.x + w > width || spot.y + h > height) continue
      if (!taken.some((other) => hits(spot, other))) return spot
    }
  }
  return { x, y, w, h }
}

/**
 * 在截图上画出 ref 框和编号，返回 PNG。
 *
 * @param {object} input - 入参。
 * @param {Buffer} input.rgb - 原图像素（rgb24）。
 * @param {number} input.width - 图宽。
 * @param {number} input.height - 图高。
 * @param {Array<{ref: number, box: {x: number, y: number, w: number, h: number}}>} input.marks - 图坐标系下的框（已经换算过缩放）。
 * @param {number} [input.scale] - 编号点阵放大倍数，默认按图高算（约 3–5）。
 * @returns {{png: Buffer, drawn: number, skipped: number, width: number, height: number}}
 */
export function annotate({ rgb, width, height, marks, scale }) {
  const canvas = Buffer.from(rgb)
  const base = Math.max(2, Math.min(6, Math.round(scale ?? Math.max(2, Math.min(4, height / 260)))))
  const thickness = Math.max(2, Math.round(height / 420))
  const seen = []
  const chips = []
  let drawn = 0
  let skipped = 0
  for (const mark of marks) {
    if (!(mark.box.w >= 2 && mark.box.h >= 2)) {
      skipped += 1
      continue
    }
    if (overlaps(mark.box, seen)) {
      skipped += 1
      continue
    }
    seen.push(mark.box)
    strokeRect(canvas, width, height, mark.box, thickness, BORDER)
    const label = String(mark.ref)
    /* 状态栏那一排控件只有编号那么高、那么宽：按默认字号排会把编号挤出框外压到别人身上。能装下就用默认字号，装不下就缩到装得下的最大一档。 */
    const chipOf = (g) => ({ w: label.length * 4 * g + 2 * Math.max(1, Math.round(g / 2)), h: 7 * g })
    let glyph = base
    while (glyph > 2 && (chipOf(glyph).w > mark.box.w || chipOf(glyph).h > mark.box.h)) glyph -= 1
    const pad = Math.max(1, Math.round(glyph / 2))
    const chipH = 5 * glyph + 2 * glyph
    const chipW = label.length * 4 * glyph + 2 * pad
    /* 编号从框内左上角起排；框贴底或贴右时先折回框内，再让 placeChip 找空位。 */
    let wantX = mark.box.x
    let wantY = mark.box.y
    if (wantY + chipH > height) wantY = Math.max(0, mark.box.y + mark.box.h - chipH)
    if (wantX + chipW > width) wantX = Math.max(0, width - chipW)
    const spot = placeChip({ x: wantX, y: wantY, w: chipW, h: chipH, width, height, taken: chips })
    chips.push(spot)
    fillRect(canvas, width, height, spot.x, spot.y, chipW, chipH, CHIP)
    drawDigits(canvas, width, height, label, spot.x + pad, spot.y + glyph, glyph)
    drawn += 1
  }
  return { png: encodePng({ width, height, rgb: canvas }), drawn, skipped, width, height }
}
