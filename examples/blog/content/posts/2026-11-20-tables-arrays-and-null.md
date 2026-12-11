---
title: Tables, arrays and the two kinds of nothing
date: 2026-11-20
updated: 2026-12-01
tags: [lua, interop]
description: A Lua table is two JavaScript types at once, and JavaScript has two values for nothing where Lua has one. Notes on living with both.
---

Most values mean the same thing on both sides. A number is a number, a string is a string, a
function can be called. Two things need a decision, and it helps to know who makes it.

## One table, two types

A table with the keys `1, 2, 3` becomes an array. A table with any other keys becomes an object.

```lua
JSON.stringify({ 'a', 'b' })          -- ["a","b"]
JSON.stringify({ name = 'a' })        -- {"name":"a"}
```

And a table with no keys at all? There is nothing to go by, so it becomes an object:

```lua
JSON.stringify({})                    -- {}
JSON.stringify({ tags = {} })         -- {"tags":{}}
```

That is the right guess for an options argument and the wrong one for a list that happens to be
empty. When it matters, say so:

```lua
JSON.stringify({ tags = Array() })            -- {"tags":[]}
JSON.stringify({ tags = Array.from(found) })  -- an array, however many were found
```

`Array` here is JavaScript's own, which Lua code can reach like any other global.

### The other direction

Coming back, nothing is converted. A JS array handed to Lua is still that array, seen through a
window: `#list` is its length, `list[1]` its first element, and `ipairs` walks it.

```lua
local words = ('a,b,c'):split(',')  -- not Lua: strings here have no split
local parts = JSON.parse('["a","b","c"]')
for index, part in ipairs(parts) do
    print(index, part)              -- 1 a, 2 b, 3 c
end
```

## Two kinds of nothing

JavaScript tells apart a value that is missing (`undefined`) from one that is deliberately empty
(`null`). JSON keeps only the second. Lua has `nil` for both, and a table cannot hold a `nil`.

So there is a `null` on the Lua side too. It is what a JS `null` arrives as, and what to send
when a JS `null` is wanted:

```lua
local row = JSON.parse('{ "name": "Ada", "email": null }')

row.email == null     -- true: the field is there, and empty
row.phone == nil      -- true: there is no such field

JSON.stringify({ email = null })  -- {"email":null}
JSON.stringify({ email = nil })   -- {}
```

The one thing to remember is that `null` is a value, and every value except `nil` and `false`
is true in a condition:

```lua
if row.email then          -- runs: null is not nil
if row.email ~= null then  -- what was meant
```
