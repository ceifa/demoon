-- The templates, with Handlebars: one layout around everything, a partial per repeated piece,
-- and a few helpers written in Lua.

local fs = require('node:fs')
local path = require('node:path')
local Handlebars = require('handlebars')

local templates = {}

local longDate = Intl.DateTimeFormat.new('en', { dateStyle = 'long', timeZone = 'UTC' })

-- Handlebars gives a helper its arguments, then an `options` object, and the context as `this`.
-- A Lua function only sees the arguments, which is all that most helpers need.
local helpers = {}

function helpers.date(value)
    return longDate:format(value)
end

function helpers.isoDate(value)
    return value:toISOString()
end

function helpers.day(value)
    return value:toISOString():sub(1, 10)
end

function helpers.plural(count, singular, plural)
    return ('%d %s'):format(count, count == 1 and singular or plural)
end

function helpers.eq(a, b)
    return a == b
end

-- A block helper needs the context it was called in, which Handlebars passes as `this`:
-- demoon.method hands it over as the first argument.
--
--   {{#indent 12}} ... {{/indent}}   indents the lines of what it wraps
--
-- Except inside <pre>, where the extra spaces would be part of what the reader sees.
helpers.indent = demoon.method(function(context, spaces, options)
    local padding = (' '):rep(spaces)
    local html = options.fn(context)
    local pieces, position = {}, 1
    while true do
        local open, close = html:find('<pre.-</pre>', position)
        local outside = html:sub(position, open and open - 1 or -1)
        pieces[#pieces + 1] = (outside:gsub('([^\n]+)', padding .. '%1'))
        if not open then break end
        pieces[#pieces + 1] = html:sub(open, close)
        position = close + 1
    end
    return table.concat(pieces)
end)

local function readTemplate(file)
    return fs.readFileSync(file, 'utf8')
end

-- Compiles everything in the templates directory. Returns a function that renders a template by
-- name into a whole page.
function templates.load(directory, site)
    local engine = Handlebars.create()
    for name, helper in pairs(helpers) do
        engine:registerHelper(name, helper)
    end

    local partials = path.join(directory, 'partials')
    for _, file in ipairs(fs.readdirSync(partials)) do
        engine:registerPartial(path.basename(file, '.hbs'), readTemplate(path.join(partials, file)))
    end

    local compiled = {}
    for _, file in ipairs(fs.readdirSync(directory)) do
        if file:match('%.hbs$') then
            compiled[path.basename(file, '.hbs')] = engine:compile(readTemplate(path.join(directory, file)))
        end
    end
    local layout = assert(compiled.layout, 'the templates need a layout.hbs')

    return function(name, context)
        local template = assert(compiled[name], 'there is no template called ' .. name)
        context.site = site
        -- The body is rendered first, and handed to the layout as HTML to put in its place.
        context.body = template(context)
        return layout(context)
    end
end

return templates
