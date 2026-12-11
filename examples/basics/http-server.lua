#!/usr/bin/env demoon
-- An HTTP server with nothing but Node.js itself: routes, JSON, a streamed response and an
-- upload, each handled by a Lua function.
--
--   demoon http-server.lua            then try:
--   curl localhost:8080/
--   curl localhost:8080/time
--   curl localhost:8080/countdown
--   curl -d 'some text' localhost:8080/echo

local http = require('node:http')
local streamConsumers = require('node:stream/consumers')

local port = tonumber(os.getenv('PORT')) or 8080
local requests = 0

local function json(res, status, body)
    res:writeHead(status, { ['content-type'] = 'application/json' })
    -- `end` is a keyword in Lua, so the method is reached by its name as a string.
    res['end'](JSON.stringify(body) .. '\n')
end

local routes = {}

routes['GET /'] = function(req, res)
    json(res, 200, { message = 'Hello from Lua', requests = requests, routes = Object.keys(routes) })
end

routes['GET /time'] = function(req, res)
    json(res, 200, { iso = Date.new():toISOString(), unix = os.time(), uptime = process.uptime() })
end

-- A response written a piece at a time. The handler awaits between the pieces, so it is `async`:
-- the server goes on answering other requests in the meantime.
routes['GET /countdown'] = async(function(req, res)
    res:writeHead(200, { ['content-type'] = 'text/plain' })
    for count = 3, 1, -1 do
        res:write(count .. '...\n')
        demoon.sleep(300):await()
    end
    res['end']('liftoff\n')
end)

-- The body of a request is a stream. Node.js has a function to collect it, which gives a promise.
routes['POST /echo'] = async(function(req, res)
    local body = streamConsumers.text(req):await()
    json(res, 200, { length = #body, upper = body:upper(), words = select(2, body:gsub('%S+', '')) })
end)

local server = http.createServer(function(req, res)
    requests = requests + 1
    local pathname = URL.new(req.url, 'http://localhost').pathname
    local handler = routes[req.method .. ' ' .. pathname]
    if not handler then return json(res, 404, { error = 'No route for ' .. req.method .. ' ' .. pathname }) end

    -- An async handler returns a promise. If it is rejected, the client still gets an answer.
    local result = handler(req, res)
    if instanceof(result, Promise) then
        result:catch(function(failure)
            if not res.headersSent then json(res, 500, { error = tostring(failure) }) end
        end)
    end
end)

server:listen(port, function()
    print(('Listening on http://localhost:%d'):format(server:address().port))
end)

process:once('SIGINT', function()
    print('\nBye!')
    server:close()
end)
