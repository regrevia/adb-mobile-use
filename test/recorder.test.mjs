/* 录屏收尾：进程已经自己退了，算干净收尾，不许报成故障（否则 GUI 上常驻一条假错误）。 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const mirror = readFileSync(new URL('../mirror.js', import.meta.url), 'utf8')
const stream = readFileSync(new URL('../stream.js', import.meta.url), 'utf8')

test('killOwnRecorder 区分「进程已退」和「名字不对」', () => {
  assert.match(mirror, /\[ ! -d \/proc\/\$r \]/, '设备端脚本要先判进程还在不在')
  assert.match(mirror, /echo gone:\$r/, '进程不在要回 gone')
  assert.match(mirror, /out\.startsWith\('gone:'\)/, '宿主侧要把 gone 当成功返回')
})

/** 取 killOwnRecorder 的函数体：从方法名到下一个顶层 2 空格缩进的 `}`。 */
function killBody(src) {
  const at = src.indexOf('async killOwnRecorder(')
  assert.ok(at > 0, 'mirror.js 应有 killOwnRecorder')
  const rest = src.slice(at)
  const end = rest.indexOf('\n  }')
  return rest.slice(0, end > 0 ? end : rest.length)
}

test('进程已退不再写错误', () => {
  const body = killBody(mirror)
  assert.doesNotMatch(body, /没拿到 pid/, '旧措辞会把正常收尾报成故障')
  assert.doesNotMatch(body, /this\.error = this\.error \|\| `录屏收尾没拿到/, 'gone 分支必须先返回')
})

test('只有真异常才记错误（进程在、但不是 screenrecord）', () => {
  const body = killBody(mirror)
  assert.match(body, /this\.error = this\.error \|\|/, '仍要保留真异常提示')
  assert.match(body, /screenrecord/, '提示里要能看出判断依据')
})

test('设备端录屏收尾与宿主侧同一套判据', () => {
  const at = stream.indexOf('killOwnRecorder(pidFile = this.recorderPidFile)')
  assert.ok(at > 0, 'stream.js 应有设备端 killOwnRecorder')
  const body = stream.slice(at, at + 1600)
  assert.match(body, /echo gone:\$r/, '进程不在要回 gone（管道一关 screenrecord 自己就退）')
  assert.match(body, /echo skip:no-pid/, 'pid 文件为空也要能区分出来')
  assert.match(body, /this\.debug\('kill-device/)
})

test('设备端收尾只在「进程还在但不是 screenrecord」时记错误', () => {
  const at = stream.indexOf('killOwnRecorder(pidFile = this.recorderPidFile)')
  const body = stream.slice(at, at + 1600)
  const errAt = body.indexOf('this.error = this.error ||')
  const skipAt = body.indexOf("line.startsWith('skip:')")
  assert.ok(errAt > 0, '异常分支要记一条能搜到的错误')
  assert.ok(skipAt > 0 && errAt > skipAt, '错误只在 skip: 分支里写')
  assert.match(body.slice(skipAt, errAt), /line !== 'skip:no-pid'/, 'gone / no-pid 不许报成故障')
})
