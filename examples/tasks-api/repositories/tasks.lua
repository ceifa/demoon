local Tasks = {}
Tasks.__index = Tasks

function Tasks.new(db)
    return setmetatable({ db = db }, Tasks)
end

-- What `null` is to JS and SQL, `nil` is to Lua. A column that is NULL arrives as the `null`
-- sentinel, and a field the client did not send is nil: this turns either into a NULL to store.
local function nullable(value)
    if value == nil then return null end
    return value
end

local function present(row, tags)
    return {
        id = row.id,
        title = row.title,
        notes = row.notes,
        priority = row.priority,
        dueDate = row.due_date,
        done = row.done_at ~= null,
        doneAt = row.done_at,
        -- An empty Lua table would become {} in JSON; Array.from makes it [].
        tags = Array.from(tags or {}),
        createdAt = row.created_at,
        updatedAt = row.updated_at,
    }
end

function Tasks:tagsOf(taskId)
    local tags = {}
    for _, row in ipairs(self.db:all('SELECT tag FROM task_tags WHERE task_id = ? ORDER BY tag', taskId)) do
        tags[#tags + 1] = row.tag
    end
    return tags
end

function Tasks:setTags(taskId, tags)
    self.db:run('DELETE FROM task_tags WHERE task_id = ?', taskId)
    for _, tag in ipairs(tags) do
        self.db:run('INSERT OR IGNORE INTO task_tags (task_id, tag) VALUES (?, ?)', taskId, tag)
    end
end

function Tasks:find(userId, taskId)
    local row = self.db:get('SELECT * FROM tasks WHERE id = ? AND user_id = ?', taskId, userId)
    return row and present(row, self:tagsOf(taskId))
end

function Tasks:create(userId, fields)
    return self.db:transaction(function()
        local _, id = self.db:run(
            'INSERT INTO tasks (user_id, title, notes, priority, due_date) VALUES (?, ?, ?, ?, ?)',
            userId, fields.title, nullable(fields.notes), fields.priority, nullable(fields.dueDate)
        )
        self:setTags(id, fields.tags)
        return self:find(userId, id)
    end)
end

-- The columns a client may change, and where each comes from in the request.
local updatable = {
    title = 'title',
    notes = 'notes',
    priority = 'priority',
    dueDate = 'due_date',
}

function Tasks:update(userId, taskId, changes)
    return self.db:transaction(function()
        if not self:find(userId, taskId) then return nil end

        local assignments, values = { "updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')" }, {}
        for field, column in pairs(updatable) do
            -- nil is "not sent", null is "clear it".
            if changes[field] ~= nil then
                assignments[#assignments + 1] = column .. ' = ?'
                values[#values + 1] = changes[field]
            end
        end
        if changes.done == true then
            assignments[#assignments + 1] = "done_at = coalesce(done_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))"
        elseif changes.done == false then
            assignments[#assignments + 1] = 'done_at = NULL'
        end

        values[#values + 1] = taskId
        self.db:run(('UPDATE tasks SET %s WHERE id = ?'):format(table.concat(assignments, ', ')), table.unpack(values))
        if changes.tags ~= nil then self:setTags(taskId, changes.tags) end
        return self:find(userId, taskId)
    end)
end

function Tasks:remove(userId, taskId)
    local changes = self.db:run('DELETE FROM tasks WHERE id = ? AND user_id = ?', taskId, userId)
    return changes > 0
end

local sortColumns = {
    created = 'tasks.created_at',
    due = 'tasks.due_date IS NULL, tasks.due_date',
    priority = "CASE tasks.priority WHEN 'high' THEN 0 WHEN 'normal' THEN 1 ELSE 2 END",
    title = 'tasks.title COLLATE NOCASE',
}

-- A page of the tasks matching the filters, and how many match in all.
function Tasks:list(userId, filters)
    local where, values = { 'tasks.user_id = ?' }, { userId }
    local function filter(condition, value)
        where[#where + 1] = condition
        values[#values + 1] = value
    end

    if filters.done == true then where[#where + 1] = 'tasks.done_at IS NOT NULL' end
    if filters.done == false then where[#where + 1] = 'tasks.done_at IS NULL' end
    if filters.priority then filter('tasks.priority = ?', filters.priority) end
    if filters.dueBefore then filter('tasks.due_date < ?', filters.dueBefore) end
    if filters.tag then
        filter('EXISTS (SELECT 1 FROM task_tags WHERE task_id = tasks.id AND tag = ?)', filters.tag)
    end
    if filters.search then
        local pattern = '%' .. filters.search:gsub('[%%_\\]', '\\%0') .. '%'
        where[#where + 1] = "(tasks.title LIKE ? ESCAPE '\\' OR tasks.notes LIKE ? ESCAPE '\\')"
        values[#values + 1] = pattern
        values[#values + 1] = pattern
    end

    local conditions = table.concat(where, ' AND ')
    local total = self.db:get('SELECT count(*) AS total FROM tasks WHERE ' .. conditions, table.unpack(values)).total

    -- The column and the direction come from a fixed list, never from the request itself.
    local direction = filters.order == 'desc' and 'DESC' or 'ASC'
    local sql = ('SELECT * FROM tasks WHERE %s ORDER BY %s %s, tasks.id %s LIMIT ? OFFSET ?'):format(
        conditions, sortColumns[filters.sort], direction, direction
    )
    values[#values + 1] = filters.perPage
    values[#values + 1] = (filters.page - 1) * filters.perPage

    local tasks = {}
    for _, row in ipairs(self.db:all(sql, table.unpack(values))) do
        tasks[#tasks + 1] = present(row, self:tagsOf(row.id))
    end
    return tasks, total
end

function Tasks:stats(userId)
    local totals = self.db:get([[
        SELECT count(*) AS total,
               count(done_at) AS done,
               count(*) FILTER (WHERE done_at IS NULL AND due_date < date('now')) AS overdue
        FROM tasks WHERE user_id = ?
    ]], userId)

    local byPriority = { low = 0, normal = 0, high = 0 }
    local rows = self.db:all(
        'SELECT priority, count(*) AS count FROM tasks WHERE user_id = ? AND done_at IS NULL GROUP BY priority',
        userId
    )
    for _, row in ipairs(rows) do
        byPriority[row.priority] = row.count
    end

    local tags = {}
    rows = self.db:all([[
        SELECT tag, count(*) AS count FROM task_tags
        JOIN tasks ON tasks.id = task_tags.task_id
        WHERE tasks.user_id = ? GROUP BY tag ORDER BY count DESC, tag LIMIT 10
    ]], userId)
    for _, row in ipairs(rows) do
        tags[#tags + 1] = { tag = row.tag, count = row.count }
    end

    return {
        total = totals.total,
        done = totals.done,
        pending = totals.total - totals.done,
        overdue = totals.overdue,
        pendingByPriority = byPriority,
        topTags = Array.from(tags),
    }
end

return Tasks
