#!/usr/bin/env demoon
-- A tour of what Lua can do with JavaScript at hand. Every section prints what it shows.
--
--   demoon tour.lua

local function section(title)
    print('\n== ' .. title .. ' ==')
end

--------------------------------------------------------------------------------------------------
section('Globals')
--------------------------------------------------------------------------------------------------

-- What Lua does not define is looked up in JavaScript: console, JSON, Math, URL, fetch, process...
console.log('console.log takes Lua values:', { 1, 2, 3 }, { language = 'Lua' })
print('Math.max:', Math.max(3, 9, 4), '  math.max:', math.max(3, 9, 4))
print('JSON:', JSON.stringify({ name = 'demoon', tags = { 'lua', 'node' } }))

--------------------------------------------------------------------------------------------------
section('Objects and classes')
--------------------------------------------------------------------------------------------------

-- A JS object is used in place, through a proxy: a field is a field, a method is called with `:`.
local url = URL.new('https://example.com/search?q=lua&page=2')
print(url.hostname, url.searchParams:get('q'), tonumber(url.searchParams:get('page')) + 1)
url.searchParams:set('page', 3)
print(tostring(url))

-- `Class.new(...)` constructs, and so does `new(Class, ...)`.
local map = Map.new()
map:set('answer', 42)
print('Map:', map:get('answer'), map.size, instanceof(map, Map), typeof(map))

local date = new(Date, Date.UTC(2026, 0, 15))
print(date:toISOString(), date:getUTCFullYear())

--------------------------------------------------------------------------------------------------
section('Tables, arrays and null')
--------------------------------------------------------------------------------------------------

-- A JS array counts from 1 here, and works with # and ipairs.
local parts = JSON.parse('["a", "b", "c"]')
print('length:', #parts, 'first:', parts[1], 'joined:', parts:join('+'))
for index, part in ipairs(parts) do
    io.write(index, '=', part, ' ')
end
print()

-- A Lua table becomes an array or an object by its keys. An empty one is an object, so an empty
-- array has to be asked for.
print(JSON.stringify({ list = { 1, 2 }, object = { a = 1 }, empty = {}, emptyList = Array() }))

-- nil is undefined, and `null` is null: one is "not there", the other is "there, and empty".
local row = JSON.parse('{ "name": "Ada", "email": null }')
print('email is null:', row.email == null, '  phone is nil:', row.phone == nil)
print(JSON.stringify({ email = null, phone = nil }))

--------------------------------------------------------------------------------------------------
section('Iterating')
--------------------------------------------------------------------------------------------------

-- demoon.each walks anything JS can iterate, giving a count and a value.
local set = Set.new({ 'lua', 'js', 'lua' })
for index, value in demoon.each(set) do
    print(index, value)
end
for _, entry in demoon.each(Map.new({ { 'one', 1 }, { 'two', 2 } })) do
    print(entry[1], '->', entry[2])
end

--------------------------------------------------------------------------------------------------
section('Functions, both ways')
--------------------------------------------------------------------------------------------------

-- A Lua function is a callback wherever JS wants one.
local numbers = Array.from({ 5, 3, 8, 1 })
numbers:sort(function(a, b) return a - b end)
print('sorted by a Lua comparator:', numbers:join(' '))
print('mapped by a Lua function:', numbers:map(function(n) return n * n end):join(' '))

-- It keeps its identity, so what was added can be removed.
local EventEmitter = require('node:events')
local emitter = EventEmitter.new()
local function onTick(count) print('tick', count) end
emitter:on('tick', onTick)
emitter:emit('tick', 1)
emitter:off('tick', onTick)
print('listeners left:', emitter:listenerCount('tick'))

--------------------------------------------------------------------------------------------------
section('Errors')
--------------------------------------------------------------------------------------------------

-- What JS throws, pcall catches. The error keeps its name, its message and its fields.
local ok, failure = pcall(JSON.parse, '{ not json')
print(ok, failure.name, failure.message)

local fs = require('node:fs')
ok, failure = pcall(fs.readFileSync, '/no/such/file')
print(ok, failure.code, instanceof(failure, Error))

-- And what Lua raises, JS catches: a promise is rejected, a callback throws.
local rejected = Promise.create(function() error('raised in Lua') end)
print(pcall(function() return rejected:await() end))

--------------------------------------------------------------------------------------------------
section('Await')
--------------------------------------------------------------------------------------------------

-- A promise is awaited where it is, with no keyword on the function around it.
local started = performance.now()
demoon.sleep(50):await()
print(('slept for about %d ms'):format((performance.now() - started) // 10 * 10))

-- `async` turns a function into one that returns a promise, to start work without waiting for it.
local slowly = async(function(value, delay)
    demoon.sleep(delay):await()
    return value
end)
started = performance.now()
local results = Promise.all({ slowly('a', 60), slowly('b', 40), slowly('c', 20) }):await()
print(results:join(''), ('three waits at once took about %d ms'):format((performance.now() - started) // 20 * 20))

print('the fastest:', Promise.race({ slowly('tortoise', 50), slowly('hare', 5) }):await())

-- A callback that awaits has to be `async` too, because JS will not wait for it otherwise.
local done = Promise.withResolvers()
setTimeout(async(function()
    demoon.sleep(10):await()
    done.resolve('the timer awaited')
end), 10)
print(done.promise:await())

--------------------------------------------------------------------------------------------------
section('The rest of Node.js')
--------------------------------------------------------------------------------------------------

local crypto = require('node:crypto')
local zlib = require('node:zlib')
local text = ('Lua and Node.js. '):rep(64)
local packed = zlib.gzipSync(text)
print(('sha256 %s…'):format(crypto.createHash('sha256'):update(text):digest('hex'):sub(1, 16)))
print(('%d bytes gzip to %d, and back to %d'):format(#text, packed.length, #zlib.gunzipSync(packed):toString()))
print(('%s, %d CPUs, pid %d'):format(process.platform, require('node:os').availableParallelism(), process.pid) ~= nil)
