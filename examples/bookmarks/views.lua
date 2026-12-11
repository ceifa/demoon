-- The pages, as components. Nothing here knows about HTTP: each one takes props and returns
-- elements, and what a visitor typed is escaped by Hono on the way out.

local jsx = require('./jsx')
local h, component = jsx.h, jsx.component

local css = [[
body { font: 16px/1.5 system-ui, sans-serif; max-width: 40rem; margin: 2rem auto; padding: 0 1rem; }
h1 > a { color: inherit; text-decoration: none; }
ul.bookmarks { list-style: none; padding: 0; }
ul.bookmarks > li { padding: .6rem 0; border-bottom: 1px solid #ddd; }
.host, footer { color: #777; font-size: .85rem; }
.tag { margin-right: .4rem; font-size: .85rem; }
.tag.active { font-weight: bold; }
form.add { display: grid; gap: .4rem; margin: 1.5rem 0; }
form.remove { display: inline; }
.error { color: #b00020; }
]]

local Layout = component(function(props)
    return h.html {
        lang = 'en',
        h.head {
            h.meta { charset = 'utf-8' },
            h.title { props.title, ' · bookmarks' },
            -- A style sheet is not text to escape. JSX has a prop with a long name for that.
            h.style { dangerouslySetInnerHTML = { __html = css } },
        },
        h.body {
            h.header { h.h1 { h.a { href = '/', 'Bookmarks' } } },
            h.main { props.children },
            h.footer { ('Rendered by %s on Node.js %s.'):format(_VERSION, process.version) },
        },
    }
end)

local Tag = component(function(props)
    return h.a {
        class = props.active and 'tag active' or 'tag',
        href = '/?tag=' .. encodeURIComponent(props.name),
        '#' .. props.name,
    }
end)

local Bookmark = component(function(props)
    local bookmark = props.bookmark
    local tags = {}
    for index, name in ipairs(bookmark.tags) do
        tags[index] = Tag { name = name, active = name == props.activeTag }
    end
    return h.li {
        h.a { href = bookmark.url, bookmark.title },
        ' ',
        h.span { class = 'host', URL.new(bookmark.url).hostname },
        h.div {
            tags,
            h.form {
                class = 'remove',
                method = 'post',
                action = ('/bookmarks/%d/delete'):format(bookmark.id),
                h.button { type = 'submit', title = 'Remove ' .. bookmark.title, '×' },
            },
        },
    }
end)

local AddForm = component(function(props)
    local values = props.values or {}
    return h.form {
        class = 'add',
        method = 'post',
        action = '/bookmarks',
        props.error and h.p { class = 'error', props.error },
        h.input { name = 'url', placeholder = 'https://…', value = values.url, required = true },
        h.input { name = 'title', placeholder = 'Title', value = values.title, required = true },
        h.input { name = 'tags', placeholder = 'tags, separated, by commas', value = values.tags },
        h.button { type = 'submit', 'Add' },
    }
end)

local views = {}

-- The list, the tag it is filtered by if any, and the form; with what was typed and what was
-- wrong with it when the form is being shown again.
function views.index(props)
    local items = {}
    for index, bookmark in ipairs(props.bookmarks) do
        items[index] = Bookmark { bookmark = bookmark, activeTag = props.tag }
    end
    return Layout {
        title = props.tag and '#' .. props.tag or 'All',
        props.tag and h.p { 'Tagged ', h.strong('#' .. props.tag), '. ', h.a { href = '/', 'Show all' } },
        #items > 0 and h.ul { class = 'bookmarks', items } or h.p 'Nothing here yet.',
        AddForm { values = props.values, error = props.error },
    }
end

function views.message(props)
    return Layout { title = props.title, h.h2(props.title), h.p(props.text) }
end

return views
