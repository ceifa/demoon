-- Markdown to HTML, with marked: code blocks are highlighted by highlight.js at build time, and
-- headings get ids to link to, from which a table of contents is drawn.

local marked = require('marked')
local highlightPlugin = require('marked-highlight')
local headingIds = require('marked-gfm-heading-id')
local hljs = require('highlight.js')

local markdown = {}

local function highlight(code, language)
    if language ~= '' and hljs.getLanguage(language) then
        return hljs.highlight(code, { language = language }).value
    end
    -- No language given, or one highlight.js does not know: escaped, and otherwise left alone.
    return hljs.highlight(code, { language = 'plaintext' }).value
end

-- Renders one document. Returns its HTML and its headings, each `{ level, text, id }`.
function markdown.render(source)
    -- A parser per document: the heading plugin numbers repeated ids, and one document's
    -- headings should not change another's.
    local parser = marked.Marked.new(
        { gfm = true },
        highlightPlugin.markedHighlight({ langPrefix = 'hljs language-', highlight = highlight }),
        headingIds.gfmHeadingId()
    )
    local html = parser:parse(source)

    local headings = {}
    for _, heading in ipairs(headingIds.getHeadingList()) do
        headings[#headings + 1] = { level = heading.level, text = heading.text, id = heading.id }
    end
    return html, headings
end

-- The text of a piece of HTML: tags dropped, entities decoded, whitespace collapsed.
function markdown.plain(html)
    local entities = { amp = '&', lt = '<', gt = '>', quot = '"', ['#39'] = "'" }
    local text = html:gsub('<[^>]+>', ''):gsub('&(#?%w+);', entities):gsub('%s+', ' ')
    return (text:match('^%s*(.-)%s*$'))
end

return markdown
