local express = require('express')
local errors = require('../http/errors')
local validate = require('../http/validate')
local schemas = require('../schemas')

return function(context)
    local users, auth = context.users, context.auth
    local router = express.Router()

    -- Hashing a password takes a while on purpose, and bcrypt does it off the main thread. The
    -- handler is `async` so that it can await the hash while other requests are served; Express
    -- waits for the promise it returns, and sends a rejection to the error handler.
    router:post('/register', validate.body(schemas.register), async(function(req, res)
        local fields = req.valid.body
        if users:findByEmail(fields.email) then
            error(errors.conflict('There is already an account with this email'))
        end

        local user = users:create({
            email = fields.email,
            name = fields.name,
            passwordHash = auth:hashPassword(fields.password):await(),
        })
        res:status(201):json({ user = user, token = auth:issueToken(user) })
    end))

    router:post('/login', validate.body(schemas.login), async(function(req, res)
        local fields = req.valid.body
        local row = users:findByEmail(fields.email)
        -- The same answer whether the email or the password is wrong, so that nobody can use the
        -- difference to find out who has an account.
        if not row or not auth:checkPassword(fields.password, row.password_hash):await() then
            error(errors.unauthorized('Wrong email or password'))
        end

        local user = users.present(row)
        res:json({ user = user, token = auth:issueToken(user) })
    end))

    router:get('/me', auth:required(), function(req, res)
        res:json({ user = req.user })
    end)

    return router
end
