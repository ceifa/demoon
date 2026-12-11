-- Errors with an HTTP status. A route raises one with `error(errors.notFound(...))`, and the
-- handler at the end of the middleware chain turns whatever was raised into a JSON response.

local errors = {}

local function define(status, code)
    return function(message, details)
        return { status = status, code = code, message = message, details = details }
    end
end

errors.badRequest = define(400, 'bad_request')
errors.unauthorized = define(401, 'unauthorized')
errors.forbidden = define(403, 'forbidden')
errors.notFound = define(404, 'not_found')
errors.conflict = define(409, 'conflict')
errors.validation = define(422, 'validation_failed')

-- What an error looks like by the time Express hands it to the handler below:
--
--   * a table raised by a route is a table again. It crossed Express inside a JS error, and
--     demoon unwraps what Lua raised when it comes back to Lua;
--   * an error thrown by a JS library is that error, and the ones Express knows how to answer
--     (a malformed JSON body, a payload that is too large) carry a `status`;
--   * anything else is a bug, and the client only learns that there was one.
local function describe(err)
    if type(err) == 'table' and err.status then return err.status, err.code, err.message, err.details end
    if typeof(err.status) == 'number' and err.status < 500 then
        return err.status, err.type or 'bad_request', err.message
    end
    return 500, 'internal_error', 'Something went wrong on our side'
end

-- Express recognises an error handler by its four parameters, and demoon reports the number of
-- parameters a Lua function declares as the `length` of the JS function Express sees.
function errors.handler(logger)
    return function(err, req, res, next)
        if res.headersSent then return next(err) end

        local status, code, message, details = describe(err)
        if status >= 500 then logger.error(req.method .. ' ' .. req.originalUrl, err) end
        res:status(status):json({ error = { code = code, message = message, details = details } })
    end
end

-- For the requests no route claimed.
function errors.fallback(req)
    error(errors.notFound(('Nothing answers %s %s'):format(req.method, req.path)))
end

return errors
