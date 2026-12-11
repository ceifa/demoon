# Changelog

## 1.0.0-next.0

A rewrite, on [wasmoon](https://github.com/ceifa/wasmoon) 2.0.0-next.1 and Lua 5.5. Requires
Node.js 26.

### The runtime

- `:await()` works wherever a script is in control: at the top level, in any function, inside
  `pcall` and inside coroutines. `async(fn)` is for the functions that JavaScript calls.
- `require` loads Lua files, Node.js builtins, CommonJS and ES modules, TypeScript, JSON and npm
  packages. Relative names are resolved from the requiring file, modules are cached by the file
  they resolve to, circular requires are reported, and a module that awaits while loading is
  loaded once however many tasks ask for it. `import(name)` is JS's dynamic import.
- Every file has `__filename` and `__dirname`.
- JS globals are Lua globals: `console`, `fetch`, `JSON`, `process`, `URL`, timers and the rest.
  `Promise` and `Error` are the JS classes; `new`, `typeof`, `instanceof`, `await` and `null`
  say what Lua has no syntax for.
- `nil` is `undefined` to JavaScript and `null` is `null`, in arguments and in results. A JS
  function always returns one value, `nil` for `undefined`.
- Functions keep their identity across the boundary, in both directions, so listeners can be
  removed; and a Lua function reports its declared parameters as its `length`.
- An error raised in Lua is, to Lua code that catches it after it went through JS, what was
  raised: a table is that very table, with its metatable, whether it came back out of a callback
  or out of a promise.
- A `Buffer` and a typed array are numbered from 1, like an array.
- A method is called with `:` or with `.`, and its arguments are what is in the parentheses in
  both cases, an argument that is the object itself included.
- The `demoon` table: `version`, `versions`, `main`, `sleep`, `each`, `method`, `inspect`,
  `resolve`.
- `print` shows JS objects the way Node.js does. Output is unbuffered and synchronous, so Lua's
  and JS's come out in the order they were written, and files left open are written out on exit.
- Lua sees the real filesystem. `os.exit` exits the process.

### The command line

- `-e`, `-l`, `-i`, `-W`, `-v`, `-h`, `-` and `--`, as in `lua`; scripts with a shebang; code
  from standard input; the `arg` table.
- `--watch` restarts the script when a file it loaded changes.
- A REPL with multi-line input, await, completion and history, where Ctrl+C stops the line that
  is running, a busy loop included.
- Errors are reported with the Lua traceback, without the frames of the runtime itself, and with
  the JS frames when the error came from JS. Errors in callbacks and in `async` functions that
  nothing was waiting for end the program instead of disappearing.

### The package

- An ES module with type declarations. `Demoon.create()`, `runFile`, `runString`, `require`,
  `get`, `set`, `close`; `startRepl` and `formatError`.
- A test suite, examples of a realistic size in `examples/`, and CI.

### Removed

- `new Demoon()` and `getLuaEngine()`, in favour of `await Demoon.create()` and `demoon.state`.
- The globals `jsRequire`, `mountFile` and `global` as a Lua-defined name (the JS `global` is
  still reachable, like every other JS global).
- The in-memory filesystem that files had to be mounted into.

## 0.0.9

The last version on wasmoon 1.
