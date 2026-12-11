// Builds dist/ from src/: compiles with tsc, then points the declaration files at each other.
//
// The sources import one another by their real names (`./demoon.ts`), which is what lets Node.js
// run them as they are. tsc rewrites those to `.js` in the JavaScript it emits, and leaves them
// alone in the declarations, where a `.ts` that is not shipped would be all a consumer finds.

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const dist = path.join(root, 'dist')
const tsc = path.join(root, 'node_modules', 'typescript', 'bin', 'tsc')

fs.rmSync(dist, { recursive: true, force: true })
execFileSync(process.execPath, [tsc, '-p', path.join(root, 'tsconfig.build.json')], { stdio: 'inherit' })

for (const name of fs.readdirSync(dist)) {
    if (!name.endsWith('.d.ts')) continue
    const file = path.join(dist, name)
    const source = fs.readFileSync(file, 'utf8')
    fs.writeFileSync(file, source.replaceAll(/(\bfrom\s+['"]\.{1,2}\/[^'"]+)\.ts(['"])/g, '$1.js$2'))
}
