-- The machine readable side of the site: an Atom feed and a sitemap. XML is simple enough to
-- write by hand, as long as everything that goes into it is escaped.

local feed = {}

local escapes = { ['&'] = '&amp;', ['<'] = '&lt;', ['>'] = '&gt;', ['"'] = '&quot;', ["'"] = '&apos;' }

local function escape(text)
    return (tostring(text):gsub('[&<>"\']', escapes))
end

-- element('link', { href = '/' }) or element('title', {}, 'text'): one line of XML.
local function element(name, attributes, text)
    local parts = { '<' .. name }
    local names = {}
    for attribute in pairs(attributes or {}) do
        names[#names + 1] = attribute
    end
    table.sort(names)
    for _, attribute in ipairs(names) do
        parts[#parts + 1] = (' %s="%s"'):format(attribute, escape(attributes[attribute]))
    end
    if text == nil then return table.concat(parts) .. '/>' end
    return table.concat(parts) .. '>' .. escape(text) .. '</' .. name .. '>'
end

function feed.atom(site, posts)
    local updated = posts[1] and (posts[1].updated or posts[1].date) or Date.new()
    local lines = {
        '<?xml version="1.0" encoding="utf-8"?>',
        '<feed xmlns="http://www.w3.org/2005/Atom">',
        '  ' .. element('title', {}, site.title),
        '  ' .. element('subtitle', {}, site.description),
        '  ' .. element('link', { href = site.url .. '/feed.xml', rel = 'self' }),
        '  ' .. element('link', { href = site.url .. '/' }),
        '  ' .. element('id', {}, site.url .. '/'),
        '  ' .. element('updated', {}, updated:toISOString()),
        '  <author>' .. element('name', {}, site.author) .. '</author>',
    }
    for index = 1, math.min(#posts, 20) do
        local post = posts[index]
        local address = site.url .. post.url
        lines[#lines + 1] = '  <entry>'
        lines[#lines + 1] = '    ' .. element('title', {}, post.title)
        lines[#lines + 1] = '    ' .. element('link', { href = address })
        lines[#lines + 1] = '    ' .. element('id', {}, address)
        lines[#lines + 1] = '    ' .. element('published', {}, post.date:toISOString())
        lines[#lines + 1] = '    ' .. element('updated', {}, (post.updated or post.date):toISOString())
        lines[#lines + 1] = '    ' .. element('summary', {}, post.description)
        for _, tag in ipairs(post.tags) do
            lines[#lines + 1] = '    ' .. element('category', { term = tag })
        end
        lines[#lines + 1] = '    ' .. element('content', { type = 'html' }, post.html)
        lines[#lines + 1] = '  </entry>'
    end
    lines[#lines + 1] = '</feed>'
    return table.concat(lines, '\n') .. '\n'
end

function feed.sitemap(site, urls)
    local lines = {
        '<?xml version="1.0" encoding="utf-8"?>',
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    }
    for _, url in ipairs(urls) do
        lines[#lines + 1] = '  <url>' .. element('loc', {}, site.url .. url) .. '</url>'
    end
    lines[#lines + 1] = '</urlset>'
    return table.concat(lines, '\n') .. '\n'
end

return feed
