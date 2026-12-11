import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import path from 'node:path'
import { describe, it } from 'node:test'
import { LuaError, LuaReturn, LuaTimeoutError } from 'wasmoon'
import { Demoon, version } from '../src/index.ts'
import { createLua, fixture, fixtures } from './helpers.ts'

describe('globals', () => {
    it('falls back to the JS globals for what Lua does not define', async () => {
        using context = await createLua()
        assert.equal(await context.lua('return typeof(setTimeout)'), 'function')
        // The keys of a Lua table have no order to keep.
        assert.deepEqual(JSON.parse(await context.lua('return JSON.stringify({ a = 1, list = { 1, 2 } })')), {
            a: 1,
            list: [1, 2],
        })
        assert.equal(await context.lua('return process.pid'), process.pid)
        assert.equal(await context.lua('return URL.new("http://a.b/c?d=1").searchParams:get("d")'), '1')
        assert.equal(await context.lua('return type(undefined_global_for_sure)'), 'nil')
    })

    it('keeps the Lua globals ahead of the JS ones, and assignments in Lua', async () => {
        using context = await createLua()
        assert.equal(await context.lua('return type(string.rep) == "function" and math.pi == Math.PI'), true)
        await context.lua('leaked_from_lua = 1')
        assert.equal(context.demoon.get('leaked_from_lua'), 1)
        assert.equal('leaked_from_lua' in globalThis, false)
    })

    it('provides new, typeof and instanceof', async () => {
        using context = await createLua()
        assert.equal(await context.lua('return new(Date, 0):toISOString()'), '1970-01-01T00:00:00.000Z')
        assert.equal(await context.lua('return Date.new(86400000):getUTCDate()'), 2)
        assert.deepEqual(
            await context.lua(
                'return { typeof(1), typeof("s"), typeof({}), typeof(print), typeof(nil), typeof(null) }',
            ),
            ['number', 'string', 'object', 'function', 'undefined', 'object'],
        )
        assert.equal(await context.lua('return instanceof(new(Map), Map) and not instanceof(new(Map), Set)'), true)
        await assert.rejects(context.lua('new("nope")'), /new expects a class, got string/)
    })

    it('describes itself in the demoon table', async () => {
        using context = await createLua()
        assert.equal(await context.lua('return demoon.version'), version)
        assert.equal(
            await context.lua('return demoon.versions.lua == _VERSION and demoon.versions.node'),
            process.version,
        )
        assert.equal(await context.lua('return require("demoon") == demoon'), true)
        assert.equal(await context.lua('return demoon.main == nil and __filename == nil'), true)
    })

    it('reads a JS null as the null sentinel and undefined as nil', async () => {
        using context = await createLua()
        const code = `
            local js = require(F .. '/js/classes.cjs')
            return { js.nullish() == null, js.undef() == nil, type(null), JSON.stringify({ a = null }) }`
        assert.deepEqual(await context.lua(code), [true, true, 'userdata', '{"a":null}'])
    })

    it('hands nil to JS as undefined, and null as null', async () => {
        using context = await createLua()
        const code = `
            local js = require(F .. '/js/classes.cjs')
            local seen = js.describe(nil, null, 1, nil)
            return {
                seen:join(','), js.withDefault(nil), js.withDefault(), js.withDefault(null) == null,
                Intl.NumberFormat.new(nil, { maximumFractionDigits = 0 }):format(1.5) ~= nil,
                JSON.stringify({ kept = null, dropped = nil }),
            }`
        assert.deepEqual(await context.lua(code), [
            'undefined,null,number,undefined',
            'default',
            'default',
            true,
            true,
            '{"kept":null}',
        ])
    })

    it('returns undefined from a Lua function that returns nothing or nil, and null for null', async () => {
        using context = await createLua()
        const code = `
            local js = require(F .. '/js/classes.cjs')
            return {
                js.describeResult(function() end), js.describeResult(function() return nil end),
                js.describeResult(function() return null end), js.describeResult(function() return false end),
                js.describeResult(function(value) return value end, null), js.describeResult(function(value) return value end),
                -- A nested call that returns something must not be mistaken for the outer one.
                js.describeResult(function() js.describeResult(function() return 1 end) end),
                js.describeResult(function() js.describeResult(function() end) return null end),
            }`
        assert.deepEqual(await context.lua(code), [
            'undefined',
            'undefined',
            'null',
            'boolean',
            'null',
            'undefined',
            'undefined',
            'null',
        ])
    })
})

describe('interop', () => {
    const js = `local js = require(F .. '/js/classes.cjs')\n`

    it('hands the same JS function over every time a Lua function crosses', async () => {
        using context = await createLua()
        assert.equal(await context.lua(`${js} local f = function() end return js.same(f, f)`), true)
        assert.equal(await context.lua(`${js} return js.same(function() end, function() end)`), false)
    })

    it('lets a listener be removed by the function it was added with', async () => {
        using context = await createLua()
        const emitter = new EventEmitter()
        context.demoon.set('emitter', emitter)
        const calls = await context.lua(`
            local calls = 0
            local listener = function() calls = calls + 1 end
            emitter:on('tick', listener)
            emitter:emit('tick')
            emitter:off('tick', listener)
            emitter:emit('tick')
            return calls`)
        assert.equal(calls, 1)
        assert.equal(emitter.listenerCount('tick'), 0)
    })

    it('reads a JS function back as itself', async () => {
        using context = await createLua()
        const code = `${js}
            local plain = js.getPlain()
            return { type(plain), js.kind(plain), js.same(plain, plain), js.same(setTimeout, setTimeout), plain(1) }`
        assert.deepEqual(await context.lua(code), ['function', 'function', true, true, 2])
    })

    it('makes a class constructible wherever it comes from', async () => {
        using context = await createLua()
        const code = `${js}
            local results = {}
            for _, Animal in ipairs({ js.Animal, js.getAnimal() }) do
                local rex = Animal.new('Rex', 'woof')
                results[#results + 1] = rex:speak() .. '/' .. rex.loud .. '/' .. Animal.create('Any'):speak()
                results[#results + 1] = new(Animal, 'Tom', 'meow'):speak()
                results[#results + 1] = instanceof(rex, Animal)
            end
            results[#results + 1] = js.Animal.count
            return results`
        const expected = ['Rex says woof/WOOF/Any says generic', 'Tom says meow', true]
        assert.deepEqual(await context.lua(code), [...expected, ...expected, 6])
    })

    it('keeps the members of a function that has some', async () => {
        using context = await createLua()
        const code = `${js}
            local callable, builder = js.getCallable(), js.getBuilder()
            return { callable('x'), callable.helper(), callable.version, builder('x'), builder.bold('x') }`
        assert.deepEqual(await context.lua(code), ['called with x', 'helper', '1.2.3', '[x]', '**x**'])
    })

    it('passes Lua tables as objects and arrays, and reads JS ones in place', async () => {
        using context = await createLua()
        const code = `${js}
            local echoed = js.echo({ 1, 2, 3 }, { a = { b = 1 } }, 'text', 1.5, true)
            local array, object = echoed[1], echoed[2]
            local keys = {}
            for key in pairs(object) do keys[#keys + 1] = key end
            local sum = 0
            for _, value in ipairs(array) do sum = sum + value end
            return { #echoed, #array, array[1], sum, object.a.b, keys[1], echoed[3], echoed[4], echoed[5] }`
        assert.deepEqual(await context.lua(code), [5, 3, 1, 6, 1, 'a', 'text', 1.5, true])
    })

    it('raises what JS throws as an error Lua can catch and read', async () => {
        using context = await createLua()
        const code = `${js}
            local ok, err = pcall(js.fail)
            return { ok, err.name, err.message, tostring(err), instanceof(err, RangeError) }`
        assert.deepEqual(await context.lua(code), [false, 'RangeError', 'out of range', 'out of range', true])
    })

    it('gives a Lua function back to Lua as itself', async () => {
        using context = await createLua()
        const code = `${js}
            local f = function() return 'original' end
            local back = js.echo(f)[1]
            local map = new(Map)
            map:set('listener', f)
            return { back == f, map:get('listener') == f, back(), js.kind(back) }`
        assert.deepEqual(await context.lua(code), [true, true, 'original', 'function'])
    })

    it('reports the parameters a Lua function declares as its length', async () => {
        using context = await createLua()
        const code = `${js}
            local length = function(fn) return js.arity(fn) end
            return {
                length(function() end), length(function(a, b) end), length(function(err, req, res, next) end),
                length(function(a, ...) end), length(async(function(a, b, c) end)), length(print),
            }`
        assert.deepEqual(await context.lua(code), [0, 2, 4, 1, 3, 0])
    })

    it('passes this to a function made with demoon.method', async () => {
        using context = await createLua()
        const code = `${js}
            local describe = demoon.method(function(self, greeting) return greeting .. ', ' .. self.name end)
            local plain = function(first) return first end
            return { js.callOn({ name = 'receiver' }, describe, 'hello'), js.callOn({ name = 'lost' }, plain, 'only the arguments') }`
        assert.deepEqual(await context.lua(code), ['hello, receiver', 'only the arguments'])
    })

    it('returns nil, and not nothing, from a JS function that returns undefined', async () => {
        using context = await createLua()
        const code = `${js}
            local map = new(Map)
            local list = {}
            table.insert(list, 'kept')
            return { select('#', js.undef()), type(map:get('missing')), select('#', map:get('missing')), #list }`
        assert.deepEqual(await context.lua(code), [1, 'nil', 1, 1])
    })

    it('keeps a Lua function a function, whatever JS hangs on it', async () => {
        using context = await createLua()
        const code = `${js}
            local tag = new(Function, 'fn', 'fn.displayName = "tagged"; return fn')
            local fn = function() return 'still callable' end
            local back = tag(fn)
            return { type(back), back == fn, back() }`
        assert.deepEqual(await context.lua(code), ['function', true, 'still callable'])
    })

    it('survives a recursion that goes through JS at every level', async () => {
        using context = await createLua()
        const code = `
            local visited = 0
            local function walk(depth)
                visited = visited + 1
                if depth > 0 then Array.of(depth - 1):forEach(function(next) walk(next) end) end
            end
            walk(150)
            collectgarbage()
            -- Deeper than anything should go, it is stopped with an error, at the same depth and
            -- in the same words on every system, rather than left to run out of stack.
            local before = visited
            local ok, reason = pcall(walk, 100000)
            collectgarbage()
            return {
                before, visited - before, ok, instanceof(reason, RangeError), tostring(reason),
                Array.of(1, 2):map(function(n) return n * 2 end):join(','),
            }`
        assert.deepEqual(await context.lua(code), [
            151,
            201,
            false,
            true,
            'stack overflow: more than 200 calls between Lua and JavaScript are nested in each other',
            '2,4',
        ])
    })

    it('raises the very table that was raised, with its metatable, after it went through JS', async () => {
        using context = await createLua()
        const code = `${js}
            local Failure = {}
            Failure.__index = Failure
            Failure.__tostring = function(self) return 'Failure(' .. self.code .. ')' end
            function Failure:retryable() return self.code == 'E_BUSY' end
            local raised = setmetatable({ code = 'E_BUSY' }, Failure)

            local _, fromPromise = pcall(function() return async(function() error(raised) end)():await() end)
            local _, fromCallback = pcall(function() Array.of(1):forEach(function() error(raised) end) end)
            -- Compared in the handler: what a handler returns goes to JS, where a table is a copy.
            local fromCatch = async(function() error(raised) end)()
                :catch(function(reason) return reason == raised end)
                :await()

            -- Each error keeps its table in the registry for only as long as JS holds the error.
            local before = collectgarbage('count')
            for round = 1, 5000 do
                pcall(function() Array.of(1):forEach(function() error({ payload = ('x'):rep(1000) }) end) end)
            end
            collectgarbage() collectgarbage()

            return {
                fromPromise == raised, fromCallback == raised, fromCatch,
                tostring(fromPromise), fromCallback:retryable(), getmetatable(fromCallback) == Failure,
                collectgarbage('count') - before < 5000,
            }`
        assert.deepEqual(await context.lua(code), [true, true, true, 'Failure(E_BUSY)', true, true, true])
    })

    it('tells the receiver of a colon from an argument that happens to be the object', async () => {
        using context = await createLua()
        const code = `
            local results = {}
            local function note(value) results[#results + 1] = value end

            local dotted, coloned, empty = Set.new(), Set.new(), Set.new()
            dotted.add(dotted)   -- set.add(set): the set is the argument
            coloned:add(coloned) -- the same, the receiver said with a colon
            empty:add()          -- set.add(): nothing is the argument
            note(dotted:has(dotted)) note(dotted.has(dotted)) note(coloned:has(coloned)) note(empty:has(empty))

            local buffer = Buffer.from('abc')
            note(buffer.equals(buffer)) note(buffer:equals(buffer)) note(buffer:equals(Buffer.from('abd')))
            note(#Object.keys(Object)) note(String(globalThis) ~= '')

            -- The same in tail position, where a Lua function would have lost track of its caller.
            local function tailDot() return dotted.has(dotted) end
            local function tailColon() return empty:has(empty) end
            note(tailDot()) note(tailColon())

            -- Where Lua cannot say how the call was written, the object is the receiver, which
            -- is what handing a method and its object to pcall has always meant.
            local emitter = require('node:events').new()
            local payload
            emitter:on('event', function(value) payload = value end)
            pcall(emitter.emit, emitter, 'event', 'through pcall') note(payload)
            local emit = emitter.emit
            emit(emitter, 'event', 'through a local') note(payload)
            emitter.emit('event', emitter) note(payload == emitter)
            emitter:emit('event', emitter) note(payload == emitter)

            -- What a member is has not changed: one function per member, with members of its own.
            note(emitter.on == emitter.on) note(type(Date.now())) note(URL.new('http://host/path').pathname)
            return results`
        assert.deepEqual(await context.lua(code), [
            true,
            true,
            true,
            false,
            true,
            true,
            false,
            0,
            true,
            true,
            false,
            'through pcall',
            'through a local',
            true,
            true,
            true,
            'number',
            '/path',
        ])
    })

    it('numbers a Buffer and a typed array from 1, as it does an array', async () => {
        using context = await createLua()
        const code = `
            local buffer = Buffer.from('abc')
            local read = { buffer[1], buffer[3], buffer[0] == nil, buffer[4] == nil, #buffer }
            buffer[1] = 65
            local walked = {}
            for index, byte in ipairs(buffer) do walked[#walked + 1] = index .. '=' .. byte end
            local paired = {}
            for index, byte in pairs(buffer) do paired[#paired + 1] = index .. '=' .. byte end
            local floats = Float64Array.new(2)
            floats[2] = 1.5
            local list = Array.of('a')
            list[2] = 'b'
            local object = Object()
            object[1] = 'one'
            return {
                read, buffer:toString(), table.concat(walked, ' '), table.concat(paired, ' '),
                floats:join(','), list:join(''), JSON.stringify(object),
            }`
        assert.deepEqual(await context.lua(code), [
            [97, 99, true, true, 3],
            'Abc',
            '1=65 2=98 3=99',
            '1=65 2=98 3=99',
            '0,1.5',
            'ab',
            '{"1":"one"}',
        ])
    })

    it('raises what a Lua callback raised, when the error comes back through JS', async () => {
        using context = await createLua()
        const code = `${js}
            local fs = require('node:fs')
            local _, fromJs = pcall(function()
                Array.of('/no/such/file'):forEach(function(file) fs.readFileSync(file) end)
            end)
            local _, fromTable = pcall(function()
                Array.of(1):map(function() error({ code = 'E_BUSY', retry = { after = 3 } }) end)
            end)
            local _, fromString = pcall(function() Array.of(1):map(function() error('plain') end) end)
            return {
                fromJs.name, fromJs.code, instanceof(fromJs, Error),
                type(fromTable), fromTable.code, fromTable.retry.after,
                type(fromString), tostring(fromString):match('plain$'),
            }`
        assert.deepEqual(await context.lua(code), ['Error', 'ENOENT', true, 'table', 'E_BUSY', 3, 'userdata', 'plain'])
    })

    it('calls a Lua function synchronously from JS, with its results', async () => {
        using context = await createLua()
        const code = `${js} local twice = js.callTwice(function(n) return n * 10 end) return { twice[1], twice[2] }`
        assert.deepEqual(await context.lua(code), [10, 20])
    })
})

describe('demoon.each', () => {
    const js = `local js = require(F .. '/js/classes.cjs')\n`

    it('walks maps, sets, arrays, strings and generators', async () => {
        using context = await createLua()
        const code = `${js}
            local seen = {}
            for index, entry in demoon.each(new(Map, { { 'a', 1 }, { 'b', 2 } })) do
                seen[#seen + 1] = index .. entry[1] .. entry[2]
            end
            for _, value in demoon.each(new(Set, { 'x', 'y', 'x' })) do seen[#seen + 1] = value end
            for _, value in demoon.each(js.echo(10, 20)) do seen[#seen + 1] = value end
            for _, value in demoon.each(js.countTo(3)) do seen[#seen + 1] = value end
            for _, char in demoon.each(new(String, 'hé')) do seen[#seen + 1] = char end
            return seen`
        assert.deepEqual(await context.lua(code), ['1a1', '2b2', 'x', 'y', 10, 20, 1, 2, 3, 'h', 'é'])
    })

    it('awaits an asynchronous source, and releases it when the loop is left early', async () => {
        using context = await createLua()
        const code = `${js}
            local log = Array()
            local all, some = {}, {}
            for _, value in demoon.each(js.slowly({ 'a', 'b', 'c' }, log)) do all[#all + 1] = value end
            for index, value in demoon.each(js.slowly({ 'a', 'b', 'c' }, log)) do
                some[#some + 1] = value
                if index == 2 then break end
            end
            local released = #log
            -- A loop that an error leaves tells its source to let go, without waiting for it.
            pcall(function()
                for _ in demoon.each(js.slowly({ 'a', 'b' }, log)) do error('stop') end
            end)
            demoon.sleep(10):await()
            return { table.concat(all), table.concat(some), released, #log }`
        assert.deepEqual(await context.lua(code), ['abc', 'ab', 2, 3])
    })

    it('fails cleanly for an asynchronous source where nothing can be awaited', async () => {
        using context = await createLua()
        const code = `${js}
            local log = Array()
            local failures = {}
            for attempt = 1, 50 do
                local ok, reason = pcall(js.callTwice, function()
                    for _ in demoon.each(js.slowly({ 'a' }, log)) do end
                end)
                if ok or not tostring(reason):find('cannot await inside a synchronous call', 1, true) then
                    failures[#failures + 1] = tostring(reason)
                end
            end
            collectgarbage()
            return failures`
        assert.deepEqual(Object.values(await context.lua(code)), [])
    })

    it('goes on past a value that is nil, and refuses what cannot be iterated', async () => {
        using context = await createLua()
        const code = `${js}
            local count = 0
            for index in demoon.each(js.echo(nil, 1, nil)) do count = index end
            return { count, pcall(demoon.each, 42) }`
        const [count, ok] = await context.lua(code)
        assert.deepEqual([count, ok], [3, false])
    })
})

describe('promises', () => {
    it('awaits at the top level, with :await() and with await()', async () => {
        using context = await createLua()
        assert.equal(await context.lua('return Promise.resolve(41):await() + 1'), 42)
        assert.deepEqual(
            await context.lua('return { await(Promise.resolve("p")), await("plain"), await(nil) == nil }'),
            ['p', 'plain', true],
        )
    })

    it('sleeps', async () => {
        using context = await createLua()
        const elapsed = await context.lua('local t = Date.now() demoon.sleep(30):await() return Date.now() - t')
        assert.ok(elapsed >= 25, `slept ${elapsed}ms`)
    })

    it('has the static side of Promise, taking Lua tables', async () => {
        using context = await createLua()
        const code = `
            local later = function(value, ms) return demoon.sleep(ms):next(function() return value end) end
            local all = Promise.all({ later('a', 5), 'b', later('c', 1) }):await()
            local empty = Promise.all({}):await()
            local settled = Promise.allSettled({ Promise.resolve(1), Promise.reject('no') }):await()
            local any = Promise.any({ Promise.reject('no'), later('any', 1) }):await()
            local race = Promise.race({ later('slow', 30), later('fast', 1) }):await()
            local ok, reason = pcall(function() return Promise.reject('because'):await() end)
            return {
                all[1] .. all[2] .. all[3], #empty, settled[1].status, settled[2].status, settled[2].reason,
                any, race, ok, reason,
            }`
        assert.deepEqual(await context.lua(code), [
            'abc',
            0,
            'fulfilled',
            'rejected',
            'no',
            'any',
            'fast',
            false,
            'because',
        ])
    })

    it('has Promise and Error as the classes they are in JS', async () => {
        using context = await createLua()
        const code = `
            local promise = Promise.new(function(resolve) resolve('made with new') end)
            local created = Promise.create(function(resolve) resolve('made with create') end)
            local deferred = Promise.withResolvers()
            deferred.resolve('deferred')
            local failure = Error.new('with new')
            local ok, thrown = pcall(JSON.parse, '{')
            return {
                promise:await(), created:await(), deferred.promise:await(),
                instanceof(promise, Promise), instanceof(created, Promise), instanceof({}, Promise),
                new(Promise, function(resolve) resolve('helper') end):await(),
                failure.message, Error.create('with create').message, instanceof(failure, Error),
                instanceof(thrown, Error), instanceof(thrown, SyntaxError), instanceof(TypeError.new('t'), Error),
            }`
        assert.deepEqual(await context.lua(code), [
            'made with new',
            'made with create',
            'deferred',
            true,
            true,
            false,
            'helper',
            'with new',
            'with create',
            true,
            true,
            true,
            true,
        ])
        // Nothing was added to the classes themselves.
        assert.equal('create' in Promise, false)
        assert.equal('create' in Error, false)
    })

    it('takes any iterable where a list of promises is expected', async () => {
        using context = await createLua()
        const code = `
            local set = Set.new({ Promise.resolve(1), Promise.resolve(2) })
            local map = Map.new({ { 'a', Promise.resolve('x') } })
            return { Promise.all(set):await():join('+'), Promise.all(map:values()):await():join('+') }`
        assert.deepEqual(await context.lua(code), ['1+2', 'x'])
    })

    it('lets a callback await when it is made async', async () => {
        using context = await createLua()
        const code = `
            local js = require(F .. '/js/classes.cjs')
            local handler = async(function()
                demoon.sleep(5):await()
                return 'done'
            end)
            return js.callLater(handler, 1):await()`
        assert.equal(await context.lua(code), 'done')
    })

    it('says how to fix an await inside a synchronous callback', async () => {
        using context = await createLua()
        const code = `
            local js = require(F .. '/js/classes.cjs')
            return js.callTwice(function() return demoon.sleep(1):await() end)`
        await assert.rejects(context.lua(code), /cannot await inside a synchronous call.*async\(fn\)/)
    })

    it('raises a rejection as an error at the await', async () => {
        using context = await createLua()
        const code = `
            local js = require(F .. '/js/classes.cjs')
            local ok, err = pcall(function() return js.rejects():await() end)
            return { ok, err.message }`
        assert.deepEqual(await context.lua(code), [false, 'rejected'])
    })

    it('raises what an async function raised, not the error it travelled in', async () => {
        using context = await createLua()
        const code = `
            local js = require(F .. '/js/classes.cjs')
            local caught = function(fn)
                local ok, err = pcall(function() return async(fn)():await() end)
                assert(not ok)
                return err
            end
            local fromTable = caught(function() error({ code = 'E_CUSTOM', details = { 1, 2 } }) end)
            local fromString = caught(function() error('plain failure') end)
            local fromJs = caught(function() js.fail() end)
            local fromReject = caught(function() return js.rejects():await() end)
            return {
                type(fromTable), fromTable.code, #fromTable.details,
                type(fromString), tostring(fromString):match('plain failure$'), fromString.traceback ~= nil,
                instanceof(fromJs, RangeError), fromJs.message, fromReject.message,
            }`
        assert.deepEqual(await context.lua(code), [
            'table',
            'E_CUSTOM',
            2,
            'userdata',
            'plain failure',
            true,
            true,
            'out of range',
            'rejected',
        ])
    })

    it('hands the same to catch and to the second function of next', async () => {
        using context = await createLua()
        const code = `
            local failing = async(function() error({ code = 42 }) end)
            local caught = failing():catch(function(err) return type(err) .. err.code end):await()
            local handled = failing():next(nil, function(err) return type(err) .. err.code end):await()
            local passed = Promise.resolve('fine'):next(function(value) return value .. '!' end):await()
            return { caught, handled, passed }`
        assert.deepEqual(await context.lua(code), ['table42', 'table42', 'fine!'])
    })

    it('reports the error of an async function nobody waited for', async () => {
        const errors: unknown[] = []
        using context = await createLua({ onAsyncError: (error) => errors.push(error) })
        await context.lua('setTimeout(async(function() error("lost") end), 1) demoon.sleep(20):await()')
        assert.equal(errors.length, 1)
        assert.match(String((errors[0] as Error).message), /lost/)
    })
})

describe('require: Lua modules', () => {
    it('loads a file once, whatever it is called', async () => {
        using context = await createLua()
        const code = `
            local a = require(F .. '/lua/counter')
            local b = require(F .. '/lua/counter.lua')
            local c = require(F .. '/lua/../lua/counter')
            return { a == b and b == c, a.loads, load_count }`
        assert.deepEqual(await context.lua(code), [true, 1, 1])
    })

    it('tells a module its name and where it is', async () => {
        using context = await createLua()
        const module = await context.lua(`return require(F .. '/lua/counter')`)
        const file = fixture('lua', 'counter.lua')
        assert.equal(module.name, `${fixtures}/lua/counter`)
        assert.equal(module.file, file)
        assert.equal(module.filename, file)
        assert.equal(module.dirname, path.dirname(file))
    })

    it('says where it found a module as a second value, when it has just loaded it', async () => {
        using context = await createLua()
        const code = `
            local _, id = require(F .. '/lua/counter')
            return { id, select('#', require(F .. '/lua/counter')), select('#', require('string')) }`
        assert.deepEqual(await context.lua(code), [fixture('lua', 'counter.lua'), 1, 1])
    })

    it('loads a directory through its init.lua', async () => {
        using context = await createLua()
        assert.equal(await context.lua(`return require(F .. '/lua/pkg').kind`), 'init')
    })

    it('finds dotted names next to the entry script', async () => {
        using context = await createLua()
        assert.equal(await context.demoon.runFile(fixture('lua', 'main.lua'), 'a', 'b'), 'dotted+init+2+true')
    })

    it('resolves a relative name from the file that requires it', async () => {
        using context = await createLua()
        const code = `
            local a, b = require(F .. '/lua/dir-a/main'), require(F .. '/lua/dir-b/main')
            return { a.util, a.bare, b.util }`
        assert.deepEqual(await context.lua(code), ['dir-a', 'dir-a local', 'dir-b'])
    })

    it('knows where a file is after a tail call, and after the file returned', async () => {
        using context = await createLua()
        const code = `
            local tail = require(F .. '/lua/tail')
            return { tail.load('other'), tail.importSibling():await().where }`
        assert.deepEqual(await context.lua(code), ['tail/other', 'tail/sibling'])
    })

    it('skips a shebang and a byte order mark without moving the lines', async () => {
        using context = await createLua()
        assert.equal(await context.lua(`return require(F .. '/lua/shebang')`), 2)
        assert.equal(await context.lua(`return require(F .. '/lua/bom')`), 'bom')
    })

    it('gives true for a module that returns nothing', async () => {
        using context = await createLua()
        assert.deepEqual(await context.lua(`return { require(F .. '/lua/returns-nothing'), side_effect }`), [
            true,
            true,
        ])
    })

    it('refuses a circular require instead of overflowing the stack', async () => {
        using context = await createLua()
        await assert.rejects(
            context.lua(`require(F .. '/lua/cycle-a')`),
            /is required while it is still loading \(circular require\)/,
        )
    })

    it('refuses a circular require that goes through a coroutine or a task, instead of waiting forever', async () => {
        for (const entry of ['cross-a', 'task-a']) {
            using context = await createLua()
            await assert.rejects(
                context.lua(`require(F .. '/lua/${entry}')`),
                /is required while it is still loading \(circular require\)/,
                entry,
            )
        }
    })

    it('finds a Lua module ahead of a Node.js one of the same name, whatever was required before', async () => {
        using context = await createLua()
        const code = `
            local node = require('util')
            local shadowed = require(F .. '/lua/shadow/main')
            return { type(node.inspect), shadowed, require('util') == node, require('node:util') == node }`
        assert.deepEqual(await context.lua(code), ['function', 'the Lua util', true, true])
    })

    it('takes what a module registered in package.loaded when it returns nothing', async () => {
        using context = await createLua()
        const code = `
            local path = F .. '/lua/registers-itself'
            local first, second = require(path), require(path)
            return { type(first), first.registered, first == second }`
        assert.deepEqual(await context.lua(code), ['table', true, true])
    })

    it('reports a syntax error with its file and line', async () => {
        using context = await createLua()
        await assert.rejects(context.lua(`require(F .. '/lua/syntax-error')`), (error: LuaError) => {
            assert.match(error.luaMessage, /error loading module '.*syntax-error':/)
            assert.match(error.luaMessage, /syntax-error\.lua:2: unexpected symbol near <eof>/)
            return true
        })
    })

    it('lets the error of a module through, and loads it again the next time', async () => {
        using context = await createLua()
        const code = `
            local path = F .. '/lua/throws'
            local ok1, err1 = pcall(require, path)
            local ok2, err2 = pcall(require, path)
            return { ok1, ok2, err1, err1 == err2 }`
        const [ok1, ok2, message, same] = await context.lua(code)
        assert.deepEqual([ok1, ok2, same], [false, false, true])
        assert.match(message, /throws\.lua:2: module failure$/)
    })

    it('runs a module once when two tasks ask for it while it awaits', async () => {
        using context = await createLua()
        const code = `
            local load = async(function() return require(F .. '/lua/slow').loads end)
            local loads = Promise.all({ load(), load(), load() }):await()
            return { loads[1], loads[2], loads[3], slow_loads }`
        assert.deepEqual(await context.lua(code), [1, 1, 1, 1])
    })

    it('honours package.loaded and package.preload', async () => {
        using context = await createLua()
        const code = `
            package.preload.virtual = function(name, origin) return { name = name, origin = origin } end
            package.loaded.manual = 'by hand'
            local virtual = require('virtual')
            return { require('string') == string, require('os') == os, virtual.name, virtual.origin,
                require('virtual') == virtual, require('manual') }`
        assert.deepEqual(await context.lua(code), [true, true, 'virtual', ':preload:', true, 'by hand'])
    })

    it('rejects a name that is not a string', async () => {
        using context = await createLua()
        await assert.rejects(context.lua('require(42)'), /bad argument #1 to 'require' \(string expected, got number\)/)
    })

    it('says where it looked for a module it cannot find, at the line that asked', async () => {
        using context = await createLua()
        await assert.rejects(
            context.demoon.runString('\nrequire("./nope")', { name: '@virtual.lua' }),
            (error: LuaError) => {
                assert.match(error.luaMessage, /^virtual\.lua:2: module '\.\/nope' not found:\n\tno file '/)
                return true
            },
        )
    })
})

describe('require: JS modules', () => {
    it('loads CommonJS, JSON and TypeScript files', async () => {
        using context = await createLua()
        const code = `
            local cjs = require(F .. '/js/cjs.cjs')
            local data = require(F .. '/js/data.json')
            local typed = require(F .. '/js/typed.ts')
            return { cjs.answer, cjs.add(1, 2), data.name, #data.list, typed.typed, typed.double(4) }`
        assert.deepEqual(await context.lua(code), [42, 3, 'fixture', 3, 7, 8])
    })

    it('gives the default export of an ES module that has one, and the namespace otherwise', async () => {
        using context = await createLua()
        const code = `
            local greet = require(F .. '/js/esm-default.mjs')
            local named = require(F .. '/js/esm-named.mjs')
            local both = require(F .. '/js/esm-both.mjs')
            return { greet('lua'), named.one + named.two, both.kind, both.named == nil }`
        assert.deepEqual(await context.lua(code), ['hello lua', 3, 'default', true])
    })

    it('reaches every export through import()', async () => {
        using context = await createLua()
        const code = `
            local namespace = import(F .. '/js/esm-both.mjs'):await()
            local os = import('node:os'):await()
            local package = import('fake-esm'):await()
            return { namespace.default.kind, namespace.named, os.EOL == '\\n' or os.EOL == '\\r\\n', package.named }`
        const result = await context.demoon.runString(`local F = ...\n${code}`, {
            name: `@${fixture('lua', 'virtual.lua')}`,
            args: [fixtures],
        })
        assert.deepEqual(result, ['default', 'named', true, 'fake-esm named'])
    })

    it('awaits a module with a top level await', async () => {
        using context = await createLua()
        assert.equal(await context.lua(`return require(F .. '/js/esm-tla.mjs')`), 'awaited')
    })

    it('tries the extensions Node does not', async () => {
        using context = await createLua()
        assert.equal(await context.lua(`return require(F .. '/js/implicit').extension`), 'mjs')
    })

    it('loads Node.js builtins, with and without the prefix', async () => {
        using context = await createLua()
        const code = `
            local a, b = require('node:path'), require('path')
            return { a == b, a.join('x', 'y'), type(require('fs/promises').readFile), require('events').EventEmitter ~= nil }`
        assert.deepEqual(await context.lua(code), [true, path.join('x', 'y'), 'function', true])
    })

    it('loads packages from node_modules: CommonJS, ES modules, import only, dotted and scoped names', async () => {
        using context = await createLua()
        const result = await context.demoon.runString(
            `
            local esm = require('fake-esm')
            return {
                require('fake-cjs').name, require('fake-cjs/sub').name, esm(), require('fake-import-only').name,
                require('fake.dotted').name, require('@scope/pkg').name, require('fake-cjs') == require('fake-cjs'),
            }`,
            { name: `@${fixture('lua', 'virtual.lua')}` },
        )
        assert.deepEqual(result, [
            'fake-cjs',
            'fake-cjs/sub',
            'fake-esm default',
            'fake-import-only',
            'fake.dotted',
            '@scope/pkg',
            true,
        ])
    })

    it('makes a module that is a function callable and indexable', async () => {
        using context = await createLua()
        const code = `
            local EventEmitter = require('events')
            local emitter = EventEmitter.new()
            return { instanceof(emitter, EventEmitter.EventEmitter), type(EventEmitter.defaultMaxListeners), type(EventEmitter) }`
        assert.deepEqual(await context.lua(code), [true, 'number', 'userdata'])
    })

    it('mixes Lua and JS modules', async () => {
        using context = await createLua()
        assert.deepEqual(await context.lua(`local m = require(F .. '/lua/uses-js') return { m.sep, m.answer }`), [
            path.sep,
            42,
        ])
    })

    it('resolves without loading', async () => {
        using context = await createLua()
        const code = `
            local lua, luaKind = demoon.resolve(F .. '/lua/counter')
            local js, jsKind = demoon.resolve('./cjs.cjs', F .. '/js/anything.lua')
            local builtin = demoon.resolve('node:fs')
            return { lua, luaKind, js, jsKind, builtin, load_count == nil, pcall(demoon.resolve, './nope') }`
        const [lua, luaKind, js, jsKind, builtin, untouched, found] = await context.lua(code)
        assert.deepEqual(
            [lua, luaKind, js, jsKind, builtin, untouched, found],
            [fixture('lua', 'counter.lua'), 'lua', fixture('js', 'cjs.cjs'), 'js', 'node:fs', true, false],
        )
    })
})

describe('inspect', () => {
    it('renders tables with sorted keys, on one line when they fit', async () => {
        using context = await createLua()
        const code = `return demoon.inspect({ 1, 'two', b = true, a = { x = 1.5 }, ['needs quotes'] = print ~= nil, [10] = 'ten' })`
        assert.equal(
            await context.lua(code),
            `{ 1, "two", [10] = "ten", a = { x = 1.5 }, b = true, ["needs quotes"] = true }`,
        )
    })

    it('breaks long tables over lines, cuts cycles and stops at the depth it is given', async () => {
        using context = await createLua()
        const code = `
            local t = { name = string.rep('x', 70), nested = { deeper = { deepest = { 1 } } } }
            t.self = t
            return demoon.inspect(t, { depth = 2 })`
        assert.equal(
            await context.lua(code),
            `{\n  name = "${'x'.repeat(70)}",\n  nested = { deeper = {...} },\n  self = <cycle>\n}`,
        )
    })

    it('escapes strings, honours __tostring and shows JS values as Node does', async () => {
        using context = await createLua()
        assert.equal(await context.lua(`return demoon.inspect('a"b\\n\\0')`), `"a\\"b\\n\\000"`)
        assert.equal(
            await context.lua(
                `return demoon.inspect(setmetatable({}, { __tostring = function() return 'custom' end }))`,
            ),
            'custom',
        )
        assert.equal(
            await context.lua(`return demoon.inspect({ map = new(Map, { { 'k', 1 } }) })`),
            `{ map = Map(1) { 'k' => 1 } }`,
        )
        assert.equal(
            await context.lua(`return demoon.inspect(nil) .. demoon.inspect(12) .. demoon.inspect({})`),
            'nil12{}',
        )
    })
})

describe('Demoon', () => {
    it('runs a file with arguments and resolves to what it returns', async () => {
        await using demoon = await Demoon.create()
        assert.equal(await demoon.runFile(fixture('lua', 'shebang.lua')), 2)
    })

    it('fails with a LuaError that says what kind of failure it was', async () => {
        await using demoon = await Demoon.create()
        await assert.rejects(demoon.runFile(fixture('lua', 'syntax-error.lua')), (error: LuaError) => {
            assert.ok(error instanceof LuaError)
            assert.equal(error.code, LuaReturn.ErrorSyntax)
            return true
        })
        await assert.rejects(demoon.runFile(fixture('lua', 'no-such-file.lua')), (error: LuaError) => {
            assert.equal(error.code, LuaReturn.ErrorFile)
            assert.match(error.luaMessage, /^cannot open .*no-such-file\.lua: No such file or directory$/)
            return true
        })
        await assert.rejects(demoon.runString('return +', { name: '=snippet' }), (error: LuaError) => {
            assert.equal(error.code, LuaReturn.ErrorSyntax)
            assert.match(error.luaMessage, /^snippet:1:/)
            return true
        })
        await assert.rejects(demoon.runFile(fixture('lua', 'throws.lua')), (error: LuaError) => {
            assert.equal(error.code, LuaReturn.ErrorRun)
            assert.match(error.luaMessage, /throws\.lua:2: module failure$/)
            assert.match(error.traceback ?? '', /in main chunk/)
            return true
        })
    })

    it('resolves to null for null and to undefined for nil and for nothing', async () => {
        await using demoon = await Demoon.create()
        assert.equal(await demoon.runString('return null'), null)
        assert.equal(await demoon.runString('return nil'), undefined)
        assert.equal(await demoon.runString('local nothing'), undefined)
        assert.equal(await demoon.runString('return async(function() return null end)():await() == null'), true)
    })

    it('says so when it is given a directory to run', async () => {
        await using demoon = await Demoon.create()
        await assert.rejects(demoon.runFile(fixture('lua')), (error: LuaError) => {
            assert.match(error.luaMessage, /^cannot (read|open) .*lua: /)
            return true
        })
    })

    it('passes arguments to a string, and gets and sets globals', async () => {
        await using demoon = await Demoon.create()
        demoon.set('factor', 3)
        assert.equal(
            await demoon.runString('local a, b = ... result = (a + b) * factor return result', { args: [1, 2] }),
            9,
        )
        assert.equal(demoon.get('result'), 9)
    })

    it('builds the arg table the way lua does', async () => {
        await using demoon = await Demoon.create()
        demoon.setArgs('script.lua', ['one', 'two'], ['demoon', '-i'])
        assert.deepEqual(await demoon.runString('return { arg[-2], arg[-1], arg[0], arg[1], arg[2], #arg }'), [
            'demoon',
            '-i',
            'script.lua',
            'one',
            'two',
            2,
        ])
    })

    it('requires modules from JS', async () => {
        await using demoon = await Demoon.create()
        assert.equal((await demoon.require(fixture('lua', 'pkg'))).kind, 'init')
        assert.equal((await demoon.require('node:path')).sep, path.sep)
        await assert.rejects(demoon.require('./definitely-not-here'), /module '\.\/definitely-not-here' not found/)
    })

    it('reports the files a program loads', async () => {
        const files: string[] = []
        await using demoon = await Demoon.create({ onLoad: (file) => files.push(file) })
        await demoon.runFile(fixture('lua', 'uses-js.lua'))
        assert.deepEqual(files, [fixture('lua', 'uses-js.lua'), fixture('js', 'cjs.cjs')])
    })

    it('hands the limits to wasmoon', async () => {
        await using demoon = await Demoon.create({ state: { limits: { timeout: 30 } } })
        await assert.rejects(demoon.runString('while true do end'), LuaTimeoutError)
        assert.equal(await demoon.runString('return "still usable"'), 'still usable')
    })

    it('sees the real filesystem and environment', async () => {
        await using demoon = await Demoon.create({ env: { DEMOON_TEST: 'yes' } })
        assert.equal(await demoon.runString('return os.getenv("DEMOON_TEST")'), 'yes')
        const first = await demoon.runString('return io.open(..., "r"):read("l")', {
            args: [fixture('js', 'data.json')],
        })
        assert.equal(first, '{ "name": "fixture", "list": [1, 2, 3] }')
    })
})
