/**
 * 把 package.json 的版本号同步进 Android 工程。
 *
 * 之前 versionName / versionCode 是手改的，发版时经常忘 —— 结果 App 内关于页
 * 显示 1.15.6，系统「应用信息」里还是 1.15.3。构建前跑一遍，两边就不会再分叉。
 *
 * versionCode 用 semver 直接算：主 × 10000 + 次 × 100 + 修订
 * （1.15.7 → 11507）。只要版本号递增，它必然递增。
 */
import { readFileSync, writeFileSync } from 'node:fs'

const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
const [major, minor, patch] = String(pkg.version).split('.').map(Number)
if (![major, minor, patch].every((n) => Number.isInteger(n) && n >= 0)) {
  console.error(`[sync-version] package.json 的版本号不规范：${pkg.version}`)
  process.exit(1)
}

const versionCode = major * 10000 + minor * 100 + patch
const file = 'android/app/build.gradle'
const before = readFileSync(file, 'utf8')
const after = before
  .replace(/versionCode\s+\d+/, `versionCode ${versionCode}`)
  .replace(/versionName\s+"[^"]*"/, `versionName "${pkg.version}"`)

if (after === before) {
  console.log(`[sync-version] 已是 ${pkg.version} / ${versionCode}，无需改动`)
} else {
  writeFileSync(file, after)
  console.log(`[sync-version] build.gradle → versionName ${pkg.version} / versionCode ${versionCode}`)
}
