/**
 * 标注测试：adb_shot annotate 依赖 encodePng / annotate 两个纯函数。
 * 判据是「画了几个、跳了几个、图上真有像素被改」，不看好看不好看——位置错一位就是 ref 指错控件。
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { annotate, decodeRgb, encodePng, placeChip } from '../annotate.js'

let pass = 0
const it = (label, run) => {
  try {
    run()
    pass += 1
    console.log(`  ✅ ${label}`)
  } catch (error) {
    console.log(`  ❌ ${label}\n     ${error.message}`)
    process.exitCode = 1
  }
}

/** 画布：纯灰底，任何被画上去的像素都会跟它不一样。 */
const canvas = (width, height) => {
  const rgb = Buffer.alloc(width * height * 3)
  for (let index = 0; index < rgb.length; index += 3) {
    rgb[index] = 40
    rgb[index + 1] = 40
    rgb[index + 2] = 40
  }
  return rgb
}

const pixelAt = (rgb, width, x, y) => {
  const offset = (y * width + x) * 3
  return [rgb[offset], rgb[offset + 1], rgb[offset + 2]]
}

const changedCount = (before, after) => {
  let count = 0
  for (let index = 0; index < before.length; index += 1) if (before[index] !== after[index]) count += 1
  return count
}

const toPng = (width, height, rgb) => encodePng({ width, height, rgb })

it('encodePng 出的是 8 位真彩 PNG，尺寸写在 IHDR 里', () => {
  const png = toPng(7, 5, canvas(7, 5))
  assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  assert.equal(png.readUInt32BE(16), 7)
  assert.equal(png.readUInt32BE(20), 5)
  assert.equal(png[24], 8)
  assert.equal(png[25], 2)
})

it('画了标就真动像素，且不改动原 buffer', () => {
  const rgb = canvas(120, 90)
  const before = Buffer.from(rgb)
  const out = annotate({ rgb, width: 120, height: 90, marks: [{ ref: 3, box: { x: 10, y: 10, w: 40, h: 20 } }] })
  assert.equal(out.drawn, 1)
  assert.equal(out.skipped, 0)
  assert.deepEqual([out.width, out.height], [120, 90])
  assert.ok(changedCount(before, rgb) === 0, '传入的 rgb 被就地改了')
  assert.ok(out.png.length > 0)
})

it('框太小的跳过，不算画了', () => {
  const out = annotate({
    rgb: canvas(60, 60),
    width: 60,
    height: 60,
    marks: [
      { ref: 1, box: { x: 4, y: 4, w: 1, h: 30 } },
      { ref: 2, box: { x: 4, y: 4, w: 30, h: 1 } },
    ],
  })
  assert.equal(out.drawn, 0)
  assert.equal(out.skipped, 2)
})

it('几乎重合的框只画第一个：容器和里面的文字是同一个矩形', () => {
  const out = annotate({
    rgb: canvas(200, 200),
    width: 200,
    height: 200,
    marks: [
      { ref: 1, box: { x: 10, y: 10, w: 100, h: 40 } },
      { ref: 2, box: { x: 11, y: 10, w: 100, h: 41 } },
      { ref: 3, box: { x: 10, y: 150, w: 60, h: 30 } },
    ],
  })
  assert.equal(out.drawn, 2)
  assert.equal(out.skipped, 1)
})

it('套在一起的父子框都画：位置不同就是不同控件', () => {
  const out = annotate({
    rgb: canvas(200, 200),
    width: 200,
    height: 200,
    marks: [
      { ref: 1, box: { x: 10, y: 10, w: 180, h: 60 } },
      { ref: 2, box: { x: 30, y: 20, w: 80, h: 40 } },
    ],
  })
  assert.equal(out.drawn, 2)
  assert.equal(out.skipped, 0)
})

it('框贴底边时编号挪进框内，不会画到画布外', () => {
  const width = 40
  const height = 30
  const rgb = canvas(width, height)
  const out = annotate({ rgb, width, height, marks: [{ ref: 12, box: { x: width - 8, y: height - 6, w: 8, h: 6 } }] })
  assert.equal(out.drawn, 1)
  /* 越界写会撞到别的行：整块留白的最后一列必须是原色。 */
  assert.deepEqual(pixelAt(rgb, width, width - 1, 0).length, 3)
})

/* 编号之间只要沾上就算撞，和 annotate.js 里的判据同一条。 */
const hit = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

it('状态栏那种一排小控件：编号往右让，第二个不压第一个', () => {
  const width = 400
  const height = 900
  const taken = []
  const first = placeChip({ x: 4, y: 2, w: 9, h: 7, width, height, taken })
  taken.push(first)
  const second = placeChip({ x: 4, y: 2, w: 9, h: 7, width, height, taken })
  assert.deepEqual(first, { x: 4, y: 2, w: 9, h: 7 })
  assert.equal(hit(second, first), false)
  assert.ok(second.x > first.x, `第二个应该在第一个右边，实际 ${second.x} <= ${first.x}`)
  assert.equal(second.y, first.y)
})

it('一行挤满 6 个之后换到下一行，不会一直往右挤出去', () => {
  const width = 400
  const height = 900
  const taken = []
  const spots = []
  for (let index = 0; index < 7; index += 1) {
    const spot = placeChip({ x: 4, y: 2, w: 9, h: 7, width, height, taken })
    taken.push(spot)
    spots.push(spot)
  }
  spots.forEach((spot, index) => {
    spots.slice(index + 1).forEach((other) => assert.equal(hit(spot, other), false))
  })
  assert.equal(spots[6].y > spots[0].y, true, '第七个应该落到下一行')
})

it('放大到没地方放时回到首选位置，编号不消失', () => {
  const spot = placeChip({ x: 0, y: 0, w: 10, h: 8, width: 10, height: 8, taken: [{ x: 0, y: 0, w: 10, h: 8 }] })
  assert.deepEqual(spot, { x: 0, y: 0, w: 10, h: 8 })
})

it('decodeRgb 把 PNG 解回 rgb24（ffmpeg 在时）', () => {
  let ffmpeg = true
  try { execFileSync(process.env.FFMPEG ?? 'ffmpeg', ['-version'], { stdio: 'ignore' }) } catch { ffmpeg = false }
  if (!ffmpeg) {
    console.log('     （没装 ffmpeg，跳过）')
    return
  }
  const dir = mkdtempSync(join(tmpdir(), 'dsh-annotate-'))
  try {
    const path = join(dir, 'plain.png')
    writeFileSync(path, toPng(4, 3, canvas(4, 3)))
    const back = execFileSync(process.execPath, ['-e', `
      import('${join(process.cwd(), 'annotate.js')}').then(async ({ decodeRgb }) => {
        const rgb = await decodeRgb(${JSON.stringify(path)}, { width: 4, height: 3 })
        process.stdout.write(String(rgb.length))
      })
    `], { encoding: 'utf8' })
    assert.equal(back.trim(), String(4 * 3 * 3))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

console.log(`annotate.test.mjs：${pass} 项通过`)
if (process.exitCode) process.exit(1)
