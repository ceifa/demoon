import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { describe, it } from 'node:test'
import { LuaError, LuaReturn, LuaTimeoutError } from 'wasmoon'
import fs from 'node:fs'
import { formatError, isIndexableFunction, wasmoonVersion } from '../src/index.ts'

describe('the wasmoon underneath', () => {
    it('is the version the interop layer was written against', () => {
        // src/interop.ts reaches into parts of wasmoon that are not its public interface, which
        // is why package.json names one exact version. A different one here means that file has
        // to be read again, with the tests in runtime.test.ts as the measure, before this
        // expectation is changed to match.
        assert.equal(wasmoonVersion, '2.0.0-next.1')
        const manifest = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
        assert.equal(manifest.dependencies.wasmoon, '2.0.0-next.1')
    })
})

describe('isIndexableFunction', () => {
    it('is true for classes, old and new', () => {
        class Modern {}
        function Legacy() {}
        Legacy.prototype.method = function () {}
        assert.equal(isIndexableFunction(Modern), true)
        assert.equal(isIndexableFunction(Legacy), true)
        assert.equal(isIndexableFunction(Date), true)
        assert.equal(isIndexableFunction(EventEmitter), true)
        assert.equal(isIndexableFunction(Buffer), true)
    })

    it('is true for functions with members or a prototype chain of their own', () => {
        const withMembers = Object.assign(() => {}, { helper: () => {} })
        const withPrototype = Object.setPrototypeOf(() => {}, { bold: true })
        assert.equal(isIndexableFunction(withMembers), true)
        assert.equal(isIndexableFunction(withPrototype), true)
    })

    it('is false for functions that are only functions', () => {
        assert.equal(
            isIndexableFunction(() => {}),
            false,
        )
        assert.equal(
            isIndexableFunction(function named() {}),
            false,
        )
        assert.equal(
            isIndexableFunction(async () => {}),
            false,
        )
        assert.equal(
            isIndexableFunction(async function* () {}),
            false,
        )
        assert.equal(
            isIndexableFunction(function* () {}),
            false,
        )
        assert.equal(isIndexableFunction(Math.abs), false)
        assert.equal(isIndexableFunction(setTimeout.bind(null)), false)
        assert.equal(isIndexableFunction({}), false)
        assert.equal(isIndexableFunction(undefined), false)
    })
})

describe('formatError', () => {
    it('shows a Lua error with its traceback, minus the frames of the prelude', () => {
        const traceback = [
            'stack traceback:',
            "\tlib/x.lua:2: in local 'fail'",
            '\tlib/x.lua:4: in main chunk',
            "\t[demoon]:273: in upvalue 'loadModule'",
            "\t[demoon]:342: in local 'require'",
            '\t[demoon]:78: in function <[demoon]:68>',
            "\t[demoon]:120: in upvalue 'require'",
            "\t[demoon]:99: in field 'inspect'",
            "\t[demoon]:469: in for iterator 'for iterator'",
            "\t[demoon]:12: in metamethod 'close'",
            '\tmain.lua:1: in main chunk',
        ].join('\n')
        const error = new LuaError(LuaReturn.ErrorRun, 'lib/x.lua:2: failure', { traceback })
        assert.equal(
            formatError(error),
            [
                'lib/x.lua:2: failure',
                'stack traceback:',
                "\tlib/x.lua:2: in local 'fail'",
                '\tlib/x.lua:4: in main chunk',
                "\t[demoon]: in function 'require'",
                "\t[demoon]: in function 'require'",
                "\t[demoon]: in function 'inspect'",
                '\tmain.lua:1: in main chunk',
            ].join('\n'),
        )
    })

    it('names a JS error thrown through Lua, and keeps its own frames', () => {
        const thrown = new TypeError('bad input')
        thrown.stack = [
            'TypeError: bad input',
            '    at validate (/app/node_modules/lib/index.js:10:5)',
            '    at wasm://wasm/000bddaa:wasm-function[939]:0x2a716',
            '    at file:///app/node_modules/wasmoon/dist/index.js:7:3723',
            '    at process.processTicksAndRejections (node:internal/process/task_queues:104:5)',
        ].join('\n')
        const error = new LuaError(LuaReturn.ErrorRun, 'bad input', {
            luaValue: thrown,
            traceback: 'stack traceback:\n\tmain.lua:3: in main chunk',
        })
        assert.equal(
            formatError(error),
            'TypeError: bad input\nstack traceback:\n\tmain.lua:3: in main chunk\njs stack:\n    at validate (/app/node_modules/lib/index.js:10:5)',
        )
    })

    it('shows a table raised as an error, an interrupt, and anything else', () => {
        const table = new LuaError(LuaReturn.ErrorRun, 'table: 0x1234', { luaValue: { code: 42 } })
        assert.equal(formatError(table), '(error object) { code: 42 }')
        assert.equal(formatError(new LuaTimeoutError('took too long')), 'LuaTimeoutError: took too long')
        assert.match(formatError(new RangeError('plain')), /^RangeError: plain\n\s+at /)
        const noisy = new Error('address in use')
        noisy.stack =
            'Error: address in use\n    at Server.listen (node:net:2558:7)\n    at wasm://wasm/000bddaa:wasm-function[939]:0x2a716'
        assert.equal(formatError(noisy), 'Error: address in use\n    at Server.listen (node:net:2558:7)')
        assert.equal(formatError('just a string'), 'just a string')
        assert.equal(formatError({ code: 1 }), '{ code: 1 }')

        const described = new LuaError(LuaReturn.ErrorRun, 'described by __tostring', { luaValue: {} })
        assert.equal(formatError(described), 'described by __tostring')
    })
})
