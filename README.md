[![CI](https://github.com/ceifa/demoon/actions/workflows/ci.yml/badge.svg)](https://github.com/ceifa/demoon/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/demoon.svg)](https://npmjs.com/package/demoon)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

# demoon

**Lua + Node.js.** Write Lua, and `require` anything Node.js can load.

Lua is a small language with a small standard library: files and strings, and not much else.
demoon keeps the language and borrows the ecosystem. It runs the reference Lua 5.5, compiled to
WebAssembly by [wasmoon](https://github.com/ceifa/wasmoon), inside Node.js, with the whole of
Node.js and npm one `require` away.

```lua
local http = require('node:http')        -- a module of Node.js
local chalk = require('chalk')           -- a package from node_modules
local quotes = require('./quotes')       -- a Lua file next to this one

local server = http.createServer(async(function(req, res)
    -- A promise is awaited where it is, with no keyword on the functions around it.
    local weather = fetch('https://api.example.com/weather'):await():json():await()

    res:writeHead(200, { ['content-type'] = 'application/json' })
    res['end'](JSON.stringify({ path = req.url, weather = weather, quote = quotes.random() }))
end))

server:listen(8080, function()
    print(chalk.green('listening on'), 'http://localhost:8080')
end)
```

```sh
$ demoon server.lua
```

## Contents

- [Install](#install)
- [The command line](#the-command-line)
- [Modules](#modules)
- [JavaScript from Lua](#javascript-from-lua)
- [Async](#async)
- [Errors](#errors)
- [The `demoon` table](#the-demoon-table)
- [Things to know](#things-to-know)
- [Embedding in a JS program](#embedding-in-a-js-program)
- [Examples](#examples)
- [Coming from 0.x](#coming-from-0x)
- [Development](#development)

## Install

demoon needs [Node.js](https://nodejs.org) 26 or newer, on Linux, macOS or Windows. There is no Lua
to install.

```sh
$ npm install -g demoon@next    # as a command
$ npm install demoon@next       # or in a project, for `npx demoon` and package.json scripts
```

## The command line

```
usage: demoon [options] [script [args]]

Options:
  -e, --eval <code>      execute a string of Lua code
  -l, --require <mod>    require a module into a global of the same name
                         (or -l name=mod to choose the global)
  -i, --interactive      enter the REPL after running the script
  -w, --watch            restart the script when a file it loaded changes
  -W                     turn Lua warnings on
  -v, --version          show version information
  -h, --help             show this help
  --                     stop handling options
  -                      execute stdin and stop handling options
```

```sh
$ demoon app.lua one two            # run a file; it receives "one" and "two" as ...
$ demoon -e 'print(os.date())'      # run a string
$ demoon -l fs -e 'print(#fs.readdirSync("."))'
$ echo 'print(1 + 1)' | demoon      # run what is piped in
$ demoon --watch server.lua         # run, and run again on every change
$ demoon                            # a REPL
```

The script's arguments are in `...` and in the global `arg`, as in the `lua` command: the script
at `arg[0]`, its arguments from `arg[1]` on, the options before it at negative indices.

A script can also be its own command:

```lua
#!/usr/bin/env demoon
print('Hello,', ... or 'world')
```

```sh
$ chmod +x hello.lua && ./hello.lua Lua
Hello,	Lua
```

The process ends the way a Node.js one does: when the script is done and nothing is left to wait
for, with the code given to `os.exit`, or with 1 after an error nobody caught.

### REPL

```
$ demoon
Welcome to demoon v1.0.0 (Lua 5.5, Node.js v26.0.0).
Type ".help" for more information.
> 1 + 1
2
> os = require('node:os')
> os.cpus()[1].model
"Apple M4"
> fetch('https://example.com'):await().status
200
> function double(n)
>>   return n * 2
>> end
> double(21), { answer = 42 }
42	{ answer = 42 }
```

An expression prints its values; anything else runs as a statement. Unfinished input continues on
the next line, <kbd>Tab</kbd> completes globals and fields (Lua's and JS's alike), promises can be
awaited at the prompt, and the history is kept in `~/.demoon_history` (or `$DEMOON_HISTORY`).
<kbd>Ctrl</kbd>+<kbd>C</kbd> stops the line that is running, whether it is waiting for something or
stuck in a loop, and leaves the session as it was.

### Watch mode

`demoon --watch app.lua` restarts the program whenever a file it loaded changes: the script, every
Lua file it required, and every local JS file, including the ones other JS files import. Packages
from `node_modules` are not watched.

## Modules

One `require` loads everything. What a name means depends on its shape:

| `require(...)`                         | loads                                                              |
| -------------------------------------- | ------------------------------------------------------------------ |
| `'./x'`, `'../x'`, `'/abs/x'`          | a file, relative to the file that requires it: `x`, `x.lua`, `x/init.lua`, then whatever Node.js makes of it (`x.js`, `x.json`, `x/index.js`, ...) and `x.mjs`, `x.cjs`, `x.ts` |
| `'node:fs'`                            | a module of Node.js                                                |
| `'lib.util'`, `'util'`                 | a Lua module, dots being directories as in Lua: next to the requiring file, next to the script the program started with, then along `package.path` |
| `'fs'`, `'express'`, `'@scope/pkg'`    | if no Lua module has that name: a module of Node.js, or a package from `node_modules`, looked up from the requiring file upwards |

So a Lua file wins over a JS one of the same name, and a name Lua already knows stays Lua's:
`require('os')` is Lua's `os`, `require('node:os')` is Node's.

```lua
local Greeter = require('./greeter')          -- greeter.lua
local geometry = require('./geometry.cjs')    -- CommonJS: its module.exports
local slugify = require('./slugify.mjs')      -- an ES module: its default export...
local settings = require('./settings.json')   -- JSON
local temperature = require('./units.ts')     -- TypeScript, types stripped by Node.js
local z = require('zod')                      -- npm
```

- **ES modules.** `require` gives the default export of an ES module that has one, as
  `import x from` would, and its namespace otherwise. For the named exports of a module that also
  has a default, there is `import`, which is JS's dynamic `import()`: a promise of the whole
  namespace.

    ```lua
    local chalk = require('chalk')                  -- the default export
    local Chalk = import('chalk'):await().Chalk     -- a named one
    ```

    Modules with a top level `await`, and packages that can only be `import`ed, are loaded with
    `import` behind the scenes; `require` returns when they are ready.

- **Lua modules** are files that return a value, as always. A module receives its name and its
  path in `...`, is loaded once whatever it was called by, and a module that requires itself
  through others is an error instead of a stack overflow.

- **`__filename` and `__dirname`** are the absolute path of the current file and of its
  directory, as in a CommonJS module. `demoon.main` is the path of the script the program
  started with, so `if demoon.main == __filename then` tells a file that it is being run rather
  than required.

- **`package.loaded`, `package.preload` and `package.path`** work as they do in Lua.

## JavaScript from Lua

### Globals

Whatever Lua does not define is looked up in JavaScript: `console`, `JSON`, `Math`, `Date`, `URL`,
`fetch`, `process`, `Buffer`, `setTimeout`, `structuredClone`, `Intl`, and everything else on
`globalThis`. Assigning a global creates a Lua global and leaves JavaScript alone.

```lua
console.log('console.log takes Lua values:', { 1, 2, 3 }, { language = 'Lua' })
print(Math.max(3, 9, 4), JSON.stringify({ name = 'demoon', tags = { 'lua', 'node' } }))
setTimeout(function() print('later') end, 100)
```

A few more are there to say what Lua has no syntax for:

| Global                    | JavaScript                            |
| ------------------------- | ------------------------------------- |
| `new(Class, ...)`         | `new Class(...)`; so is `Class.new(...)` |
| `typeof(value)`           | `typeof value`                        |
| `instanceof(value, Class)`| `value instanceof Class`              |
| `null`                    | `null`                                |
| `async(fn)`, `await(value)` | see [Async](#async)                 |
| `import(name)`            | `import(name)`                        |

### Values

Most values mean the same on both sides. This is what happens to the rest:

| Lua                            | in JavaScript                                         |
| ------------------------------ | ----------------------------------------------------- |
| `nil`                          | `undefined`                                           |
| `null`                         | `null`                                                |
| a table with keys `1..n`       | a new array                                           |
| any other table, an empty one included | a new object                                  |
| a function                     | a function, the same one every time                   |

| JavaScript                     | in Lua                                                |
| ------------------------------ | ----------------------------------------------------- |
| `undefined`                    | `nil`                                                 |
| `null`                         | `null`, which is not `nil` and is true in a condition |
| an object, an array            | itself, behind a proxy: nothing is copied             |
| a function                     | a function                                            |
| a class                        | itself: call it, read its statics, construct it with `.new` |
| a promise                      | itself, with `:await()`, `:next()`, `:catch()` and `:finally()` |
| an `Error`                     | itself, with its `name`, `message`, `stack` and own properties |

A JS object in Lua is the object itself, not a copy: fields are read and written in place, and it
goes back to JavaScript as the very same object. A method is called with `:` as in Lua, or with
`.` as in JS: `list:push(1)` and `list.push(1)` are the same call. Either way the method runs on
the object it was read from, and what is in the parentheses are its arguments.

```lua
local url = URL.new('https://example.com/search?q=lua&page=2')
print(url.hostname, url.searchParams:get('q'))      --> example.com   lua
url.searchParams:set('page', 3)
print(tostring(url))                                --> https://example.com/search?q=lua&page=3

local list = JSON.parse('["a", "b", "c"]')
print(#list, list[1], list:join('+'))               --> 3   a   a+b+c
for index, value in ipairs(list) do print(index, value) end
```

An array is indexed from 1 on the Lua side, like everything else there, and works with `#` and
`ipairs`. `pairs` walks the keys of an object. For Maps, Sets, generators and streams there is
[`demoon.each`](#the-demoon-table). A `Buffer` and a typed array are numbered from 1 too:
`buffer[1]` is its first byte, and `for i = 1, #buffer` walks all of it.

A JS function always returns one value to Lua, `nil` when it returned `undefined`.

A table going the other way is copied, every time it crosses. That is what makes
`fetch(url, { method = 'POST' })` and `res:json({ ok = true })` just work, and it is why a big
table that is handed to JS over and over is better turned into a JS value once:

```lua
local options = Array.from(hugeLuaList)   -- copied here, once
for _ = 1, 10000 do pick(options) end     -- and passed by reference from then on
```

### Functions

A Lua function is a callback wherever JS wants one, and a JS function is called like any other.

```lua
local numbers = Array.from({ 5, 3, 8, 1 })
numbers:sort(function(a, b) return a - b end)
print(numbers:map(function(n) return n * n end):join(' '))   --> 1 9 25 64
```

Three things make that hold up against real libraries:

- **A function keeps its identity.** The same Lua function is the same JS function every time,
  so what was added can be removed: `emitter:on('tick', handler)` and later
  `emitter:off('tick', handler)`. A function handed to JS and handed back is the function it was.

- **A function knows its arity.** `fn.length`, seen from JS, is the number of parameters the Lua
  function declares, which is how Express tells an error handler from a middleware:

    ```lua
    app:use(function(err, req, res, next)   -- four parameters: an error handler
        res:status(500):json({ error = tostring(err) })
    end)
    ```

- **A function can receive `this`**, when a JS API insists on passing something that way.
  `demoon.method(fn)` is a function that calls `fn` with its `this` as the first argument:

    ```lua
    Handlebars.registerHelper('shout', demoon.method(function(context, options)
        return options.fn(context):upper()
    end))
    ```

A method whose name is a Lua keyword is reached by its name as a string: `res['end']()`.

## Async

A promise is awaited with `:await()`. It stops the script until the promise settles, lets Node.js
get on with everything else, and returns the value. No keyword is needed on the function around
it, or on the ones that call that one.

```lua
local function getJson(url)
    local response = fetch(url):await()
    if not response.ok then error(url .. ' answered ' .. response.status) end
    return response:json():await()
end

local user = getJson('https://api.example.com/users/1')
print(user.name)
```

`:await()` works at the top level of a script, inside any function it calls, inside `pcall`,
inside a coroutine. `await(value)` does the same for a promise and returns anything else as it
is, like the `await` of JS.

### Functions that JS calls

The one place `:await()` does not work is inside a function that JavaScript calls and expects an
answer from right away: a timer, an event listener, a callback of `array:map`. Such a function
has to be made asynchronous, exactly like in JS:

```lua
setTimeout(function()
    demoon.sleep(100):await()   -- error: cannot await inside a synchronous call
end, 1000)

setTimeout(async(function()     -- async(fn): a function that returns a promise
    demoon.sleep(100):await()
    print('later')
end), 1000)
```

`async(fn)` returns a function that starts `fn` and returns a promise of its result at once. Only
the function at the edge needs it; everything it calls is ordinary Lua. HTTP handlers, event
listeners and commander actions that wait for something are written this way.

It is also how to start work without waiting for it:

```lua
local fetchJson = async(function(url)
    return fetch(url):await():json():await()
end)

-- Both requests are on their way before either has answered.
local both = Promise.all({ fetchJson(first), fetchJson(second) }):await()
print(both[1].name, both[2].name)
```

### Promise

`Promise` is the JS class, so everything it has is there: `Promise.new(function(resolve, reject)
... end)`, `Promise.resolve`, `Promise.reject`, `Promise.withResolvers`, and `all`, `allSettled`,
`any` and `race`, which take a Lua table. A promise has `:next(onFulfilled, onRejected)` (`then` is
a keyword in Lua), `:catch(fn)` and `:finally(fn)`, and the functions given to them can await.

```lua
local done = Promise.withResolvers()
server:once('listening', done.resolve)
done.promise:await()

local winner = Promise.race({ fetch(mirror1), fetch(mirror2) }):await()
```

### Iterating

`demoon.each` is `ipairs` for anything JS can iterate, and waits for each value when the source
is asynchronous, which makes it the `for await` of Lua:

```lua
for _, entry in demoon.each(map) do print(entry[1], entry[2]) end   -- a Map: [key, value]
for index, value in demoon.each(set) do print(index, value) end

local readline = require('node:readline')
local lines = readline.createInterface({ input = fs.createReadStream('big.log') })
for number, line in demoon.each(lines) do    -- one line at a time, however big the file
    if line:find('ERROR') then print(number, line) end
end
```

Leaving the loop early, with `break` or an error, releases the source.

## Errors

What JavaScript throws, `pcall` catches. The error is the JS error, with its fields:

```lua
local ok, err = pcall(JSON.parse, '{ not json')
print(ok, err.name, err.message)     --> false   SyntaxError   Expected property name or '}' ...

local ok, err = pcall(fs.readFileSync, '/no/such/file')
print(err.code, instanceof(err, Error))   --> ENOENT   true
```

A rejected promise raises its reason at the `:await()`. What a Lua function raises, JavaScript
catches: a callback throws, an `async` function rejects its promise. To JS code such an error is
a `LuaError`, with the message in `err.message`, what was raised in `err.luaValue` and the Lua
traceback in `err.traceback`.

When the error finds its way back into Lua, it is what was raised again, whichever way it came:
out of a JS function that called a Lua callback, out of a promise, into an Express error handler
written in Lua. A table is the very table that was raised, metatable and all, and a JS error is
that error.

```lua
local Busy = { __tostring = function(self) return 'busy, retry in ' .. self.retryAfter end }
local task = async(function() error(setmetatable({ code = 'E_BUSY', retryAfter = 3 }, Busy)) end)

local ok, failure = pcall(function() return task():await() end)
print(ok, failure.code, getmetatable(failure) == Busy, failure)   --> false   E_BUSY   true   busy, retry in 3
```

A string that was raised stays inside the `LuaError`, which reads as the string and still has the
traceback.

An error nobody catches ends the program with exit code 1, after printing what a Lua programmer
expects to see, whichever language it came from:

```
$ demoon app.lua
demoon: Error: ENOENT: no such file or directory, open 'config.json'
stack traceback:
	lib/config.lua:6: in field 'load'
	app.lua:3: in main chunk
js stack:
    at Object.readFileSync (node:fs:539:20)
```

That includes errors in callbacks and in `async` functions that nothing was waiting for, which
would otherwise go unnoticed.

## The `demoon` table

| Field                          | What it is                                                                 |
| ------------------------------ | -------------------------------------------------------------------------- |
| `demoon.version`               | the version of demoon                                                      |
| `demoon.versions`              | `{ demoon, wasmoon, lua, node }`                                           |
| `demoon.main`                  | the absolute path of the script the program started with, or `nil`         |
| `demoon.sleep(ms)`             | a promise that resolves after `ms` milliseconds                            |
| `demoon.each(iterable)`        | an iterator over anything JS can iterate, for `for index, value in`        |
| `demoon.method(fn)`            | a JS function that calls `fn` with its `this` as the first argument        |
| `demoon.inspect(value, opts?)` | a readable rendering of any value; `opts.depth` (4), `opts.indent`, `opts.width` |
| `demoon.resolve(name, from?)`  | what `require(name)` would load, without loading it: a path or a builtin's name, and `'lua'` or `'js'` |

`require('demoon')` returns the same table.

```lua
print(demoon.inspect({ 1, 2, name = 'x', nested = { list = { true, false } } }))
--> { 1, 2, name = "x", nested = { list = { true, false } } }
```

`print` itself shows a JS object the way Node.js would, instead of `[object Object]`.

## Things to know

The two languages disagree in a few places. None is hard, and each will get you once.

- **An empty table is an object, not an array.** There is nothing in `{}` to go by. When an empty
  array is what JS should get, say so: `Array()`, or `Array.from(list)` for a list that may or may
  not be empty.

    ```lua
    JSON.stringify({ tags = {} })                 -- {"tags":{}}
    JSON.stringify({ tags = Array() })            -- {"tags":[]}
    JSON.stringify({ tags = Array.from(found) })  -- an array, however many were found
    ```

- **`null` is not `nil`, and it is true.** `nil` is JS's `undefined`: not there. `null` is JS's
  `null`: there, and empty. A field that came from JSON as `null` passes an `if`:

    ```lua
    local row = JSON.parse('{ "name": "Ada", "email": null }')
    if row.email then print('wrong: null is a value') end
    if row.email ~= null then print('has an email') end
    print(row.phone == nil)                           --> true: no such field
    print(JSON.stringify({ a = null, b = nil }))      --> {"a":null}
    ```

- **The keys of a table have no order**, so the object it becomes has whichever order the table
  was walked in, and that changes from run to run. `JSON.stringify` output is correct but not
  stable; sort the keys with a replacer when it has to be.

- **A table is copied when it crosses; a JS object is not.** JS code that fills in an object it
  was given fills in the copy. Pass a JS object (`Object()`, `Array()`, `Map.new()`) when the
  point is to get something back in it.

- **Lua's globals come first.** `string`, `table`, `math`, `os`, `io`, `print`, `require`,
  `type`, `load` and the rest are Lua's. JS's own are reachable through `globalThis` when a name
  clashes.

- **`type()` of a JS value** is `'userdata'` for an object, an array or a promise, and
  `'function'` for a function. A class can be either. `typeof` and `instanceof` say what a value
  is to JS.

- **Output is unbuffered and synchronous**, so `io.write` and `console.log` come out in the order
  they were called, and none of it is lost when the program ends. `os.exit` exits at once, like
  `process.exit`, after writing out the files Lua still has open.

- **Calls between Lua and JS nest up to 200 deep.** A Lua function that JS calls, which calls
  JS, which calls a Lua function, and so on: a recursion that goes through a JS callback at every
  level. Past 200, the call raises a "stack overflow" error that `pcall` catches, as Lua's own
  limit on nested C calls does.

- **C modules cannot be loaded.** Lua runs as WebAssembly, so LuaRocks packages written in C are
  out of reach; the ones written in Lua work, and Node.js usually has the rest.

## Embedding in a JS program

The runtime behind the command is a library:

```js
import { Demoon } from 'demoon'

await using demoon = await Demoon.create()

demoon.set('greet', (name) => `Hello, ${name}!`)
const result = await demoon.runString(`
    local os = require('node:os')
    return greet(os.userInfo().username)
`)
console.log(result)

await demoon.runFile('plugin.lua', 'argument')   // resolves to what the file returns
const config = await demoon.require('./config')  // as Lua would require it
```

| Member                                   |                                                                      |
| ---------------------------------------- | -------------------------------------------------------------------- |
| `Demoon.create(options?)`                | loads Lua and prepares a state                                       |
| `demoon.runFile(file, ...args)`          | runs a file; resolves to the first value it returns                  |
| `demoon.runString(code, { name, args })` | runs code; resolves to the first value it returns                    |
| `demoon.require(name)`                   | requires a module the way Lua code in the current directory would    |
| `demoon.get(name)`, `demoon.set(name, value)` | reads and writes Lua globals                                    |
| `demoon.setArgs(script, args, options)`  | fills the global `arg` table                                         |
| `demoon.state`, `demoon.runtime`         | the wasmoon `LuaState` and `LuaRuntime`, for everything else: `defineClass`, limits, the garbage collector... |
| `demoon.close()`                         | frees the state; also what `await using` does                        |

Options: `env` (what `os.getenv` reads, by default the process's own), `onAsyncError` (called with
the error of an `async` function nobody waited for), `onLoad` (called with each local file a
`require` loads) and `state` (wasmoon's `limits`, `memory`, `gc` and `onWarn`, to cap what a
script may use). `formatError(error, { colors })` renders an error the way the command line does.

The state sees the real filesystem and can load any module: it is a runtime, not a sandbox. To
run code you do not trust, use [wasmoon](https://github.com/ceifa/wasmoon) directly.

## Examples

[`examples/`](examples) has programs of a realistic size, each built on a handful of npm packages:

| Example                                   | What it is                                               | Built with                                                        |
| ----------------------------------------- | -------------------------------------------------------- | ----------------------------------------------------------------- |
| [`basics`](examples/basics)               | a tour of the language bridge, modules, files, a server  | Node.js itself                                                    |
| [`tasks-api`](examples/tasks-api)         | a REST API with accounts, validation and a database      | express, node:sqlite, zod, jsonwebtoken, bcryptjs                 |
| [`chat`](examples/chat)                   | a chat server with rooms, and a page to use it from      | ws, node:http                                                     |
| [`blog`](examples/blog)                   | a static site generator with a live-reloading dev server | marked, highlight.js, gray-matter, handlebars                     |
| [`weather`](examples/weather)             | a command line tool over a public API                    | commander, chalk, cli-table3, fetch                               |
| [`sales-report`](examples/sales-report)   | a data pipeline: generate, stream, aggregate, report     | @faker-js/faker, csv-parse, csv-stringify, date-fns, lodash, asciichart |

```sh
$ cd examples && npm install
$ npx demoon tasks-api/smoke.lua
```

## Coming from 0.x

Version 1 is a rewrite on wasmoon 2, and a different program in most ways that show:

- Node.js 26 is required, and the package is an ES module.
- `:await()` works everywhere a script is in control, not only inside `async`. `async(fn)` is
  still what a callback needs.
- `require` resolves relative names from the requiring file, loads ES modules, TypeScript and
  JSON, and caches by file. `require('sleep.lua')` still finds a file next to the caller.
- `jsRequire`, `mountFile` and the in-memory filesystem are gone: Lua sees the real disk.
- `nil` is `undefined` to JS, where it used to be `null`. `Promise` and `Error` are the JS classes.
- The JS API is `await Demoon.create()` with `runFile` and `runString`, in place of
  `new Demoon()` and `getLuaEngine()`.

## Development

```sh
$ npm install          # also builds, into dist/
$ npm run dev -- app.lua   # runs the TypeScript sources directly
$ npm test             # the runtime and the command line
$ npm run test:examples    # the examples (after `npm install` in examples/)
$ npm run lint         # oxfmt and oxlint
```

The sources are in [`src`](src) (TypeScript, run as they are by Node.js) and
[`lua/prelude.lua`](lua/prelude.lua), which is the part of the runtime that is written in Lua:
`require`, the globals, `print`, `demoon.inspect`.

## License

[MIT](LICENSE)
