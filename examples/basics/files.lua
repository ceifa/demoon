#!/usr/bin/env demoon
-- Files and streams: Lua's `io` and Node's `fs` see the same disk, and the streams of Node.js
-- are read with a plain `for` loop.
--
--   demoon files.lua [file]      (by default it reads itself)

local fs = require('node:fs')
local path = require('node:path')
local os = require('node:os')
local zlib = require('node:zlib')
local readline = require('node:readline')
local streams = require('node:stream/promises')

local file = ... or __filename

-- Line by line, without reading the whole file: readline gives lines as they come, and
-- demoon.each waits for each one.
local lines, words, longest = 0, 0, ''
local reader = readline.createInterface({ input = fs.createReadStream(file), crlfDelay = Infinity })
for _, line in demoon.each(reader) do
    lines = lines + 1
    for word in line:gmatch('%S+') do
        words = words + 1
        if #word > #longest then longest = word end
    end
end
print(('%s: %d lines, %d words, the longest being "%s"'):format(path.basename(file), lines, words, longest))

-- Compressed through a pipeline of streams, which is a promise that settles when all is written.
local directory = fs.mkdtempSync(path.join(os.tmpdir(), 'demoon-files-'))
local compressed = path.join(directory, path.basename(file) .. '.gz')
streams.pipeline(fs.createReadStream(file), zlib.createGzip(), fs.createWriteStream(compressed)):await()

local before, after = fs.statSync(file).size, fs.statSync(compressed).size
print(('compressed %d bytes into %d (%.0f%%)'):format(before, after, after / before * 100))

-- What Node.js wrote, Lua's own library reads: there is one filesystem, the real one.
local handle = assert(io.open(compressed, 'rb'))
local magic = handle:read(2)
handle:close()
print(('the copy starts with %02x %02x, as every gzip file does'):format(magic:byte(1, 2)))

-- And back: the same bytes come out as went in.
local restored = zlib.gunzipSync(fs.readFileSync(compressed))
print('restored correctly:', restored:equals(fs.readFileSync(file)))

fs.rmSync(directory, { recursive = true })
