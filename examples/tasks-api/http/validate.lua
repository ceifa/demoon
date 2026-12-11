-- Validation with zod. A schema guards one part of the request (the body, the query string or
-- the route parameters), and what it parsed replaces what the client sent in `req.valid`.

local errors = require('./errors')

local validate = {}

-- zod's issues, reduced to what a client needs to fix its request.
local function issuesOf(zodError)
    local issues = {}
    for _, issue in ipairs(zodError.issues) do
        issues[#issues + 1] = {
            path = issue.path:join('.'),
            message = issue.message,
        }
    end
    return issues
end

function validate.parse(schema, value, what)
    local result = schema:safeParse(value)
    if not result.success then
        error(errors.validation(('The %s is not valid'):format(what), issuesOf(result.error)), 0)
    end
    return result.data
end

local function middleware(part, what)
    return function(schema)
        return function(req, res, next)
            -- Express 5 leaves req.body undefined when there is none.
            local value = req[part]
            if value == nil then value = {} end
            req.valid = req.valid or {}
            req.valid[part] = validate.parse(schema, value, what)
            next()
        end
    end
end

validate.body = middleware('body', 'request body')
validate.query = middleware('query', 'query string')
validate.params = middleware('params', 'address')

return validate
