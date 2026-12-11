-- The same summary, written three ways: for a terminal, as Markdown, and as data.

local asciichart = require('asciichart')
local Table = require('cli-table3')
local chalk = require('chalk')
-- Not as `_`, the name it usually goes by: in Lua that is where a loop puts what it ignores.
local lodash = require('lodash')

local report = {}

--------------------------------------------------------------------------------------------------
-- Formatting
--------------------------------------------------------------------------------------------------

local money = Intl.NumberFormat.new('en', { style = 'currency', currency = 'EUR', maximumFractionDigits = 0 })
local exact = Intl.NumberFormat.new('en', { style = 'currency', currency = 'EUR' })
local count = Intl.NumberFormat.new('en')

local function euros(value)
    return money:format(value)
end

local function percent(value, digits)
    return ('%.' .. (digits or 1) .. 'f%%'):format(value * 100)
end

local function growth(value)
    if value == nil then return '' end
    return ('%+.1f%%'):format(value * 100)
end

local function bar(share, width)
    local filled = math.floor(share * width + 0.5)
    return ('█'):rep(filled) .. ('░'):rep(width - filled)
end

--------------------------------------------------------------------------------------------------
-- For the terminal
--------------------------------------------------------------------------------------------------

local function heading(text)
    return '\n' .. chalk.bold.underline(text) .. '\n'
end

local function grid(head, alignments, rows)
    for index, name in ipairs(head) do
        head[index] = chalk.bold(name)
    end
    local grid = Table.new({
        head = head,
        colAligns = alignments,
        -- Dimmed borders only when chalk would colour too: cli-table3 decides for itself, and
        -- on Windows it uses colours even when the output is a file or a pipe.
        style = { head = Array(), border = chalk.level > 0 and Array('dim') or Array(), compact = true },
    })
    for _, row in ipairs(rows) do
        grid:push(row)
    end
    return grid:toString()
end

function report.terminal(summary)
    local lines = {}
    local function add(text)
        lines[#lines + 1] = text
    end

    add(heading('Overview'))
    local facts = {
        { 'Revenue', euros(summary.revenue) },
        { 'Orders', count:format(summary.orders) },
        { 'Average order', exact:format(summary.averageOrder) },
        { 'Units sold', count:format(summary.units) },
        { 'Customers', count:format(summary.customers) },
        { 'Given in discounts', euros(summary.discounts) },
        { 'Refund rate', percent(summary.refundRate) .. chalk.dim(' (' .. euros(summary.refundedRevenue) .. ' returned)') },
        { 'Best month', summary.bestMonth.label .. chalk.dim(' (' .. euros(summary.bestMonth.revenue) .. ')') },
        { 'Largest order', exact:format(summary.largest.total) .. chalk.dim((' (%s, %s)'):format(summary.largest.product, summary.largest.date)) },
    }
    for _, fact in ipairs(facts) do
        add(('  %s %s'):format(chalk.dim(lodash.padEnd(fact[1], 20)), fact[2]))
    end

    add(heading('Revenue by month'))
    local series = {}
    for index, month in ipairs(summary.months) do
        series[index] = month.revenue / 1000
    end
    -- asciichart draws a line out of characters. The labels of its axis are ours to format.
    add(chalk.cyan(asciichart.plot(series, {
        height = 9,
        format = function(value) return ('%7.1fk'):format(value) end,
    })))
    local initials = {}
    for index, month in ipairs(summary.months) do
        initials[index] = month.label:sub(1, 1)
    end
    add(chalk.dim((' '):rep(10) .. table.concat(initials)))

    local monthRows = {}
    for index, month in ipairs(summary.months) do
        local change = growth(month.growth)
        if month.growth then change = (month.growth >= 0 and chalk.green or chalk.red)(change) end
        monthRows[index] = { month.label, count:format(month.orders), euros(month.revenue), exact:format(month.average), change }
    end
    add(grid({ 'Month', 'Orders', 'Revenue', 'Average', 'Change' }, { 'left', 'right', 'right', 'right', 'right' }, monthRows))

    add(heading('Revenue by category'))
    for _, category in ipairs(summary.categories) do
        add(('  %s %s %s %s'):format(
            lodash.padEnd(category.key, 14), chalk.cyan(bar(category.share, 30)),
            lodash.padStart(percent(category.share), 6), chalk.dim(euros(category.revenue))))
    end

    add(heading('Top products'))
    local productRows = {}
    for index, product in ipairs(summary.products) do
        productRows[index] = { index, product.key, product.category, count:format(product.units), euros(product.revenue) }
    end
    add(grid({ '#', 'Product', 'Category', 'Units', 'Revenue' }, { 'right', 'left', 'left', 'right', 'right' }, productRows))

    add(heading('Where the orders come from'))
    local countryRows = {}
    for index, country in ipairs(summary.countries) do
        countryRows[index] = { country.key, count:format(country.orders), euros(country.revenue), percent(country.share) }
    end
    add(grid({ 'Country', 'Orders', 'Revenue', 'Share' }, { 'left', 'right', 'right', 'right' }, countryRows))

    local channels = {}
    for index, channel in ipairs(summary.channels) do
        channels[index] = ('%s %s'):format(channel.key, percent(channel.share, 0))
    end
    add('  ' .. chalk.dim('By channel: ') .. table.concat(channels, chalk.dim(' · ')))

    add(heading('Best customers'))
    local customerRows = {}
    for index, customer in ipairs(summary.topCustomers) do
        customerRows[index] = { customer.name, customer.country, count:format(customer.orders), euros(customer.revenue) }
    end
    add(grid({ 'Customer', 'Country', 'Orders', 'Spent' }, { 'left', 'left', 'right', 'right' }, customerRows))

    add(heading('Through the week'))
    local busiest = lodash.maxBy(summary.weekdays, 'orders').orders
    for _, day in ipairs(summary.weekdays) do
        add(('  %s %s %s'):format(day.label, chalk.cyan(bar(day.orders / busiest, 40)), chalk.dim(count:format(day.orders))))
    end

    return table.concat(lines, '\n')
end

--------------------------------------------------------------------------------------------------
-- As Markdown
--------------------------------------------------------------------------------------------------

local function markdownTable(head, alignments, rows)
    local rules = {}
    for index, alignment in ipairs(alignments) do
        rules[index] = alignment == 'right' and '---:' or ':---'
    end
    local lines = { '| ' .. table.concat(head, ' | ') .. ' |', '| ' .. table.concat(rules, ' | ') .. ' |' }
    for _, row in ipairs(rows) do
        local cells = {}
        for index, cell in ipairs(row) do
            cells[index] = (tostring(cell):gsub('|', '\\|'))
        end
        lines[#lines + 1] = '| ' .. table.concat(cells, ' | ') .. ' |'
    end
    return table.concat(lines, '\n')
end

function report.markdown(summary, source)
    local sections = {
        '# Sales report',
        ('%s orders read from `%s`. %s were completed, by %s customers, for a revenue of **%s**.'):format(
            count:format(summary.rows), source, count:format(summary.orders),
            count:format(summary.customers), euros(summary.revenue)),
        '## Overview',
        markdownTable({ 'Measure', 'Value' }, { 'left', 'right' }, {
            { 'Revenue', euros(summary.revenue) },
            { 'Orders', count:format(summary.orders) },
            { 'Average order', exact:format(summary.averageOrder) },
            { 'Units sold', count:format(summary.units) },
            { 'Given in discounts', euros(summary.discounts) },
            { 'Refund rate', percent(summary.refundRate) },
            { 'Cancelled orders', count:format(summary.cancelled) },
            { 'Best month', summary.bestMonth.label },
            { 'Slowest month', summary.worstMonth.label },
        }),
        '## Revenue by month',
    }
    local function add(text)
        sections[#sections + 1] = text
    end

    local rows = {}
    for index, month in ipairs(summary.months) do
        rows[index] = { month.label, count:format(month.orders), euros(month.revenue), exact:format(month.average), growth(month.growth) }
    end
    add(markdownTable({ 'Month', 'Orders', 'Revenue', 'Average', 'Change' }, { 'left', 'right', 'right', 'right', 'right' }, rows))

    add('## Revenue by category')
    rows = {}
    for index, category in ipairs(summary.categories) do
        rows[index] = { category.key, euros(category.revenue), percent(category.share), '`' .. bar(category.share, 20) .. '`' }
    end
    add(markdownTable({ 'Category', 'Revenue', 'Share', '' }, { 'left', 'right', 'right', 'left' }, rows))

    add('## Top products')
    rows = {}
    for index, product in ipairs(summary.products) do
        rows[index] = { index, product.key, product.category, count:format(product.units), euros(product.revenue) }
    end
    add(markdownTable({ '#', 'Product', 'Category', 'Units', 'Revenue' }, { 'right', 'left', 'left', 'right', 'right' }, rows))

    add('## Best customers')
    rows = {}
    for index, customer in ipairs(summary.topCustomers) do
        rows[index] = { customer.name, customer.country, count:format(customer.orders), euros(customer.revenue) }
    end
    add(markdownTable({ 'Customer', 'Country', 'Orders', 'Spent' }, { 'left', 'left', 'right', 'right' }, rows))

    return table.concat(sections, '\n\n') .. '\n'
end

--------------------------------------------------------------------------------------------------
-- As data
--------------------------------------------------------------------------------------------------

-- The months as rows for a CSV file, with the numbers left as numbers.
function report.monthlyRows(summary)
    local rows = {}
    for index, month in ipairs(summary.months) do
        rows[index] = {
            month = month.key,
            orders = month.orders,
            units = month.units,
            revenue = lodash.round(month.revenue, 2),
            average_order = lodash.round(month.average, 2),
            growth = month.growth and lodash.round(month.growth, 4) or '',
        }
    end
    return rows
end

-- The summary with its fractions rounded, for JSON. `lodash.cloneDeepWith` walks the whole
-- structure, which arrives in JS as plain objects and arrays, and calls back for every value:
-- what the callback returns takes the place of the value, and nil leaves lodash to carry on.
local function rounded(summary)
    return lodash.cloneDeepWith(summary, function(value)
        if typeof(value) == 'number' and value ~= math.floor(value) then return lodash.round(value, 4) end
        return nil
    end)
end

-- The keys of a Lua table have no order, so the objects they become have whichever order the
-- table happened to be walked in. A file that is the same for the same data needs one: this is
-- a replacer for JSON.stringify that puts the keys of every object in alphabetical order.
local function sortedKeys(_, value)
    if typeof(value) ~= 'object' or value == null or Array.isArray(value) then return value end
    return Object.fromEntries(Object.entries(value):sort())
end

function report.json(summary)
    return JSON.stringify(rounded(summary), sortedKeys, 2) .. '\n'
end

return report
