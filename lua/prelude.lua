-- The demoon prelude. Runs once per state, before any user code, and turns a bare Lua state into
-- the environment the README describes. The host side of it lives in src/demoon.ts.

local host = __demoon_host
__demoon_host = nil

local js = host.global
local getinfo, getmetatable_raw = debug.getinfo, debug.getmetatable
local loaded, preload = package.loaded, package.preload
local stdout = io.stdout
local type, tostring, select, rawget, next = type, tostring, select, rawget, next
local concat, pack, sort = table.concat, table.pack, table.sort

-- Lua buffers stdout by line, JS writes straight through. Unbuffered, an `io.write` without a
-- line break comes out where it was written rather than after the `console.log` that followed it,
-- and is not lost when the process exits.
stdout:setvbuf('no')

-- Off until `warn('@on')` or the -W option, as in the `lua` command.
warn('@off')

--------------------------------------------------------------------------------------------------
-- Values
--------------------------------------------------------------------------------------------------

-- The name wasmoon gave the metatable of a JS value, or nil for anything Lua made itself.
local function jsKind(value)
    if type(value) ~= 'userdata' then return nil end
    local metatable = getmetatable_raw(value)
    local name = metatable and rawget(metatable, '__name')
    if type(name) == 'string' and name:sub(1, 3) == 'js_' then return name end
    return nil
end

local keywords = {}
for word in ([[and break do else elseif end false for function goto if in local nil not or repeat
    return then true until while]]):gmatch('%a+') do
    keywords[word] = true
end

local function isIdentifier(value)
    return type(value) == 'string' and value:find('^[%a_][%w_]*$') ~= nil and not keywords[value]
end

local escapes = { ['\n'] = '\\n', ['\r'] = '\\r', ['\t'] = '\\t', ['"'] = '\\"', ['\\'] = '\\\\' }

local function quote(text)
    return '"' .. text:gsub('[%c"\\]', function(char)
        return escapes[char] or ('\\%03d'):format(char:byte())
    end) .. '"'
end

local typeOrder = { number = 1, string = 2, boolean = 3 }

local function compareKeys(a, b)
    local ta, tb = type(a), type(b)
    if ta ~= tb then return (typeOrder[ta] or 4) < (typeOrder[tb] or 4) end
    if ta == 'number' or ta == 'string' then return a < b end
    return tostring(a) < tostring(b)
end

-- A readable rendering of any value: tables are expanded, with their keys sorted and cycles cut,
-- and JS values are shown the way Node shows them.
local function inspect(root, options)
    options = options or {}
    local maxDepth = options.depth or 4
    local unit = options.indent or '  '
    local width = options.width or 80
    local visiting = {}

    local function render(value, depth, indent)
        local kind = type(value)
        if kind == 'string' then return quote(value) end
        if kind == 'userdata' then
            if jsKind(value) then return (host.inspect(value):gsub('\n', '\n' .. indent)) end
            return tostring(value)
        end
        if kind ~= 'table' then return tostring(value) end

        local metatable = getmetatable_raw(value)
        if metatable and rawget(metatable, '__tostring') then return tostring(value) end
        if visiting[value] then return '<cycle>' end
        if next(value) == nil then return '{}' end
        if depth >= maxDepth then return '{...}' end

        visiting[value] = true
        local items, length = {}, rawlen(value)
        for index = 1, length do
            items[index] = render(rawget(value, index), depth + 1, indent .. unit)
        end

        local keys = {}
        for key in next, value do
            if not (math.type(key) == 'integer' and key >= 1 and key <= length) then keys[#keys + 1] = key end
        end
        sort(keys, compareKeys)
        for _, key in ipairs(keys) do
            local name = isIdentifier(key) and key or '[' .. render(key, depth + 1, indent .. unit) .. ']'
            items[#items + 1] = name .. ' = ' .. render(rawget(value, key), depth + 1, indent .. unit)
        end
        visiting[value] = nil

        local line = '{ ' .. concat(items, ', ') .. ' }'
        if #indent + #line <= width and not line:find('\n', 1, true) then return line end
        local inner = indent .. unit
        return '{\n' .. inner .. concat(items, ',\n' .. inner) .. '\n' .. indent .. '}'
    end

    return render(root, 0, '')
end

-- `print` as Lua has it, except that a JS object shows what is in it instead of `[object Object]`,
-- and that a whole line is one write.
local printable = { js_proxy = true, js_promise = true }

function print(...)
    local count = select('#', ...)
    if count == 1 then
        local value = ...
        stdout:write((printable[jsKind(value)] and host.inspect(value) or tostring(value)) .. '\n')
        return
    end
    local parts = pack(...)
    for index = 1, count do
        local value = parts[index]
        parts[index] = printable[jsKind(value)] and host.inspect(value) or tostring(value)
    end
    stdout:write(concat(parts, '\t', 1, count) .. '\n')
end

--------------------------------------------------------------------------------------------------
-- Globals
--------------------------------------------------------------------------------------------------

-- Whatever Lua does not define falls back to the JS global of the same name: `console`,
-- `setTimeout`, `fetch`, `process`, `Buffer`, `JSON`, `URL`... Assignments stay in Lua.
setmetatable(_G, {
    __index = function(_, key)
        return js[key]
    end,
})

-- JS's `new`, `typeof` and `instanceof`. A nil is what JS calls undefined; `null`, the value a JS
-- null arrives as and is sent with, is an 'object' as it is there.
new = host.construct
typeof = host.typeof
instanceof = host.instanceof

-- How many parameters the function behind each `async` function declares. The function `async`
-- returns takes any number of them, and JS code that asks a callback for its `length`, as Express
-- does to recognise an error handler, is asking about the one that was written.
local arities = setmetatable({}, { __mode = 'k' })

local makeAsync = async

function async(fn)
    local wrapped = makeAsync(fn)
    if type(fn) == 'function' then arities[wrapped] = getinfo(fn, 'u').nparams end
    return wrapped
end

-- `await(value)` is `value:await()` for a promise and the value itself for anything else, as in JS.
function await(value)
    if jsKind(value) == 'js_promise' then return value:await() end
    return value
end

-- A Buffer and a typed array are numbered from 1, like the arrays they resemble. Reading one is
-- seen to on the host side; assigning to one and walking it go through the metatable that every
-- JS object shares, whose two entries are wrapped here.
do
    local proxies = getmetatable_raw(host)
    local wrapped = host.indexedMetamethods(proxies.__newindex, proxies.__pairs)
    proxies.__newindex, proxies.__pairs = wrapped.newindex, wrapped.pairs
end

-- Lua keeps what is written to a file in a buffer of its own until the file is closed, which a
-- program that simply ends never does. The files that were opened are remembered here, for as
-- long as they are reachable, so that the host can have them written out when the process exits.
local openFiles = setmetatable({}, { __mode = 'k' })

do
    local open, tmpfile, output = io.open, io.tmpfile, io.output

    local function remember(file, ...)
        if file then openFiles[file] = true end
        return file, ...
    end

    function io.open(...)
        return remember(open(...))
    end

    function io.tmpfile()
        return remember(tmpfile())
    end

    function io.output(...)
        return remember(output(...))
    end
end

function os.exit(code)
    if code == nil or code == true then
        code = 0
    elseif code == false then
        code = 1
    end
    host.exit(code)
end

--------------------------------------------------------------------------------------------------
-- Modules
--------------------------------------------------------------------------------------------------

-- The chunk name of the innermost file on the call stack: who is asking. Prelude frames, C
-- functions and chunks loaded from strings have no file, and are skipped.
local function callerSource()
    local level = 2
    while true do
        local info = getinfo(level, 'S')
        if not info then return nil end
        local source = info.source
        if source:byte(1) == 64 then return source:sub(2) end
        level = level + 1
    end
end

local function readFile(path)
    local file, reason = io.open(path, 'rb')
    if not file then
        -- io.open names the file as it was given: absolute. Name it as the chunk would be.
        if reason:sub(1, #path) == path then reason = host.display(path) .. reason:sub(#path + 1) end
        return nil, 'cannot open ' .. reason
    end
    local source, failure = file:read('a')
    file:close()
    -- A directory opens like a file, and only fails when it is read.
    if not source then return nil, ('cannot read %s: %s'):format(host.display(path), failure) end
    -- What luaL_loadfile skips: a UTF-8 byte order mark and a first line that is a shebang. The
    -- line break stays, so that line numbers do.
    if source:sub(1, 3) == '\239\187\191' then source = source:sub(4) end
    if source:byte(1) == 35 then source = source:gsub('^[^\n]*', '', 1) end
    return source
end

-- Every file starts with this, on its first line so that no line number moves. It gives the file
-- a `require` and an `import` of its own and tells it where it is, as Node does for a CommonJS
-- module. The call stack cannot be trusted with that: it has nothing left of a file that made a
-- tail call (`return require(x)`), or whose function is running long after the file returned.
local MODULE_PREFIX = 'local require, import, __filename, __dirname = __demoon_module() '

-- The file each compiled chunk came from, for the `__demoon_module()` on its first line.
local chunkFiles = setmetatable({}, { __mode = 'k' })

local function compileFile(path)
    local source, reason = readFile(path)
    if not source then return nil, reason end
    local chunk
    chunk, reason = load(MODULE_PREFIX .. source, '@' .. host.display(path), 't')
    if chunk then chunkFiles[chunk] = path end
    return chunk, reason
end

-- Modules being loaded right now, by id, so that two tasks asking for the same module while it
-- awaits something run it once.
local loading = {}

-- What each file is in the middle of requiring: file -> { [id] = how many times }. A file that
-- asks for a module which is waiting, directly or through others, for that very file would wait
-- forever, or recurse until the stack ran out. Following these says so before it happens,
-- whichever coroutine or task each request was made from.
local requiring = {}

local function dependsOn(id, file, visited)
    if id == file then return true end
    local wanted = requiring[id]
    if not wanted or visited[id] then return false end
    visited[id] = true
    for other in next, wanted do
        if dependsOn(other, file, visited) then return true end
    end
    return false
end

local requestGuard = {
    __close = function(request)
        local wanted = requiring[request.file]
        local count = wanted[request.id] - 1
        wanted[request.id] = count > 0 and count or nil
        if next(wanted) == nil then requiring[request.file] = nil end
    end,
}

local function request(file, id)
    local wanted = requiring[file]
    if not wanted then
        wanted = {}
        requiring[file] = wanted
    end
    wanted[id] = (wanted[id] or 0) + 1
    return setmetatable({ file = file, id = id }, requestGuard)
end

local loadingGuard = {
    __close = function(entry)
        loading[entry.id] = nil
        local waiters = entry.waiters
        if waiters then
            for index = 1, #waiters do
                waiters[index]()
            end
        end
    end,
}

local function waitFor(entry)
    Promise.create(function(resolve)
        entry.waiters = entry.waiters or {}
        entry.waiters[#entry.waiters + 1] = resolve
    end):await()
end

-- Calling the result of a call leaves Lua without a name for what it calls, and a main chunk
-- without a name is reported as what it is: "in main chunk" rather than "in local 'chunk'".
local function anonymous(...)
    return ...
end

-- Loads the module `name` as the file `parent` asks for it. Returns its value, its id and whether
-- this call is the one that loaded it, or nil and the reason it could not be found or compiled.
-- What the module itself raises is raised.
local function loadModule(name, parent)
    local kind, id = host.resolve(name, parent, package.path)
    if not kind then return nil, id end

    local value = loaded[id]
    if value ~= nil then return value, id, false end

    -- Who is asking: a file, or code that belongs to none and so cannot be part of a cycle.
    local file = parent and host.absolute(parent)
    local pending = loading[id]
    if pending and (file and dependsOn(id, file, {}) or pending.thread == coroutine.running()) then
        return nil, ("module '%s' is required while it is still loading (circular require)"):format(name)
    end
    local asking <close> = file and request(file, id) or nil

    if pending then
        waitFor(pending)
        return loadModule(name, parent)
    end

    local entry <close> = setmetatable({ id = id, thread = coroutine.running() }, loadingGuard)
    loading[id] = entry

    if kind == 'lua' then
        local chunk, reason = compileFile(id)
        if not chunk then return nil, ("error loading module '%s':\n\t%s"):format(name, reason) end
        value = anonymous(chunk)(name, id)
    elseif kind == 'js' then
        local sync
        sync, value = host.requireSync(id, parent)
        if not sync then value = host.importDefault(id):await() end
    else
        value = host.importDefault(id):await()
    end

    if value ~= nil then
        loaded[id] = value
    elseif loaded[id] == nil then
        -- A module that returns nothing may have registered itself, under the name it was given
        -- as Lua modules do; failing that, having run is all there is to say about it.
        local registered = loaded[name]
        loaded[id] = registered == nil and true or registered
    end
    return loaded[id], id, true
end

-- "chunk:line: " of the innermost Lua code on the call stack that is not this prelude, for an
-- error that is the caller's. `error(message, level)` cannot do it: the caller may be a tail call
-- away, where a level counts the wrong frames.
local function where()
    local level = 2
    while true do
        local info = getinfo(level, 'Sl')
        if not info then return '' end
        if info.currentline > 0 and info.source ~= '=[demoon]' then
            return ('%s:%d: '):format(info.short_src, info.currentline)
        end
        level = level + 1
    end
end

-- What comes before any search: a module already loaded under this very name, which is how the
-- standard libraries are found, and `package.preload`.
local function loadByName(name)
    if type(name) ~= 'string' then
        error(("bad argument #1 to 'require' (string expected, got %s)"):format(type(name)), 3)
    end

    local value = loaded[name]
    if value ~= nil then return value end

    local loader = preload[name]
    if loader == nil then return nil end
    value = loader(name, ':preload:')
    if value ~= nil then
        loaded[name] = value
    elseif loaded[name] == nil then
        loaded[name] = true
    end
    return loaded[name], ':preload:'
end

-- `require` and `import` for the file at `parent`, or for whoever is calling when there is none.
local function moduleFunctions(parent)
    -- Where each name led the last time, so that requiring it again costs no search.
    local resolved = {}

    local function require(name)
        -- As in Lua, the second value says how a module was found, and only when it just was.
        local id = resolved[name]
        local value = id and loaded[id]
        if value ~= nil then return value end

        value, id = loadByName(name)
        if value ~= nil then
            if id == nil then return value end
            return value, id
        end

        local fresh
        value, id, fresh = loadModule(name, parent or callerSource())
        if value == nil then error(where() .. id, 0) end
        if parent then resolved[name] = id end
        if fresh then return value, id end
        return value
    end

    local function import(name)
        return host.import(name, parent or callerSource())
    end

    return require, import
end

function __demoon_module()
    local caller = getinfo(2, 'f')
    local file = caller and chunkFiles[caller.func]
    if not file then return require, import end
    local require, import = moduleFunctions(file)
    return require, import, file, host.dirname(file)
end

-- `require` for Lua and JS alike. See the README for how a name is looked up; a module is cached
-- under the file it resolved to, so the same relative name means the right thing in every file.
--
-- `import(name)` is JS's dynamic import: a promise of the module's namespace, default export and
-- all. `require` is what a Lua file usually wants; this is for the named exports of a module
-- that also has a default one.
--
-- These two are the globals, for code that belongs to no file: the REPL, `-e`, a `load`ed string.
-- They go by the innermost file on the call stack, and by the working directory without one.
require, import = moduleFunctions(nil)

--------------------------------------------------------------------------------------------------
-- The `demoon` table
--------------------------------------------------------------------------------------------------

demoon = {
    version = host.version,
    versions = { demoon = host.version, wasmoon = host.wasmoonVersion, lua = _VERSION, node = js.process.version },
    inspect = inspect,
    sleep = host.sleep,
    -- A JS function that calls `fn` with its `this` as the first argument, for the JS APIs that
    -- hand their callbacks something that way: Handlebars helpers, marked renderers, mocha tests.
    method = host.method,
}

-- What `require(name)` would load, without loading it: the absolute path of a file or the name
-- of a Node.js builtin, and whether it is 'lua' or 'js'. Relative to the file `from`, which a file
-- passes as its `__filename`; without it, to the innermost file on the call stack.
function demoon.resolve(name, from)
    local kind, id = host.resolve(name, from or callerSource(), package.path)
    if not kind then error(where() .. id, 0) end
    if kind == 'esm' then return name, 'js' end
    return id, kind
end

-- `ipairs` for whatever JS can iterate: a Map, a Set, a generator, and what it takes `for await`
-- to go through there, such as a stream or the lines of a file. Each turn gives a count and a
-- value, and waits for the value when the source is asynchronous.
--
--     for _, line in demoon.each(readline.createInterface({ input = stream })) do ... end
--     for _, entry in demoon.each(map) do local key, value = entry[1], entry[2] end
--
-- Leaving the loop early, with `break` or an error, tells the source that it can let go.
local function ignore() end

local eachGuard = {
    __close = function(guard, failure)
        if guard.done then return end
        local released = guard.iterator['return']()
        if jsKind(released) ~= 'js_promise' then return end
        -- An asynchronous source lets go asynchronously. A loop left with `break` is not over
        -- until it has, wherever waiting is possible at all. A loop left by an error is being
        -- unwound, which is no place to wait: the source is told, and left to it.
        if failure == nil then
            pcall(released.await, released)
        else
            released:catch(ignore)
        end
    end,
}

function demoon.each(iterable)
    local iterator = host.iterator(iterable)
    local guard = setmetatable({ iterator = iterator, done = false }, eachGuard)
    local count = 0
    local function step()
        local result = iterator.next()
        if jsKind(result) == 'js_promise' then result = result:await() end
        if result.done then
            guard.done = true
            return nil
        end
        count = count + 1
        return count, result.value
    end
    return step, nil, nil, guard
end

loaded.demoon = demoon

--------------------------------------------------------------------------------------------------
-- What the host calls
--------------------------------------------------------------------------------------------------

local internals = {}

function internals.compileFile(path)
    local chunk, reason = compileFile(path)
    return { chunk = chunk, error = reason }
end

function internals.compileString(code, name)
    local chunk, reason = load(code, name, 't')
    return { chunk = chunk, error = reason }
end

-- Writes out what is buffered for every file Lua still has open.
function internals.flush()
    for file in next, openFiles do
        if io.type(file) == 'file' then pcall(file.flush, file) end
    end
end

function internals.setMain(path)
    demoon.main = path
end

function internals.setArgs(script, args, options)
    local list = { [0] = script }
    for index = 1, #args do
        list[index] = args[index]
    end
    local count = #options
    for index = 1, count do
        list[index - count - 1] = options[index]
    end
    arg = list
end

-- The `length` of the JS function that wraps a Lua one.
function internals.arity(fn)
    return arities[fn] or getinfo(fn, 'u').nparams
end

function internals.require(name)
    return (require(name))
end

-- One line of the REPL: an expression whose values are shown, or else a statement.
function internals.replCompile(code)
    local chunk, expressionReason = load('return ' .. code, '=stdin', 't')
    if not chunk then
        local reason
        chunk, reason = load(code, '=stdin', 't')
        if not chunk then
            if reason:sub(-5) == '<eof>' then return { incomplete = true } end
            -- A statement that fails at its very first token was not one: what is wrong with it
            -- as an expression says more.
            local token = reason:match("unexpected symbol near '(.*)'$")
            if token and code:match('^%s*(.*)'):sub(1, #token) == token then reason = expressionReason end
            return { error = reason }
        end
    end
    return {
        run = function()
            local results = pack(anonymous(chunk)())
            if results.n == 0 then return nil end
            for index = 1, results.n do
                results[index] = inspect(results[index])
            end
            return concat(results, '\t', 1, results.n)
        end,
    }
end

local function index(container, key)
    return container[key]
end

-- Completions for the expression the line ends with: `conso`, `string.fo`, `server:lis`.
function internals.complete(line)
    local expression = line:match('[%a_][%w_%.:]*$') or ''
    local path, partial = expression:match('^(.*[%.:])(.*)$')
    if not path then
        path, partial = '', expression
    end
    local container = _G
    for segment in path:gmatch('[^%.:]+') do
        local ok, value = pcall(index, container, segment)
        if not ok or value == nil then return { completions = {}, expression = expression } end
        container = value
    end

    local names = {}
    local function add(name)
        if isIdentifier(name) and name:sub(1, #partial) == partial then names[name] = true end
    end

    if type(container) == 'table' then
        local current, hops = container, 0
        while type(current) == 'table' and hops < 8 do
            for key in next, current do
                add(key)
            end
            local metatable = getmetatable_raw(current)
            current, hops = metatable and rawget(metatable, '__index'), hops + 1
        end
    elseif type(container) == 'string' then
        for key in next, string do
            add(key)
        end
    elseif jsKind(container) or type(container) == 'function' then
        for _, key in ipairs(host.keys(container)) do
            add(key)
        end
    end
    if container == _G then
        for word in next, keywords do
            add(word)
        end
        for _, key in ipairs(host.keys(js)) do
            add(key)
        end
    end

    local completions = {}
    for name in next, names do
        completions[#completions + 1] = path .. name
    end
    sort(completions)
    return { completions = completions, expression = expression }
end

return internals
