-- Reads the content directory: Markdown files with a block of YAML on top, parsed by gray-matter.

local fs = require('node:fs')
local path = require('node:path')
local matter = require('gray-matter')
local markdown = require('./markdown')

local content = {}

local WORDS_PER_MINUTE = 220

local function slugOf(file)
    -- 2026-01-15-hello-world.md -> hello-world
    return (path.basename(file, '.md'):gsub('^%d+%-%d+%-%d+%-', ''))
end

local function countWords(text)
    local count = 0
    for _ in text:gmatch('%S+') do
        count = count + 1
    end
    return count
end

-- The first paragraph, as text, for lists and for the description of the page.
local function excerptOf(html)
    local paragraph = html:match('<p>(.-)</p>') or ''
    local text = markdown.plain(paragraph)
    if utf8.len(text) > 220 then text = text:sub(1, utf8.offset(text, 218) - 1):gsub('%s+%S*$', '') .. '…' end
    return text
end

local function listMarkdown(directory)
    local files = {}
    if not fs.existsSync(directory) then return files end
    for _, name in ipairs(fs.readdirSync(directory)) do
        if name:match('%.md$') then files[#files + 1] = path.join(directory, name) end
    end
    table.sort(files)
    return files
end

local function read(file)
    local parsed = matter(fs.readFileSync(file, 'utf8'))
    local data = parsed.data
    local html, headings = markdown.render(parsed.content)
    local words = countWords(markdown.plain(html))

    local tags = {}
    for _, tag in ipairs(data.tags or {}) do
        tags[#tags + 1] = tostring(tag):lower()
    end
    table.sort(tags)

    return {
        source = file,
        slug = data.slug or slugOf(file),
        title = assert(data.title, file .. ' has no title'),
        -- YAML turns `date: 2026-01-15` into a JS Date, which is what it stays here.
        date = data.date,
        updated = data.updated,
        description = data.description or excerptOf(html),
        tags = tags,
        draft = data.draft == true,
        html = html,
        headings = headings,
        words = words,
        minutes = math.max(1, math.floor(words / WORDS_PER_MINUTE + 0.5)),
    }
end

-- The posts, newest first, each knowing its neighbours.
function content.posts(directory, options)
    local posts = {}
    for _, file in ipairs(listMarkdown(directory)) do
        local post = read(file)
        assert(instanceof(post.date, Date), file .. ' needs a date, as in "date: 2026-01-15"')
        if not post.draft or options.drafts then
            post.url = '/posts/' .. post.slug .. '/'
            posts[#posts + 1] = post
        end
    end

    table.sort(posts, function(a, b)
        local left, right = a.date:getTime(), b.date:getTime()
        if left ~= right then return left > right end
        return a.title < b.title
    end)
    for index, post in ipairs(posts) do
        post.newer, post.older = posts[index - 1], posts[index + 1]
    end
    return posts
end

function content.pages(directory)
    local pages = {}
    for _, file in ipairs(listMarkdown(directory)) do
        local page = read(file)
        page.url = '/' .. page.slug .. '/'
        pages[#pages + 1] = page
    end
    return pages
end

-- Every tag with its posts, the most used first.
function content.tags(posts)
    local byName, tags = {}, {}
    for _, post in ipairs(posts) do
        for _, name in ipairs(post.tags) do
            local tag = byName[name]
            if not tag then
                tag = { name = name, url = '/tags/' .. name .. '/', posts = {} }
                byName[name] = tag
                tags[#tags + 1] = tag
            end
            tag.posts[#tag.posts + 1] = post
        end
    end
    table.sort(tags, function(a, b)
        if #a.posts ~= #b.posts then return #a.posts > #b.posts end
        return a.name < b.name
    end)
    return tags
end

return content
