import { lstat } from 'node:fs/promises'

try {
  const file = '/workspace/result.txt'
  const stat = await lstat(file)
  if (!stat.isFile() || stat.size > 128 || stat.nlink !== 1) throw Error()
  if ((await Bun.file(file).text()).trim() !== 'LMS SANDBOX OK') throw Error()
} catch {
  process.exitCode = 1
}
