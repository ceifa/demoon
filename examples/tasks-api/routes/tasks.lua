local express = require('express')
local errors = require('../http/errors')
local validate = require('../http/validate')
local schemas = require('../schemas')

return function(context)
    local tasks = context.tasks
    local router = express.Router()

    -- Everything below is about the tasks of whoever is asking.
    router:use(context.auth:required())

    local function taskOr404(task)
        if not task then error(errors.notFound('There is no such task'), 0) end
        return task
    end

    router:get('/', validate.query(schemas.listTasks), function(req, res)
        local filters = req.valid.query
        local page, total = tasks:list(req.user.id, filters)
        res:json({
            tasks = Array.from(page),
            page = filters.page,
            perPage = filters.perPage,
            total = total,
            pages = math.max(1, math.ceil(total / filters.perPage)),
        })
    end)

    router:get('/stats', function(req, res)
        res:json(tasks:stats(req.user.id))
    end)

    router:post('/', validate.body(schemas.createTask), function(req, res)
        local task = tasks:create(req.user.id, req.valid.body)
        res:status(201):location(req.baseUrl .. '/' .. task.id):json(task)
    end)

    router:get('/:id', validate.params(schemas.taskId), function(req, res)
        res:json(taskOr404(tasks:find(req.user.id, req.valid.params.id)))
    end)

    router:patch('/:id', validate.params(schemas.taskId), validate.body(schemas.updateTask), function(req, res)
        res:json(taskOr404(tasks:update(req.user.id, req.valid.params.id, req.valid.body)))
    end)

    router:delete('/:id', validate.params(schemas.taskId), function(req, res)
        if not tasks:remove(req.user.id, req.valid.params.id) then taskOr404(nil) end
        res:status(204):send()
    end)

    return router
end
