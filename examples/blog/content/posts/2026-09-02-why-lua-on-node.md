---
title: Why run Lua on Node.js at all
date: 2026-09-02
tags: [lua, node]
---

Lua is a small language. Its reference manual is shorter than the changelog of most JavaScript
frameworks, and a person can keep the whole of it in their head. That is the reason to like it.

It is also the reason it can be hard to get things done in it. The standard library stops at
files and strings: no sockets, no HTTP, no JSON, no hashing. Everything else is a library to
find, build and hope it is maintained.

Node.js has the opposite shape: a language with a great many corners, and a library for
everything. So the idea is simple enough. Keep the language, borrow the ecosystem.

## What borrowing looks like

```lua
local http = require('node:http')

http.createServer(function(request, response)
    response:writeHead(200, { ['content-type'] = 'text/plain' })
    response['end']('Hello from Lua\n')
end):listen(8080)
```

That is the real `node:http`, not a port of it. `require` looks for a Lua file first, and then
asks Node. A package from `node_modules` works the same way:

```lua
local chalk = require('chalk')
print(chalk.green('ok') .. ' ' .. chalk.dim('in 3 ms'))
```

## What it costs

Not much, which is the surprising part. The Lua that runs is the reference implementation,
compiled to WebAssembly, so it behaves exactly as the manual says. Calls across the boundary
are cheap enough that an HTTP handler written in Lua is not what a server spends its time on.

What does take getting used to are the few places where the two languages disagree:

1. Lua counts from one, and a JS array seen from Lua does too.
2. An empty table could be an empty array or an empty object. JS has to be told which.
3. JS has both `null` and `undefined`. Lua has `nil`, and a separate `null` for the times it
   matters.

None of them is hard. All of them will get you once.
