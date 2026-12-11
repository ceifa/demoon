-- A thin layer over node:sqlite, which ships with Node.js: prepared statements are cached,
-- transactions are a function call, and the schema is brought up to date on open.

local sqlite = require('node:sqlite')

local migrations = {
    [[
    CREATE TABLE users (
        id            INTEGER PRIMARY KEY,
        email         TEXT NOT NULL UNIQUE COLLATE NOCASE,
        name          TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );
    ]],
    [[
    CREATE TABLE tasks (
        id          INTEGER PRIMARY KEY,
        user_id     INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
        title       TEXT NOT NULL,
        notes       TEXT,
        priority    TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('low', 'normal', 'high')),
        due_date    TEXT,
        done_at     TEXT,
        created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );
    CREATE INDEX tasks_by_user ON tasks (user_id, done_at, due_date);
    ]],
    [[
    CREATE TABLE task_tags (
        task_id INTEGER NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
        tag     TEXT NOT NULL,
        PRIMARY KEY (task_id, tag)
    ) WITHOUT ROWID;
    ]],
}

local Database = {}
Database.__index = Database

function Database.open(path)
    local self = setmetatable({ handle = sqlite.DatabaseSync.new(path), statements = {} }, Database)
    self.handle:exec('PRAGMA foreign_keys = ON')
    if path ~= ':memory:' then self.handle:exec('PRAGMA journal_mode = WAL') end
    self:migrate()
    return self
end

-- Applies the migrations this database has not seen yet, each in a transaction of its own.
function Database:migrate()
    local version = self:get('PRAGMA user_version').user_version
    for index = version + 1, #migrations do
        self:transaction(function()
            self.handle:exec(migrations[index])
            -- PRAGMA takes no parameters, and the index is ours, not a user's.
            self.handle:exec(('PRAGMA user_version = %d'):format(index))
        end)
    end
end

function Database:prepare(sql)
    local statement = self.statements[sql]
    if not statement then
        statement = self.handle:prepare(sql)
        self.statements[sql] = statement
    end
    return statement
end

-- Every row, as a JS array of JS objects. Parameters are positional; pass `null` for a NULL.
function Database:all(sql, ...)
    return self:prepare(sql):all(...)
end

-- The first row, or nil.
function Database:get(sql, ...)
    return self:prepare(sql):get(...)
end

-- Runs a statement and returns how many rows it changed and the id of the last one inserted.
function Database:run(sql, ...)
    local result = self:prepare(sql):run(...)
    return result.changes, result.lastInsertRowid
end

-- Runs `fn` inside a transaction: committed when it returns, rolled back when it raises.
-- Nested calls join the transaction that is already open.
function Database:transaction(fn)
    if self.inTransaction then return fn() end

    self.inTransaction = true
    self.handle:exec('BEGIN IMMEDIATE')
    local results = table.pack(pcall(fn))
    self.inTransaction = false

    if not results[1] then
        self.handle:exec('ROLLBACK')
        error(results[2], 0)
    end
    self.handle:exec('COMMIT')
    return table.unpack(results, 2, results.n)
end

function Database:close()
    self.statements = {}
    self.handle:close()
end

return Database
