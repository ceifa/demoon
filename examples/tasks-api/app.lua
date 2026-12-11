-- Puts the application together: the repositories over the database, the middleware, the routes
-- and, last, the handler for whatever went wrong on the way.

local express = require('express')
local Database = require('./db')
local Auth = require('./http/auth')
local errors = require('./http/errors')
local logger = require('./http/logger')
local Users = require('./repositories/users')
local Tasks = require('./repositories/tasks')

return function(config)
    local db = Database.open(config.database)
    local users = Users.new(db)
    local context = {
        config = config,
        db = db,
        users = users,
        tasks = Tasks.new(db),
        auth = Auth.new(config, users),
    }

    local app = express()
    app:disable('x-powered-by')
    app:use(logger.middleware({ quiet = config.quiet }))
    app:use(express.json({ limit = '100kb' }))

    app:get('/', function(req, res)
        res:json({
            name = 'tasks-api',
            runtime = ('demoon %s (%s, Node.js %s)'):format(demoon.versions.demoon, _VERSION, process.version),
            uptime = math.floor(process.uptime()),
        })
    end)
    app:use('/auth', require('./routes/auth')(context))
    app:use('/tasks', require('./routes/tasks')(context))

    app:use(errors.fallback)
    app:use(errors.handler(logger))

    return app, context
end
