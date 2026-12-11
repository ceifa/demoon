import assert from 'node:assert/strict'
import path from 'node:path'
import { describe, it } from 'node:test'
import { ModuleResolver } from '../src/resolver.ts'
import { fixture, fixtures } from './helpers.ts'

const resolver = new ModuleResolver(fixtures)
const parent = fixture('lua', 'main.lua')
const resolve = (name: string, from = parent, packagePath = '') => resolver.resolve(name, from, packagePath)

describe('ModuleResolver', () => {
    it('resolves a relative path to a Lua file, with or without its extension', () => {
        const expected = { kind: 'lua', id: fixture('lua', 'counter.lua') }
        assert.deepEqual(resolve('./counter'), expected)
        assert.deepEqual(resolve('./counter.lua'), expected)
        assert.deepEqual(resolve('../lua/counter'), expected)
        assert.deepEqual(resolve(fixture('lua', 'counter')), expected)
    })

    it('resolves a directory to its init.lua', () => {
        assert.deepEqual(resolve('./pkg'), { kind: 'lua', id: fixture('lua', 'pkg', 'init.lua') })
    })

    it('resolves a relative path to a JS file of any kind', () => {
        assert.deepEqual(resolve('../js/cjs.cjs'), { kind: 'js', id: fixture('js', 'cjs.cjs') })
        assert.deepEqual(resolve('../js/data'), { kind: 'js', id: fixture('js', 'data.json') })
        assert.deepEqual(resolve('../js/typed'), { kind: 'js', id: fixture('js', 'typed.ts') })
        assert.deepEqual(resolve('../js/implicit'), { kind: 'js', id: fixture('js', 'implicit.mjs') })
    })

    it('treats the dots of a bare name as directory separators, for Lua', () => {
        assert.deepEqual(resolve('dotted.name'), { kind: 'lua', id: fixture('lua', 'dotted', 'name.lua') })
        assert.deepEqual(resolve('pkg'), { kind: 'lua', id: fixture('lua', 'pkg', 'init.lua') })
    })

    it('finds a bare Lua module next to the entry script, and along package.path', () => {
        const elsewhere = fixture('js', 'somewhere.lua')
        assert.throws(() => resolve('counter', elsewhere), /module 'counter' not found/)

        const withEntry = new ModuleResolver(fixtures)
        withEntry.entryDir = fixture('lua')
        assert.equal(withEntry.resolve('counter', elsewhere).id, fixture('lua', 'counter.lua'))

        const template = path.join(fixtures, 'lua', '?.lua')
        assert.equal(resolve('counter', elsewhere, `/nowhere/?.lua;${template}`).id, fixture('lua', 'counter.lua'))
    })

    it('finds a bare file name next to the requiring file', () => {
        assert.deepEqual(resolve('counter.lua'), { kind: 'lua', id: fixture('lua', 'counter.lua') })
    })

    it('resolves Node.js builtins, with and without the prefix', () => {
        // Under one name however it was asked for, so that it is one module, and never under a
        // name a Lua file could have.
        assert.deepEqual(resolve('node:fs'), { kind: 'js', id: 'node:fs' })
        assert.deepEqual(resolve('fs'), { kind: 'js', id: 'node:fs' })
        assert.deepEqual(resolve('fs/promises'), { kind: 'js', id: 'node:fs/promises' })
        assert.throws(() => resolve('node:nope'), /no Node.js builtin module 'node:nope'/)
    })

    it('resolves packages from node_modules, upwards from the requiring file', () => {
        const packages = fixture('node_modules')
        assert.deepEqual(resolve('fake-cjs'), { kind: 'js', id: path.join(packages, 'fake-cjs', 'lib.js') })
        assert.deepEqual(resolve('fake-cjs/sub'), { kind: 'js', id: path.join(packages, 'fake-cjs', 'sub.js') })
        assert.deepEqual(resolve('fake-esm'), { kind: 'js', id: path.join(packages, 'fake-esm', 'index.js') })
        assert.deepEqual(resolve('fake.dotted'), { kind: 'js', id: path.join(packages, 'fake.dotted', 'index.js') })
        assert.deepEqual(resolve('@scope/pkg'), { kind: 'js', id: path.join(packages, '@scope', 'pkg', 'index.js') })
    })

    it('leaves a package that can only be imported to import', () => {
        const resolved = resolve('fake-import-only')
        assert.equal(resolved.kind, 'esm')
        assert.match(resolved.id, /^demoon-import:/)
    })

    it('prefers a Lua file over a package of the same name', () => {
        // lua/pkg/init.lua, although nothing stops a package from being called pkg.
        assert.equal(resolve('pkg').kind, 'lua')
    })

    it('says where it looked when it finds nothing', () => {
        assert.throws(
            () => resolve('./missing'),
            (error: Error) => {
                assert.match(error.message, /^module '\.\/missing' not found:/)
                assert.ok(error.message.includes(`no file '${fixture('lua', 'missing.lua')}'`))
                assert.ok(error.message.includes(`no file '${fixture('lua', 'missing', 'init.lua')}'`))
                assert.ok(error.message.includes('no Node.js module at'))
                return true
            },
        )
        assert.throws(() => resolve('no-such-package'), /no Node\.js module 'no-such-package' \(looked up from/)
    })

    it('resolves from the working directory without a parent', () => {
        const here = new ModuleResolver()
        assert.deepEqual(here.resolve('./package.json', undefined), {
            kind: 'js',
            id: path.join(process.cwd(), 'package.json'),
        })
    })

    it('names a chunk relative to the base directory when it can', () => {
        assert.equal(resolver.display(fixture('lua', 'counter.lua')), path.join('lua', 'counter.lua'))
        assert.equal(resolver.display('/somewhere/else.lua'), '/somewhere/else.lua')
        assert.equal(resolver.absolute(path.join('lua', 'counter.lua')), fixture('lua', 'counter.lua'))
        assert.equal(resolver.absolute('/somewhere/else.lua'), '/somewhere/else.lua')
    })

    it('reports the local files it resolves, and not packages or builtins', () => {
        const watched = new ModuleResolver(fixtures)
        const files: string[] = []
        watched.onLoad = (file) => files.push(file)
        watched.resolve('./counter', parent)
        watched.resolve('../js/cjs.cjs', parent)
        watched.resolve('fake-cjs', parent)
        watched.resolve('fs', parent)
        assert.deepEqual(files, [fixture('lua', 'counter.lua'), fixture('js', 'cjs.cjs')])
    })
})
