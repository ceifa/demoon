#!/usr/bin/env demoon
-- A few bots that talk to each other through the chat server: a way to see it work without
-- opening a browser, and a check that it does what it should.
--
--   demoon bots.lua                    starts a server of its own on a free port
--   demoon bots.lua ws://host:port     talks to one that is already running

local WebSocket = require('ws')
local events = require('node:events')
local chalk = require('chalk')
local startServer = require('./server')

local url, chat = ...
if not url then
    chat = startServer({ port = 0, host = '127.0.0.1', quiet = true })
    url = 'ws://127.0.0.1:' .. chat.port()
end

local colors = { chalk.cyan, chalk.magenta, chalk.yellow, chalk.green }

--------------------------------------------------------------------------------------------------
-- A bot is a socket, the events it has received and a way to wait for the next one.
--------------------------------------------------------------------------------------------------

local Bot = {}
Bot.__index = Bot

local count = 0

function Bot.connect(nick, room)
    count = count + 1
    local self = setmetatable({ nick = nick, inbox = {}, waiting = {}, paint = colors[(count - 1) % #colors + 1] }, Bot)
    self.socket = WebSocket.new(url)

    self.socket:on('message', function(data)
        local event = JSON.parse(data:toString())
        -- The server may have had to change the name: the welcome says what it ended up as.
        if event.type == 'welcome' then self.nick = event.nick end
        self:show(event)
        -- Hands the event to whoever is waiting for one like it, or keeps it for later.
        for index, waiter in ipairs(self.waiting) do
            if waiter.matches(event) then
                table.remove(self.waiting, index)
                return waiter.resolve(event)
            end
        end
        self.inbox[#self.inbox + 1] = event
    end)

    events.once(self.socket, 'open'):await()
    self:send({ type = 'join', nick = nick, room = room })
    return self, self:expect('welcome')
end

function Bot:show(event)
    local line
    if event.type == 'message' then
        line = ('<%s> %s'):format(event.from, event.text)
    elseif event.type == 'action' then
        line = ('* %s %s'):format(event.from, event.text)
    elseif event.type == 'welcome' then
        line = ('joined #%s with %s'):format(event.room, table.concat(event.members, ', '))
    elseif event.type == 'joined' or event.type == 'left' then
        line = ('%s %s'):format(event.nick, event.type)
    elseif event.type == 'renamed' then
        line = ('%s is now %s'):format(event.from, event.to)
    else
        line = ('%s: %s'):format(event.type, event.text or event.message)
    end
    print(self.paint(('%-8s'):format(self.nick)) .. chalk.dim(' sees ') .. line)
end

function Bot:send(message)
    self.socket:send(JSON.stringify(message))
end

function Bot:say(text)
    self:send({ type = 'say', text = text })
end

-- The next event of a type, and matching `where` if given: one that already arrived, or else the
-- first to come within two seconds.
function Bot:expect(kind, where)
    local function matches(event)
        return event.type == kind and (not where or where(event))
    end
    for index, event in ipairs(self.inbox) do
        if matches(event) then return table.remove(self.inbox, index) end
    end

    local arrival = Promise.create(function(resolve)
        self.waiting[#self.waiting + 1] = { matches = matches, resolve = resolve }
    end)
    local timeout = demoon.sleep(2000):next(function()
        error(('%s waited for a "%s" that never came'):format(self.nick, kind))
    end)
    return Promise.race({ arrival, timeout }):await()
end

function Bot:close()
    self.socket:close()
    events.once(self.socket, 'close'):await()
end

--------------------------------------------------------------------------------------------------
-- The conversation
--------------------------------------------------------------------------------------------------

local function check(condition, what)
    if not condition then error('expected ' .. what, 2) end
end

local ada = Bot.connect('ada', 'lobby')
local grace, welcome = Bot.connect('grace', 'lobby')
check(table.concat(welcome.members, ',') == 'ada,grace', 'grace to see ada in the room')
ada:expect('joined', function(event) return event.nick == 'grace' end)

ada:say('hello, grace!')
check(grace:expect('message').text == 'hello, grace!', 'grace to hear ada')
ada:expect('message')

grace:say('/me waves')
check(ada:expect('action').text == 'waves', 'ada to see grace wave')
grace:expect('action')

-- A third bot arrives late, under a name that is taken, and gets the history.
local impostor, late = Bot.connect('ada', 'lobby')
check(late.nick == 'ada2', 'the second ada to be renamed, got ' .. late.nick)
check(#late.history == 2 and late.history[1].text == 'hello, grace!', 'the newcomer to receive what was said before')
ada:expect('joined')
grace:expect('joined')

impostor:say('/nick linus')
check(grace:expect('renamed').to == 'linus', 'grace to learn the new name')
ada:expect('renamed')
impostor:expect('renamed')
impostor.nick = 'linus'

impostor:say('/nick grace')
check(impostor:expect('error').message == 'grace is taken in this room', 'a taken name to be refused')

-- Rooms are separate: what is said in one is not heard in another.
grace:say('/join lua')
grace:expect('welcome', function(event) return event.room == 'lua' end)
ada:expect('left', function(event) return event.nick == 'grace' end)
impostor:expect('left')

grace:say('anyone here?')
grace:expect('message')
ada:say('/rooms')
check(ada:expect('notice').text == 'Rooms: #lobby (2), #lua (1)', 'both rooms to be listed')
check(#ada.inbox == 0, 'ada not to hear what grace said in #lua')

-- Too many messages at once are refused.
for index = 1, 8 do
    impostor:say('spam ' .. index)
end
check(impostor:expect('error').message == 'Slow down a little', 'the flood to be stopped')

-- Things that are not messages are answered, not obeyed.
ada.socket:send('this is not JSON')
check(ada:expect('error').message == 'Messages are JSON objects', 'garbage to be refused')
ada:say('/dance')
check(ada:expect('error').message == 'Unknown command /dance, try /help', 'an unknown command to be refused')

for _, bot in ipairs({ ada, grace, impostor }) do
    bot:close()
end
if chat then
    demoon.sleep(20):await()
    check(next(chat.rooms) == nil, 'the rooms to be gone once everybody left')
    chat.close()
end

print(chalk.green('\nThe conversation went as expected.'))
