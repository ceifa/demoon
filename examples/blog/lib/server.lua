-- A development server for the built site: it serves the output directory, rebuilds when a
-- source file changes, and tells the pages that are open to reload themselves.

local http = require('node:http')
local fs = require('node:fs')
local path = require('node:path')

local CONTENT_TYPES = {
    ['.html'] = 'text/html; charset=utf-8',
    ['.css'] = 'text/css; charset=utf-8',
    ['.xml'] = 'application/xml; charset=utf-8',
    ['.js'] = 'text/javascript; charset=utf-8',
    ['.svg'] = 'image/svg+xml',
    ['.png'] = 'image/png',
    ['.jpg'] = 'image/jpeg',
}

-- Added to every page while developing. EventSource reconnects by itself, so a page also
-- survives a restart of the server.
local RELOAD_SCRIPT = [[<script>new EventSource('/__reload').addEventListener('reload', () => location.reload())</script>]]

return function(options)
    local root = options.root
    local listeners = {}

    local function reloadStream(req, res)
        res:writeHead(200, {
            ['content-type'] = 'text/event-stream',
            ['cache-control'] = 'no-cache',
            connection = 'keep-alive',
        })
        res:write('retry: 500\n\n')
        listeners[res] = true
        req:on('close', function() listeners[res] = nil end)
    end

    local function resolve(pathname)
        local file = path.join(root, path.normalize(decodeURIComponent(pathname)))
        if file ~= root and file:sub(1, #root + 1) ~= root .. path.sep then return nil end
        if fs.existsSync(file) and fs.statSync(file):isDirectory() then file = path.join(file, 'index.html') end
        return fs.existsSync(file) and file or nil
    end

    local server = http.createServer(function(req, res)
        local pathname = URL.new(req.url, 'http://localhost').pathname
        if pathname == '/__reload' then return reloadStream(req, res) end

        local status, file = 200, resolve(pathname)
        if not file then
            status, file = 404, path.join(root, '404.html')
        end

        local extension = path.extname(file)
        local body = fs.readFileSync(file)
        if extension == '.html' then
            -- The only files that are changed on the way out: read as text, served with the script.
            body = body:toString('utf8'):gsub('</body>', function() return RELOAD_SCRIPT .. '</body>' end, 1)
        end
        res:writeHead(status, { ['content-type'] = CONTENT_TYPES[extension] or 'application/octet-stream' })
        res['end'](body)
    end)

    -- One rebuild for a burst of changes, which is what saving a file usually is.
    local timer
    local function changed(_, filename)
        clearTimeout(timer)
        timer = setTimeout(function()
            local ok, reason = pcall(options.rebuild, filename)
            if not ok then
                io.stderr:write('build failed: ' .. tostring(reason) .. '\n')
                return
            end
            for res in pairs(listeners) do
                res:write('event: reload\ndata: now\n\n')
            end
        end, 100)
    end

    local watchers = {}
    for _, directory in ipairs(options.watch) do
        watchers[#watchers + 1] = fs.watch(directory, { recursive = true }, changed)
    end

    server:listen(options.port, function()
        print(('Serving %s at http://localhost:%d, rebuilding on changes'):format(root, server:address().port))
    end)

    return {
        server = server,
        close = function()
            clearTimeout(timer)
            for _, watcher in ipairs(watchers) do
                watcher:close()
            end
            for res in pairs(listeners) do
                res['end']()
            end
            server:close()
        end,
    }
end
