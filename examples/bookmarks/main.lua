#!/usr/bin/env demoon
-- A page of bookmarks, rendered on the server: Hono for the routes, and its JSX for the HTML,
-- with the components written in Lua.
--
--   demoon bookmarks/main.lua          then open http://localhost:8787

local Hono = require('hono').Hono
local serve = require('@hono/node-server').serve
local views = require('./views')

--------------------------------------------------------------------------------------------------
-- The bookmarks, which live for as long as the server does
--------------------------------------------------------------------------------------------------

local bookmarks, lastId = {}, 0

local function add(url, title, tags)
    lastId = lastId + 1
    table.insert(bookmarks, 1, { id = lastId, url = url, title = title, tags = tags })
end

add('https://nodejs.org/api/', 'Node.js documentation', { 'node', 'reference' })
add('https://hono.dev/docs/guides/jsx', 'JSX in Hono', { 'hono', 'reference' })
add('https://www.lua.org/manual/5.5/', 'Lua 5.5 reference manual', { 'lua', 'reference' })

local function tagged(tag)
    if not tag then return bookmarks end
    local found = {}
    for _, bookmark in ipairs(bookmarks) do
        for _, name in ipairs(bookmark.tags) do
            if name == tag then found[#found + 1] = bookmark end
        end
    end
    return found
end

-- What a form sent, checked: the three values, or an error that is a table. `onError` below
-- receives that very table, though the error went through Hono, and a promise, to get there.
local function validated(body)
    local url, title = body.url or '', (body.title or ''):match('^%s*(.-)%s*$')
    local values = { url = url, title = title, tags = body.tags }
    local function invalid(message)
        error({ status = 422, message = message, values = values })
    end

    if not URL.canParse(url) or not URL.new(url).protocol:find('^https?:$') then
        invalid('That does not look like the address of a web page.')
    end
    if title == '' then invalid('A bookmark needs a title.') end

    local tags = {}
    for tag in (body.tags or ''):lower():gmatch('[%w%-]+') do
        tags[#tags + 1] = tag
    end
    return url, title, tags
end

--------------------------------------------------------------------------------------------------
-- The application
--------------------------------------------------------------------------------------------------

local app = Hono.new()

-- An element renders itself to a string, and a page is that after a doctype.
local function page(c, element, status)
    return c:html('<!doctype html>' .. element:toString(), status or 200)
end

-- A middleware awaits the rest of the chain, so it is `async`. `next` is a function of Lua's
-- own, and nothing stops a parameter from being called that, but it reads better as it is not.
app:use(async(function(c, proceed)
    local started = performance.now()
    proceed():await()
    c:header('server-timing', ('app;dur=%.1f'):format(performance.now() - started))
end))

app:get('/', function(c)
    local tag = c.req:query('tag')
    return page(c, views.index { bookmarks = tagged(tag), tag = tag })
end)

-- Reading a form takes an await. What `validated` raises ends up in `onError`.
app:post('/bookmarks', async(function(c)
    add(validated(c.req:parseBody():await()))
    return c:redirect('/', 303)
end))

app:post('/bookmarks/:id/delete', function(c)
    local id = tonumber(c.req:param('id'))
    for index, bookmark in ipairs(bookmarks) do
        if bookmark.id == id then
            table.remove(bookmarks, index)
            break
        end
    end
    return c:redirect('/', 303)
end)

-- The same list for a program to read. An empty Lua table would be {} in JSON; Array.from says [].
app:get('/api/bookmarks', function(c)
    local found = tagged(c.req:query('tag'))
    return c:json({ count = #found, bookmarks = Array.from(found) })
end)

app:notFound(function(c)
    return page(c, views.message { title = 'Not found', text = 'Nothing lives at ' .. c.req.path .. '.' }, 404)
end)

app:onError(function(err, c)
    if type(err) == 'table' and err.status then
        local props = { bookmarks = bookmarks, values = err.values, error = err.message }
        return page(c, views.index(props), err.status)
    end
    console.error(err)
    return page(c, views.message { title = 'Something broke', text = 'It has been written down.' }, 500)
end)

--------------------------------------------------------------------------------------------------
-- The server
--------------------------------------------------------------------------------------------------

-- Hono speaks `fetch`: a request in, a response out. This adapter puts node:http in front of it.
local server = serve({ fetch = app.fetch, port = tonumber(os.getenv('PORT')) or 8787 }, function(info)
    print(('Bookmarks on http://localhost:%d'):format(info.port))
end)

process:once('SIGINT', function()
    print('\nBye!')
    server:close()
end)
