local Users = {}
Users.__index = Users

function Users.new(db)
    return setmetatable({ db = db }, Users)
end

-- A user as the API shows it: never with the password hash.
local function present(row)
    if not row then return nil end
    return { id = row.id, email = row.email, name = row.name, createdAt = row.created_at }
end

function Users:find(id)
    return present(self.db:get('SELECT * FROM users WHERE id = ?', id))
end

-- The row itself, hash included, for checking a password.
function Users:findByEmail(email)
    return self.db:get('SELECT * FROM users WHERE email = ?', email)
end

function Users:create(fields)
    local _, id = self.db:run(
        'INSERT INTO users (email, name, password_hash) VALUES (?, ?, ?)',
        fields.email, fields.name, fields.passwordHash
    )
    return self:find(id)
end

Users.present = present

return Users
