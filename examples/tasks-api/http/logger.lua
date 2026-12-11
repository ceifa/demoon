-- One line per request, written when the response is done.

local util = require('node:util')

local function paint(style, text)
    return util.styleText(style, tostring(text))
end

local function statusStyle(status)
    if status >= 500 then return 'red' end
    if status >= 400 then return 'yellow' end
    if status >= 300 then return 'cyan' end
    return 'green'
end

local logger = {}

function logger.info(message)
    print(paint('dim', os.date('!%H:%M:%S')) .. ' ' .. message)
end

function logger.error(message, err)
    io.stderr:write(paint('red', 'error ') .. message .. '\n')
    if err then io.stderr:write(paint('dim', tostring(err.traceback or err.stack or err)) .. '\n') end
end

function logger.middleware(options)
    if options.quiet then return function(_, _, next) next() end end

    return function(req, res, next)
        local started = performance.now()
        res:once('finish', function()
            local elapsed = performance.now() - started
            logger.info(('%s %s %s %s'):format(
                paint('bold', req.method),
                req.originalUrl,
                paint(statusStyle(res.statusCode), res.statusCode),
                paint('dim', ('%.1fms'):format(elapsed))
            ))
        end)
        next()
    end
end

return logger
