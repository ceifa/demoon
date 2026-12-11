---
title: Await without coloured functions
date: 2026-10-11
tags: [lua, async]
---

In JavaScript a function that waits for something has to be declared `async`, and so does every
function that calls it, all the way up. The property spreads until it has reached `main`.

Lua has had coroutines for twenty years, and a coroutine can stop anywhere. So when Lua runs on
Node, waiting for a promise is just a method call:

```lua
local response = fetch('https://example.com'):await()
print(response.status)
```

No keyword on the function, none on its callers. The call stops the script, lets Node get on
with other work, and comes back with the value. If the promise is rejected, the call raises an
error, which `pcall` catches like any other.

## Where it works

Anywhere the script is in control: at the top level of a file, deep inside a function, in the
middle of a `table.sort` comparator if you really must.

```lua
local function load(url)
    local response = fetch(url):await()
    if not response.ok then error(url .. ' answered ' .. response.status) end
    return response:json():await()
end

local ok, reason = pcall(load, 'https://example.com/missing.json')
```

## Where it does not

When JavaScript calls a Lua function and wants the answer right now. A timer callback is the
usual case: Node calls it and does not wait for anything.

```lua
setTimeout(function()
    demoon.sleep(100):await() -- error: cannot await inside a synchronous call
end, 1000)
```

The fix is to say that this function takes its time, with `async`:

```lua
setTimeout(async(function()
    demoon.sleep(100):await()
    print('later')
end), 1000)
```

`async(fn)` returns a function that starts `fn` and hands back a promise right away, exactly
like an `async function` in JavaScript. The difference is that only the function at the edge
needs it. Everything it calls is ordinary Lua.

## Doing two things at once

Starting work without waiting for it is the other use of `async`:

```lua
local fetchJson = async(function(url)
    return fetch(url):await():json():await()
end)

local both = Promise.all({ fetchJson(first), fetchJson(second) }):await()
print(both[1].name, both[2].name)
```

Both requests are on their way before either has answered.
