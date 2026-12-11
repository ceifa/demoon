-- Everything the server can be told from outside, read once from the environment.

local function number(name, default)
    local value = os.getenv(name)
    if value == nil or value == '' then return default end
    return assert(tonumber(value), name .. ' must be a number, got ' .. value)
end

return {
    port = number('PORT', 3000),
    -- A file path to keep the data, or :memory: to start empty every time.
    database = os.getenv('DATABASE') or ':memory:',
    jwtSecret = os.getenv('JWT_SECRET') or 'only-for-development',
    tokenLifetime = os.getenv('TOKEN_LIFETIME') or '2h',
    -- The cost of a password hash. Low by default so that the example is quick to play with.
    bcryptRounds = number('BCRYPT_ROUNDS', 6),
    quiet = os.getenv('QUIET') == '1',
}
