-- JSX without the syntax. What a compiler makes of `<li class="done">text</li>` is a call,
-- `createElement('li', { class: 'done' }, 'text')`, and a call is something Lua can make. This
-- module gives it a shape that reads well in Lua:
--
--     h.li { class = 'done', 'text' }
--
-- The named fields of the table are the props and the numbered ones are the children, which is
-- the one thing a Lua table can say that a JS object and a JS array cannot say together.

local jsx = require('hono/jsx')

-- A child that is a Lua table is a list of children, and one that is nil or false renders
-- nothing, as in JSX: `condition and h.p 'shown'`.
local function append(children, child)
    if type(child) == 'table' then
        for _, each in ipairs(child) do
            append(children, each)
        end
    elseif child then
        children[#children + 1] = child
    end
end

local function create(tag, spec)
    -- A single child, without the braces: h.h1 'Title'.
    if type(spec) ~= 'table' then return jsx.createElement(tag, {}, spec) end

    local props, count = {}, 0
    for key, value in pairs(spec) do
        if math.type(key) ~= 'integer' then
            props[key] = value
        elseif key > count then
            count = key
        end
    end
    local children = {}
    for index = 1, count do
        append(children, spec[index])
    end
    return jsx.createElement(tag, props, table.unpack(children))
end

-- h.div, h.a, h.anything: one function per tag, made the first time it is asked for.
local h = setmetatable({}, {
    __index = function(self, tag)
        local function element(spec)
            return create(tag, spec)
        end
        rawset(self, tag, element)
        return element
    end,
})

-- A component is a function from props to an element, as in JSX, and is used like a tag:
--
--     local Card = component(function(props) return h.section { h.h2(props.title), props.children } end)
--     Card { title = 'Hello', h.p 'A child.' }
--
-- Hono calls the function when it renders, so `props` is the JS object the table became: a list
-- in it is a JS array, which `ipairs` walks all the same.
local function component(render)
    return function(spec)
        return create(render, spec)
    end
end

return { h = h, component = component }
