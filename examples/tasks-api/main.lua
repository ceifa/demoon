#!/usr/bin/env demoon
-- A task list behind a REST API, written in Lua on top of the Node.js ecosystem:
--
--   express        routing and middleware
--   node:sqlite    storage (part of Node.js itself)
--   zod            validation of everything a client sends
--   jsonwebtoken   sessions
--   bcryptjs       password hashing
--
-- Run it with `demoon main.lua`, or with `demoon --watch main.lua` to restart on every change.
-- See smoke.lua for a client that exercises every route.

local config = require('./config')
local createApp = require('./app')
local logger = require('./http/logger')

local app, context = createApp(config)

local server
server = app:listen(config.port, function()
    logger.info(('tasks-api is listening on http://localhost:%d'):format(server:address().port))
    logger.info(('storing data in %s'):format(config.database))
end)

-- Stops taking connections, lets the open ones finish and closes the database.
local function shutdown(signal)
    logger.info(signal .. ' received, shutting down')
    server:close(function()
        context.db:close()
        process.exit(0)
    end)
end

for _, signal in ipairs({ 'SIGINT', 'SIGTERM' }) do
    process:once(signal, function() shutdown(signal) end)
end
