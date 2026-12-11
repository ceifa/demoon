---
title: A site generator in an afternoon
date: 2026-12-05
tags: [lua, node, projects]
---

The program that built this page is about four hundred lines of Lua. Most of the work is done
by libraries that were never meant to be called from it.

## The pieces

Each file starts with a block of YAML. `gray-matter` splits it from the text and parses it:

```lua
local matter = require('gray-matter')

local parsed = matter(fs.readFileSync(file, 'utf8'))
print(parsed.data.title, parsed.data.date)
```

A date in the YAML arrives as a JavaScript `Date`, and stays one. Sorting the posts is a
comparison of two `getTime()` calls, and printing a date is `Intl.DateTimeFormat`, from Lua:

```lua
local longDate = Intl.DateTimeFormat.new('en', { dateStyle = 'long', timeZone = 'UTC' })
print(longDate:format(post.date))  -- December 5, 2026
```

The Markdown goes through `marked`, with two plugins: one calls back into Lua for every block of
code, where `highlight.js` colours it, and one gives every heading an id.

```lua
local parser = marked.Marked.new(
    highlightPlugin.markedHighlight({ highlight = highlight }),
    headingIds.gfmHeadingId()
)
local html = parser:parse(source)
```

## The templates

Handlebars compiles a template into a function, and the function takes a Lua table:

```lua
local template = Handlebars.compile('<h1>{{title}}</h1>{{#each tags}}<a>#{{this}}</a>{{/each}}')
print(template({ title = 'Hello', tags = { 'lua', 'node' } }))
```

Helpers are Lua functions. Handlebars hands a block helper its context as `this`, which a Lua
function has no way to receive on its own, so `demoon.method` passes it as the first argument:

```lua
Handlebars.registerHelper('indent', demoon.method(function(context, spaces, options)
    return (options.fn(context):gsub('([^\n]+)', (' '):rep(spaces) .. '%1'))
end))
```

## What stayed in Lua

The feed. An Atom feed is a few nested elements, and writing them is a matter of escaping five
characters and concatenating strings, which Lua is good at.

```lua
local escapes = { ['&'] = '&amp;', ['<'] = '&lt;', ['>'] = '&gt;', ['"'] = '&quot;' }

local function escape(text)
    return (tostring(text):gsub('[&<>"]', escapes))
end
```

Not everything needs a package.

## Watching for changes

With `--serve` the program keeps running: `node:fs` watches the sources, a change rebuilds the
site, and a `text/event-stream` response tells the open pages to reload.

```sh
demoon build.lua --serve
```

The whole development server is another hundred lines.
