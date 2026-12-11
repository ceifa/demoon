#!/usr/bin/env demoon
-- A client for the API that doubles as its test: it starts the server on a free port, with an
-- empty in-memory database, and goes through every route with `fetch`, checking each answer.
--
--   demoon smoke.lua

local createApp = require('./app')

local app, context = createApp({
    database = ':memory:',
    jwtSecret = 'smoke-test-secret',
    tokenLifetime = '5m',
    bcryptRounds = 4,
    quiet = true,
})

-- `listen` calls back once the port is open; a promise turns that into something to await.
local server
Promise.create(function(resolve)
    server = app:listen(0, '127.0.0.1', resolve)
end):await()
local base = 'http://127.0.0.1:' .. server:address().port

--------------------------------------------------------------------------------------------------
-- A very small HTTP client and test harness
--------------------------------------------------------------------------------------------------

local token

local function request(method, path, body)
    local headers = { accept = 'application/json' }
    if token then headers.authorization = 'Bearer ' .. token end
    if body ~= nil then headers['content-type'] = 'application/json' end

    local response = fetch(base .. path, {
        method = method,
        headers = headers,
        body = type(body) == 'table' and JSON.stringify(body) or body,
    }):await()

    local text = response:text():await()
    return response.status, text ~= '' and JSON.parse(text) or nil, response.headers
end

local passed, failed = 0, 0

local function check(description, fn)
    local ok, reason = pcall(fn)
    if ok then
        passed = passed + 1
        print('  ✓ ' .. description)
    else
        failed = failed + 1
        print('  ✗ ' .. description .. '\n      ' .. tostring(reason))
    end
end

local function expect(actual, expected, what)
    if actual ~= expected then
        error(('%s: expected %s, got %s'):format(what or 'value', demoon.inspect(expected), demoon.inspect(actual)), 2)
    end
end

--------------------------------------------------------------------------------------------------
print('accounts')
--------------------------------------------------------------------------------------------------

check('the root says what is running', function()
    local status, body = request('GET', '/')
    expect(status, 200, 'status')
    expect(body.name, 'tasks-api', 'name')
end)

check('a registration that is not valid says why, field by field', function()
    local status, body = request('POST', '/auth/register', { email = 'not-an-email', password = 'short' })
    expect(status, 422, 'status')
    expect(body.error.code, 'validation_failed', 'code')
    expect(#body.error.details, 3, 'number of issues')
end)

check('a body that is not JSON is a 400', function()
    local status, body = request('POST', '/auth/register', '{"email": ')
    expect(status, 400, 'status')
    expect(body.error.code, 'entity.parse.failed', 'code')
end)

check('registering answers with the user and a token', function()
    local status, body = request('POST', '/auth/register', {
        email = 'ana@example.com', name = '  Ana  ', password = 'correct horse',
    })
    expect(status, 201, 'status')
    expect(body.user.name, 'Ana', 'trimmed name')
    expect(body.user.password_hash, nil, 'the hash stays inside')
    expect(type(body.token), 'string', 'token')
end)

check('the same email cannot register twice, whatever its case', function()
    local status, body = request('POST', '/auth/register', {
        email = 'ANA@example.com', name = 'Other', password = 'correct horse',
    })
    expect(status, 409, 'status')
    expect(body.error.code, 'conflict', 'code')
end)

check('a wrong password does not log in', function()
    local status = request('POST', '/auth/login', { email = 'ana@example.com', password = 'wrong horse' })
    expect(status, 401, 'status')
end)

check('the tasks are closed to strangers', function()
    expect(request('GET', '/tasks'), 401, 'without a token')
    token = 'not.a.token'
    local status, body = request('GET', '/tasks')
    expect(status, 401, 'with a forged token')
    expect(body.error.message:match('^The token is not valid') ~= nil, true, 'reason')
    token = nil
end)

check('the right password logs in', function()
    local status, body = request('POST', '/auth/login', { email = 'ana@example.com', password = 'correct horse' })
    expect(status, 200, 'status')
    token = body.token
    local _, me = request('GET', '/auth/me')
    expect(me.user.email, 'ana@example.com', 'who the token belongs to')
end)

--------------------------------------------------------------------------------------------------
print('tasks')
--------------------------------------------------------------------------------------------------

local ids = {}

check('creating a task fills in the defaults', function()
    local status, task, headers = request('POST', '/tasks', { title = 'Write the report' })
    expect(status, 201, 'status')
    expect(task.priority, 'normal', 'priority')
    expect(task.done, false, 'done')
    expect(task.notes, null, 'notes')
    expect(Array.isArray(task.tags) and #task.tags, 0, 'tags is an empty array')
    expect(headers:get('location'), '/tasks/' .. task.id, 'location')
    ids.report = task.id
end)

check('creating several at once, with tags, dates and priorities', function()
    local drafts = {
        groceries = { title = 'Buy groceries', priority = 'low', tags = { 'home', 'Errands' }, dueDate = '2020-01-15' },
        taxes = { title = 'File the taxes', priority = 'high', tags = { 'money' }, dueDate = '2999-04-30', notes = 'Ask Rui about the forms' },
        gym = { title = 'Renew the gym membership', tags = { 'health', 'money' } },
    }
    -- The requests go out together; the server is as asynchronous in Lua as it would be in JS.
    local names, pending = {}, {}
    for name, draft in pairs(drafts) do
        names[#names + 1] = name
        pending[#pending + 1] = async(function() return select(2, request('POST', '/tasks', draft)) end)()
    end
    local created = Promise.all(pending):await()
    for index, name in ipairs(names) do
        ids[name] = created[index].id
    end
    expect(created[1].title ~= nil and #created, 3, 'tasks created')

    local _, groceries = request('GET', '/tasks/' .. ids.groceries)
    expect(table.concat(groceries.tags, ','), 'errands,home', 'tags are lowercased and sorted')
end)

check('a task that makes no sense is refused', function()
    local status, body = request('POST', '/tasks', { title = '', priority = 'urgent', color = 'red' })
    expect(status, 422, 'status')
    expect(#body.error.details >= 3, true, 'an issue per problem')
end)

check('listing pages through everything', function()
    local _, first = request('GET', '/tasks?perPage=3&sort=title')
    expect(first.total, 4, 'total')
    expect(first.pages, 2, 'pages')
    expect(#first.tasks, 3, 'first page')
    expect(first.tasks[1].title, 'Buy groceries', 'sorted by title')
    local _, second = request('GET', '/tasks?perPage=3&sort=title&page=2')
    expect(#second.tasks, 1, 'second page')
    local _, beyond = request('GET', '/tasks?perPage=3&page=9')
    expect(Array.isArray(beyond.tasks) and #beyond.tasks, 0, 'a page past the end is an empty array')
end)

check('filtering by tag, priority, text and date', function()
    local function titles(query)
        local status, body = request('GET', '/tasks?' .. query)
        expect(status, 200, 'status of ' .. query)
        local list = {}
        for _, task in ipairs(body.tasks) do
            list[#list + 1] = task.title
        end
        return table.concat(list, ' | ')
    end
    expect(titles('tag=money&sort=title'), 'File the taxes | Renew the gym membership', 'by tag')
    expect(titles('priority=high'), 'File the taxes', 'by priority')
    expect(titles('search=rui'), 'File the taxes', 'by text, in the notes')
    expect(titles('search=100%25'), '', 'a % in the search is only a %')
    expect(titles('dueBefore=2021-01-01'), 'Buy groceries', 'by due date')
    expect(titles('sort=due&order=desc'):match('^File the taxes | Buy groceries') ~= nil, true, 'latest due date first')
    expect(titles('sort=priority'):match('^File the taxes') ~= nil, true, 'high priority first')
    expect(titles('done=true'), '', 'nothing is done yet')
end)

check('a query string that is not valid is refused', function()
    expect(request('GET', '/tasks?perPage=1000'), 422, 'perPage too large')
    expect(request('GET', '/tasks?sort=color'), 422, 'unknown sort')
    expect(request('GET', '/tasks/abc'), 422, 'an id that is not a number')
end)

check('updating changes only what was sent', function()
    local status, task = request('PATCH', '/tasks/' .. ids.taxes, { done = true, notes = null })
    expect(status, 200, 'status')
    expect(task.done, true, 'done')
    expect(task.notes, null, 'notes cleared')
    expect(task.priority, 'high', 'priority kept')
    expect(task.tags[1], 'money', 'tags kept')

    -- `{}` is an empty object to JSON, and an object is not a list of tags: Array() is [].
    local _, reopened = request('PATCH', '/tasks/' .. ids.taxes, { done = false, tags = Array() })
    expect(reopened.doneAt, null, 'reopened')
    expect(#reopened.tags, 0, 'tags replaced by none')

    expect(request('PATCH', '/tasks/' .. ids.taxes, {}), 422, 'an empty update')
end)

check('the statistics add up', function()
    request('PATCH', '/tasks/' .. ids.report, { done = true, tags = { 'money' } })
    local _, stats = request('GET', '/tasks/stats')
    expect(stats.total, 4, 'total')
    expect(stats.done, 1, 'done')
    expect(stats.pending, 3, 'pending')
    expect(stats.overdue, 1, 'overdue: the groceries were due in 2020')
    expect(stats.pendingByPriority.high, 1, 'pending with high priority')
    expect(stats.topTags[1].tag, 'money', 'most used tag')
    expect(stats.topTags[1].count, 2, 'times it is used')
end)

check('deleting removes the task, once', function()
    expect(request('DELETE', '/tasks/' .. ids.gym), 204, 'first time')
    expect(request('DELETE', '/tasks/' .. ids.gym), 404, 'second time')
    expect(request('GET', '/tasks/' .. ids.gym), 404, 'reading it afterwards')
end)

check('one account cannot see the tasks of another', function()
    local mine = token
    local _, other = request('POST', '/auth/register', {
        email = 'rui@example.com', name = 'Rui', password = 'another horse',
    })
    token = other.token
    local _, list = request('GET', '/tasks')
    expect(list.total, 0, 'a new account starts empty')
    expect(request('GET', '/tasks/' .. ids.report), 404, 'reading')
    expect(request('PATCH', '/tasks/' .. ids.report, { title = 'Mine now' }), 404, 'changing')
    expect(request('DELETE', '/tasks/' .. ids.report), 404, 'deleting')
    token = mine
end)

check('an address nothing answers is a 404 in JSON', function()
    local status, body = request('GET', '/nothing/here')
    expect(status, 404, 'status')
    expect(body.error.message, 'Nothing answers GET /nothing/here', 'message')
end)

--------------------------------------------------------------------------------------------------

server:close()
context.db:close()

print(('\n%d passed, %d failed'):format(passed, failed))
os.exit(failed == 0)
