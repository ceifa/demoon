-- A room: who is in it, and the last things that were said.

local Room = {}
Room.__index = Room

local HISTORY_SIZE = 50

function Room.new(name)
    return setmetatable({ name = name, members = {}, count = 0, history = {} }, Room)
end

function Room:add(client)
    self.members[client] = true
    self.count = self.count + 1
end

function Room:remove(client)
    if not self.members[client] then return end
    self.members[client] = nil
    self.count = self.count - 1
end

function Room:nicknames()
    local names = {}
    for client in pairs(self.members) do
        names[#names + 1] = client.nick
    end
    table.sort(names, function(a, b) return a:lower() < b:lower() end)
    return names
end

function Room:hasNick(nick)
    for client in pairs(self.members) do
        if client.nick:lower() == nick:lower() then return true end
    end
    return false
end

-- Keeps an event for whoever joins later, dropping the oldest once there are too many.
function Room:remember(event)
    local history = self.history
    history[#history + 1] = event
    if #history > HISTORY_SIZE then table.remove(history, 1) end
end

-- Sends an event to everyone in the room, except `skip` if there is one.
function Room:broadcast(event, skip)
    for client in pairs(self.members) do
        if client ~= skip then client:send(event) end
    end
end

return Room
