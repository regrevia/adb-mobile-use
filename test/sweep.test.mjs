/* 设备端清场命令的静态守卫：
 * `pkill -f '名字'` 是按整条命令行匹配的，脚本自己那条 `sh -c "...pkill -f '名字'..."` 也含这个名字，
 * 于是 pkill 会把自己连同后面的 echo ok 一起杀掉（实测退出码 137，done.ok 永远为 false）。
 * 所以模式里必须带 []（或改成按 PID 收并跳过 $$），让模式串自身不匹配任何命令行。 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const files = { 'index.js': readFileSync(root + 'index.js', 'utf8'), 'scrcpy.js': readFileSync(root + 'scrcpy.js', 'utf8'), 'stream.js': readFileSync(root + 'stream.js', 'utf8') }
let failed = 0
const check = (name, ok, detail = '') => {
  if (ok) console.log('  ✅ ' + name)
  else { failed += 1; console.log('  ❌ ' + name + (detail ? ' — ' + detail : '')) }
}

/* 每条含 pkill 的命令里出现的固定名字都必须是「自己匹配不到自己」的写法。 */
const literals = ['dsh-mobile-use-scrcpy-server.jar', 'dsh-mobile-use-stream-', 'com.github.uiautomator', 'com.wetest.uia2.Main']
for (const [file, text] of Object.entries(files)) {
  for (const literal of literals) {
    const quoted = `'${literal}'`
    check(`${file} 里没有裸的 pkill 模式 ${literal}`, !text.includes(quoted), quoted + ' 会让清场命令自杀')
  }
}
/* 动态 tag 的写法：按 PID 收，且跳过自己的 shell。 */
check('stream.js 清场按 PID 且跳过 $$', files['stream.js'].includes('[ "$r" = "$$" ]'), '缺 $$ 保护')
check('scrcpy.js 清场按 PID 且跳过 $$', files['scrcpy.js'].includes('[ "$r" = "$$" ]'), '缺 $$ 保护')
check('index.js 扫 u2 服务', files['index.js'].includes('com[.]github[.]uiautomator'), '启动时没有收 u2 残留')
check('index.js 扫 scrcpy jar', files['index.js'].includes('dsh-mobile-use-scrcpy-serve[r].jar'), '启动时没有收 scrcpy 残留')

if (failed > 0) { console.log(`sweep 自检：${failed} 项失败`); process.exitCode = 1 }
else console.log('sweep 自检：全部通过')
