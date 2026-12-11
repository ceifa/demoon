-- Passwords and tokens: bcrypt for the first, JSON Web Tokens for the second.

local bcrypt = require('bcryptjs')
local jwt = require('jsonwebtoken')
local errors = require('./errors')

local Auth = {}
Auth.__index = Auth

function Auth.new(config, users)
    return setmetatable({ config = config, users = users }, Auth)
end

-- Both of these are promises, since hashing is deliberately slow: await them.
function Auth:hashPassword(password)
    return bcrypt.hash(password, self.config.bcryptRounds)
end

function Auth:checkPassword(password, hash)
    return bcrypt.compare(password, hash)
end

function Auth:issueToken(user)
    return jwt.sign({ sub = tostring(user.id), name = user.name }, self.config.jwtSecret, {
        expiresIn = self.config.tokenLifetime,
    })
end

-- The user a token belongs to, or nil and the reason there is none.
function Auth:authenticate(header)
    local token = type(header) == 'string' and header:match('^[Bb]earer%s+(%S+)$')
    if not token then return nil, 'Send the token as "Authorization: Bearer <token>"' end

    -- jwt.verify throws on a token that is malformed, forged or expired.
    local ok, payload = pcall(jwt.verify, token, self.config.jwtSecret)
    if not ok then return nil, 'The token is not valid: ' .. payload.message end

    local user = self.users:find(tonumber(payload.sub))
    if not user then return nil, 'The account behind this token no longer exists' end
    return user
end

-- Middleware for the routes that need to know who is asking. Sets `req.user`.
function Auth:required()
    return function(req, res, next)
        local user, reason = self:authenticate(req.headers.authorization)
        if not user then error(errors.unauthorized(reason), 0) end
        req.user = user
        next()
    end
end

return Auth
