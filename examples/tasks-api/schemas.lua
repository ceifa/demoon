-- The shape of everything a client may send, described with zod.

local z = require('zod')

local id = z.coerce.number():int():positive()
local priority = z.enum({ 'low', 'normal', 'high' })
local tag = z.string():trim():toLowerCase():min(1):max(24):regex(RegExp.new('^[a-z0-9-]+$'), 'Use letters, digits and dashes')
local dueDate = z.iso.date()

-- `true`, `false`, `1` and `0` in a query string, where everything is text.
local flag = z.enum({ 'true', 'false', '1', '0' }):transform(function(value)
    return value == 'true' or value == '1'
end)

local schemas = {}

schemas.register = z.object({
    email = z.email():max(254),
    name = z.string():trim():min(1):max(80),
    password = z.string():min(8, 'Use at least 8 characters'):max(72),
})

schemas.login = z.object({
    email = z.email(),
    password = z.string():min(1),
})

schemas.taskId = z.object({ id = id })

schemas.createTask = z.strictObject({
    title = z.string():trim():min(1):max(200),
    notes = z.string():max(2000):nullable():optional(),
    priority = priority:default('normal'),
    dueDate = dueDate:nullable():optional(),
    tags = z.array(tag):max(10):default(Array()),
})

-- Every field is optional when updating, but at least one has to be there.
schemas.updateTask = z.strictObject({
    title = z.string():trim():min(1):max(200):optional(),
    notes = z.string():max(2000):nullable():optional(),
    priority = priority:optional(),
    dueDate = dueDate:nullable():optional(),
    done = z.boolean():optional(),
    tags = z.array(tag):max(10):optional(),
}):refine(function(changes)
    return #Object.keys(changes) > 0
end, 'Send at least one field to change')

schemas.listTasks = z.object({
    done = flag:optional(),
    priority = priority:optional(),
    tag = tag:optional(),
    search = z.string():trim():min(1):max(100):optional(),
    dueBefore = dueDate:optional(),
    sort = z.enum({ 'created', 'due', 'priority', 'title' }):default('created'),
    order = z.enum({ 'asc', 'desc' }):default('asc'),
    page = z.coerce.number():int():min(1):default(1),
    perPage = z.coerce.number():int():min(1):max(100):default(20),
})

return schemas
