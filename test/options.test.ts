import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { parseArgs, UsageError } from '../src/options.ts'

describe('parseArgs', () => {
    it('takes the first non-option as the script and the rest as its arguments', () => {
        const options = parseArgs(['app.lua', '-e', 'x', '--watch'])
        assert.equal(options.script, 'app.lua')
        assert.deepEqual(options.scriptArgs, ['-e', 'x', '--watch'])
        assert.deepEqual(options.interpreterArgs, [])
        assert.deepEqual(options.actions, [])
        assert.equal(options.watch, false)
    })

    it('collects -e and -l in the order they were given', () => {
        const options = parseArgs(['-e', 'a = 1', '-l', 'path', '--eval=b = 2', '--require', 'ev=node:events', 'x.lua'])
        assert.deepEqual(options.actions, [
            { type: 'eval', code: 'a = 1' },
            { type: 'require', module: 'path', global: 'path' },
            { type: 'eval', code: 'b = 2' },
            { type: 'require', module: 'node:events', global: 'ev' },
        ])
        assert.equal(options.script, 'x.lua')
        assert.equal(options.interpreterArgs.length, 7)
    })

    it('names the global of -l after the last segment of the module', () => {
        const global = (module: string) => {
            const [action] = parseArgs(['-l', module]).actions
            return action?.type === 'require' ? action.global : undefined
        }
        assert.equal(global('node:fs'), 'fs')
        assert.equal(global('./lib/util.lua'), 'util')
        assert.equal(global('socket.io'), 'io')
        assert.equal(global('fs/promises'), 'promises')
        assert.throws(() => parseArgs(['-l', '@scope/my-pkg']), UsageError)
    })

    it('keeps the = of an eval inside the code', () => {
        assert.deepEqual(parseArgs(['--eval=x = 1 == 1']).actions, [{ type: 'eval', code: 'x = 1 == 1' }])
    })

    it('reads the flags', () => {
        const options = parseArgs(['-i', '-w', '-W', '-v', '-h'])
        assert.equal(options.interactive, true)
        assert.equal(options.watch, true)
        assert.equal(options.version, true)
        assert.equal(options.help, true)
        assert.deepEqual(options.actions, [{ type: 'warnings' }])
        assert.equal(options.script, undefined)
    })

    it('stops at -- and at -', () => {
        const afterDashes = parseArgs(['-i', '--', '-weird.lua', 'a'])
        assert.equal(afterDashes.script, '-weird.lua')
        assert.deepEqual(afterDashes.scriptArgs, ['a'])
        assert.deepEqual(afterDashes.interpreterArgs, ['-i', '--'])

        const stdin = parseArgs(['-', 'a', 'b'])
        assert.equal(stdin.script, '-')
        assert.deepEqual(stdin.scriptArgs, ['a', 'b'])
    })

    it('rejects what it does not understand', () => {
        assert.throws(() => parseArgs(['--nope']), { name: 'UsageError', message: /unrecognized option '--nope'/ })
        assert.throws(() => parseArgs(['-e']), { name: 'UsageError', message: /needs an argument/ })
        assert.throws(() => parseArgs(['--watch=yes']), { name: 'UsageError', message: /takes no argument/ })
    })
})
