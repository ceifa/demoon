#!/usr/bin/env demoon
-- A chat server: rooms, nicknames, history, a few slash commands, and a page to use it from.
--
--   ws            the WebSocket server
--   node:http     the HTTP server the page is served from, and the sockets are upgraded on
--   node:fs       the files of the page
--
-- Run it with `demoon server.lua` and open http://localhost:8080 in two windows, or let
-- bots.lua talk to it.

local http = require('node:http')
local fs = require('node:fs')
local path = require('node:path')
local WebSocket = require('ws')
local Room = require('./room')

local PUBLIC = path.join(__dirname, 'public')
local CONTENT_TYPES = {
    ['.html'] = 'text/html; charset=utf-8',
    ['.css'] = 'text/css; charset=utf-8',
    ['.js'] = 'text/javascript; charset=utf-8',
    ['.svg'] = 'image/svg+xml',
}

local MAX_TEXT = 500
-- No more than BURST messages at once, refilled at one every REFILL milliseconds.
local BURST, REFILL = 5, 600

--------------------------------------------------------------------------------------------------
-- The page
--------------------------------------------------------------------------------------------------

local function serveFile(req, res)
    local pathname = URL.new(req.url, 'http://localhost').pathname
    if pathname == '/' then pathname = '/index.html' end

    -- Resolved against the public directory, and refused if it ends up anywhere else.
    local file = path.join(PUBLIC, path.normalize(decodeURIComponent(pathname)))
    if file:sub(1, #PUBLIC + 1) ~= PUBLIC .. path.sep or not fs.existsSync(file) or fs.statSync(file):isDirectory() then
        res:writeHead(404, { ['content-type'] = 'text/plain' })
        res['end']('Not found\n')
        return
    end

    res:writeHead(200, {
        ['content-type'] = CONTENT_TYPES[path.extname(file)] or 'application/octet-stream',
        ['cache-control'] = 'no-cache',
    })
    fs.createReadStream(file):pipe(res)
end

--------------------------------------------------------------------------------------------------
-- The chat
--------------------------------------------------------------------------------------------------

local function start(options)
    options = options or {}
    local rooms = {}
    local nextId = 0
    local log = options.quiet and function() end or function(...) print(os.date('%H:%M:%S'), ...) end

    local function roomNamed(name)
        local room = rooms[name]
        if not room then
            room = Room.new(name)
            rooms[name] = room
        end
        return room
    end

    local Client = {}
    Client.__index = Client

    function Client:send(event)
        if self.socket.readyState == WebSocket.OPEN then self.socket:send(JSON.stringify(event)) end
    end

    function Client:fail(message)
        self:send({ type = 'error', message = message })
    end

    -- A token bucket: every message takes one, and they come back with time.
    function Client:allowed()
        local now = Date.now()
        self.tokens = math.min(BURST, self.tokens + (now - self.refilledAt) / REFILL)
        self.refilledAt = now
        if self.tokens < 1 then return false end
        self.tokens = self.tokens - 1
        return true
    end

    function Client:leave()
        local room = self.room
        if not room then return end
        self.room = nil
        room:remove(self)
        if room.count == 0 then
            rooms[room.name] = nil
        else
            room:broadcast({ type = 'left', nick = self.nick, members = room:nicknames(), at = Date.now() })
        end
    end

    function Client:join(name)
        name = name:lower()
        if not name:match('^[%w-]+$') or #name > 24 then
            return self:fail('A room name is up to 24 letters, digits and dashes')
        end
        if self.room and self.room.name == name then return self:fail('You are already in #' .. name) end

        local room = roomNamed(name)
        -- Two people in a room cannot go by the same name: the newcomer gets a number.
        local base, suffix = self.nick, 1
        while room:hasNick(self.nick) do
            suffix = suffix + 1
            self.nick = base .. suffix
        end

        self:leave()
        self.room = room
        room:add(self)
        self:send({
            type = 'welcome',
            nick = self.nick,
            room = room.name,
            members = room:nicknames(),
            -- Array.from, so that a room with no history sends [] and not {}.
            history = Array.from(room.history),
        })
        room:broadcast({ type = 'joined', nick = self.nick, members = room:nicknames(), at = Date.now() }, self)
        log(self.nick .. ' joined #' .. room.name)
    end

    function Client:rename(nick)
        if not nick:match('^[%w_-]+$') or #nick > 20 then
            return self:fail('A nickname is up to 20 letters, digits, dashes and underscores')
        end
        if nick == self.nick then return end
        if nick:lower() ~= self.nick:lower() and self.room:hasNick(nick) then
            return self:fail(nick .. ' is taken in this room')
        end
        local previous = self.nick
        self.nick = nick
        self.room:broadcast({ type = 'renamed', from = previous, to = nick, members = self.room:nicknames(), at = Date.now() })
    end

    function Client:say(text, kind)
        local event = { type = kind or 'message', from = self.nick, text = text, at = Date.now() }
        self.room:remember(event)
        self.room:broadcast(event)
    end

    -- What a line starting with a slash does.
    local commands = {}

    function commands.nick(client, argument)
        client:rename(argument)
    end

    function commands.join(client, argument)
        client:join((argument:gsub('^#', '')))
    end

    function commands.me(client, argument)
        if argument == '' then return client:fail('/me needs something to do') end
        client:say(argument, 'action')
    end

    function commands.who(client)
        client:send({ type = 'notice', text = 'In #' .. client.room.name .. ': ' .. table.concat(client.room:nicknames(), ', ') })
    end

    function commands.rooms(client)
        local list = {}
        for name, room in pairs(rooms) do
            list[#list + 1] = ('#%s (%d)'):format(name, room.count)
        end
        table.sort(list)
        client:send({ type = 'notice', text = 'Rooms: ' .. table.concat(list, ', ') })
    end

    function commands.help(client)
        client:send({ type = 'notice', text = 'Commands: /nick <name>, /join <room>, /me <action>, /who, /rooms, /help' })
    end

    function Client:handle(message)
        if not self:allowed() then return self:fail('Slow down a little') end

        if message.type == 'join' then
            if typeof(message.nick) == 'string' and message.nick:match('^[%w_-]+$') and #message.nick <= 20 then
                self.nick = message.nick
            end
            return self:join(typeof(message.room) == 'string' and message.room or 'lobby')
        end
        if not self.room then return self:fail('Join a room first') end
        if message.type ~= 'say' or typeof(message.text) ~= 'string' then
            return self:fail('Unknown message')
        end

        local text = message.text:match('^%s*(.-)%s*$')
        if text == '' then return end
        if utf8.len(text) == nil or utf8.len(text) > MAX_TEXT then
            return self:fail(('A message is up to %d characters'):format(MAX_TEXT))
        end

        local command, argument = text:match('^/(%a+)%s*(.*)$')
        if not command then return self:say(text) end
        local run = commands[command:lower()]
        if not run then return self:fail('Unknown command /' .. command .. ', try /help') end
        run(self, argument)
    end

    ----------------------------------------------------------------------------------------------

    local server = http.createServer(serveFile)
    local sockets = WebSocket.WebSocketServer.new({ server = server, maxPayload = 16 * 1024 })

    sockets:on('connection', function(socket)
        nextId = nextId + 1
        local client = setmetatable({
            socket = socket,
            nick = 'guest' .. nextId,
            tokens = BURST,
            refilledAt = Date.now(),
            alive = true,
        }, Client)

        socket:on('message', function(data, isBinary)
            if isBinary then return client:fail('Text only, please') end
            local ok, message = pcall(JSON.parse, data:toString())
            if not ok or typeof(message) ~= 'object' or message == null then
                return client:fail('Messages are JSON objects')
            end
            client:handle(message)
        end)

        socket:on('pong', function() client.alive = true end)
        socket:on('error', function(err) log('socket error: ' .. err.message) end)
        socket:on('close', function()
            if client.room then log(client.nick .. ' left #' .. client.room.name) end
            client:leave()
        end)
        socket.demoonClient = client
    end)

    -- A connection that went away without saying so answers no ping, and is dropped on the next.
    local heartbeat = setInterval(function()
        sockets.clients:forEach(function(socket)
            local client = socket.demoonClient
            if client and not client.alive then return socket:terminate() end
            if client then client.alive = false end
            socket:ping()
        end)
    end, options.heartbeat or 30000)
    heartbeat:unref()

    -- Resolves once the port is open, to the address the server ended up on.
    local listening = Promise.create(function(resolve)
        server:listen(options.port or 8080, options.host, function()
            resolve(server:address().port)
        end)
    end)

    local chat = { server = server, rooms = rooms }

    function chat.port()
        return listening:await()
    end

    function chat.close()
        clearInterval(heartbeat)
        sockets.clients:forEach(function(socket) socket:terminate() end)
        sockets:close()
        server:close()
    end

    return chat
end

-- Started as a program rather than required as a module.
if demoon.main == __filename then
    local chat = start({ port = tonumber(os.getenv('PORT')) or 8080 })
    print(('The chat is open at http://localhost:%d'):format(chat.port()))
end

return start
