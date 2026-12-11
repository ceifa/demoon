#!/usr/bin/env demoon
-- A year of orders, from a CSV file to a report.
--
--   @faker-js/faker    makes up the orders, the same ones for the same seed
--   csv-stringify      writes them, as a stream
--   csv-parse          reads them back, as a stream
--   date-fns           months, weekdays and their names
--   lodash             the odd utility
--   asciichart         a chart drawn with characters
--   cli-table3, chalk  tables and colours
--
--   demoon main.lua                           a report on 6,000 made up orders
--   demoon main.lua --orders 50000 --seed 7   a bigger year, and a different one
--   demoon main.lua --input orders.csv        a report on a file of your own

local fs = require('node:fs')
local path = require('node:path')
local util = require('node:util')
local parse = require('csv-parse').parse
local stringify = require('csv-stringify/sync').stringify
local chalk = require('chalk')
local generate = require('./generate')
local Analysis = require('./analysis')
local report = require('./report')

local arguments = util.parseArgs({
    args = Array.from({ ... }),
    options = {
        input = { type = 'string', short = 'i' },
        out = { type = 'string', short = 'o', default = path.join(__dirname, 'out') },
        orders = { type = 'string', short = 'n', default = '6000' },
        seed = { type = 'string', short = 's', default = '2025' },
        year = { type = 'string', short = 'y', default = '2025' },
        quiet = { type = 'boolean', short = 'q', default = false },
    },
}).values

local out = path.resolve(arguments.out)
local say = arguments.quiet and function() end or print

local function elapsed(since)
    return chalk.dim(('%.0f ms'):format(performance.now() - since))
end

-- 1. The orders: a file that was given, or one made up now.
local input = arguments.input and path.resolve(arguments.input)
if not input then
    input = path.join(out, 'orders.csv')
    local started = performance.now()
    local written = generate(input, {
        orders = assert(math.tointeger(tonumber(arguments.orders)), '--orders needs a whole number'),
        seed = assert(math.tointeger(tonumber(arguments.seed)), '--seed needs a whole number'),
        year = assert(math.tointeger(tonumber(arguments.year)), '--year needs a whole number'),
    })
    say(('Generated %d orders into %s %s'):format(written, path.relative(process.cwd(), input), elapsed(started)))
end

-- 2. Reading them. The file is piped into the parser and the parser is read one record at a
--    time: `demoon.each` is to Lua what `for await` is to JS, so nothing but the record at hand
--    is in memory.
local started = performance.now()
local analysis = Analysis.new()
local records = fs.createReadStream(input):pipe(parse({ columns = true, skip_empty_lines = true }))
for _, record in demoon.each(records) do
    analysis:add(record)
end
local summary = analysis:summary()
say(('Read %d rows %s'):format(summary.rows, elapsed(started)))

-- 3. Writing what was found.
fs.mkdirSync(out, { recursive = true })
local outputs = {
    ['report.md'] = report.markdown(summary, path.basename(input)),
    ['summary.json'] = report.json(summary),
    ['monthly.csv'] = stringify(report.monthlyRows(summary), {
        header = true,
        columns = { 'month', 'orders', 'units', 'revenue', 'average_order', 'growth' },
    }),
}
for name, text in pairs(outputs) do
    fs.writeFileSync(path.join(out, name), text)
end

say(report.terminal(summary))
say(chalk.dim(('\nWrote report.md, summary.json and monthly.csv to %s'):format(path.relative(process.cwd(), out))))

return summary
