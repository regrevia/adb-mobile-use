/**
 * 空闲对账别空转：channelSweep 每 30 秒对每条空流调一次 stop()，旧版 stop() 每次都完整拆一遍
 * ——设备端清场 adb 往返、generation 一直涨（实测空闲两分钟 +4）。这里静态守住「收干净了就直接返回」。
 */
import { readFileSync } from 'node:fs'

const stream = readFileSync(new URL('../stream.js', import.meta.url), 'utf8')
const mirror = readFileSync(new URL('../mirror.js', import.meta.url), 'utf8')
const failures = []

/** @param {boolean} ok @param {string} what */
function check(ok, what) {
  if (ok) console.log(`  ✓ ${what}`)
  else { failures.push(what); console.log(`  ✗ ${what}`) }
}

/** 切出 stop() 的函数体。 @param {string} src @returns {string} */
function stopBody(src) {
  const at = src.indexOf('\n  stop() {')
  if (at < 0) return ''
  const rest = src.slice(at + 1)
  const end = rest.indexOf('\n  }\n')
  return end < 0 ? rest : rest.slice(0, end)
}

const body = stopBody(stream)
check(body !== '', 'stream.js 里找得到 stop()')
check(/this\.stoppedAt !== 0/.test(body), 'stop() 先判「上次已收干净」')
check(/\) return/.test(body.split('this.stoppedAt !== 0')[1]?.slice(0, 600) ?? ''), '判完直接 return，不往下拆')
check(/this\.scrcpy === null/.test(body) && /this\.jpegChild === null/.test(body) && /this\.recorder === null/.test(body),
  '空转判定要求通道 / 子进程都为空')
check(/this\.stoppedAt = 0/.test(stream.slice(0, stream.indexOf('\n  stop() {'))),
  '构造时初始化 stoppedAt = 0')
const startAt = stream.indexOf('\n  start() {')
check(startAt > 0 && /this\.stoppedAt = 0/.test(stream.slice(startAt, startAt + 200)), 'start() 复位 stoppedAt')
check(/stream\.stop\(\)/.test(mirror), 'channelSweep 仍然会调 stop()（守的是空跑，不是取消对账）')

if (failures.length > 0) {
  console.log(`=== ${failures.length} 项失败 ===`)
  process.exitCode = 1
} else {
  console.log('=== 全部通过 ===')
}
