#!/usr/bin/env demoon
-- A static site generator: Markdown in, a whole website out.
--
--   marked                 Markdown to HTML
--   marked-highlight       ... with code highlighted at build time, by
--   highlight.js
--   marked-gfm-heading-id  ... and headings one can link to
--   gray-matter            the YAML on top of each file
--   handlebars             the templates
--
--   demoon build.lua                  writes the site to ./dist
--   demoon build.lua --serve          ... serves it, and rebuilds when something changes
--   demoon build.lua --drafts --out /tmp/site --port 4321

local fs = require('node:fs')
local path = require('node:path')
local util = require('node:util')
local site = require('./site')
local content = require('./lib/content')
local templates = require('./lib/templates')
local feed = require('./lib/feed')

-- Array.from, because no arguments at all would be an empty table, and an empty table is an
-- object to JS, not the array parseArgs asks for.
local arguments = util.parseArgs({
    args = Array.from({ ... }),
    options = {
        serve = { type = 'boolean', short = 's', default = false },
        drafts = { type = 'boolean', short = 'd', default = false },
        out = { type = 'string', short = 'o', default = path.join(__dirname, 'dist') },
        port = { type = 'string', short = 'p', default = '4000' },
    },
}).values

local out = path.resolve(arguments.out)
local sources = {
    posts = path.join(__dirname, 'content', 'posts'),
    pages = path.join(__dirname, 'content', 'pages'),
    templates = path.join(__dirname, 'templates'),
    static = path.join(__dirname, 'static'),
}

local function build()
    local started = performance.now()
    local written = {}

    local function write(url, text)
        local file = path.join(out, url:match('/$') and url .. 'index.html' or url)
        fs.mkdirSync(path.dirname(file), { recursive = true })
        fs.writeFileSync(file, text)
        written[#written + 1] = { url = url, bytes = #text }
    end

    fs.rmSync(out, { recursive = true, force = true })
    fs.mkdirSync(out, { recursive = true })
    fs.cpSync(sources.static, out, { recursive = true })

    local render = templates.load(sources.templates, site)
    local posts = content.posts(sources.posts, { drafts = arguments.drafts })
    local pages = content.pages(sources.pages)
    local tags = content.tags(posts)
    local navigation = {}
    for _, page in ipairs(pages) do
        navigation[#navigation + 1] = { title = page.title, url = page.url }
    end

    -- What every page gets, next to what is its own.
    local function page(fields)
        fields.navigation = navigation
        fields.allTags = tags
        return fields
    end

    write('/', render('index', page({ title = site.title, description = site.description, posts = posts, url = '/' })))
    for _, post in ipairs(posts) do
        write(post.url, render('post', page({
            title = post.title, description = post.description, post = post, url = post.url,
            -- Worth a table of contents only when there is something to choose from.
            contents = #post.headings >= 3 and post.headings or nil,
        })))
    end
    for _, tag in ipairs(tags) do
        write(tag.url, render('tag', page({
            title = '#' .. tag.name, description = 'Posts about ' .. tag.name, tag = tag, url = tag.url,
        })))
    end
    for _, document in ipairs(pages) do
        write(document.url, render('page', page({
            title = document.title, description = document.description, page = document, url = document.url,
        })))
    end
    write('/404.html', render('missing', page({ title = 'Not found', description = 'There is nothing here.', url = '/404.html' })))

    local urls = {}
    for _, file in ipairs(written) do
        if file.url:match('/$') then urls[#urls + 1] = file.url end
    end
    table.sort(urls)
    write('/feed.xml', feed.atom(site, posts))
    write('/sitemap.xml', feed.sitemap(site, urls))

    local bytes = 0
    for _, file in ipairs(written) do
        bytes = bytes + file.bytes
    end
    print(('Built %d posts, %d pages and %d tags into %d files (%.1f kB) in %.0f ms'):format(
        #posts, #pages, #tags, #written, bytes / 1024, performance.now() - started))
    return written
end

local written = build()

if arguments.serve then
    require('./lib/server')({
        root = out,
        port = tonumber(arguments.port),
        watch = { sources.posts, sources.pages, sources.templates, sources.static },
        rebuild = function(filename)
            print('\n' .. tostring(filename) .. ' changed')
            build()
        end,
    })
end

return written
