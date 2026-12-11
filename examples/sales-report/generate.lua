-- Makes up a year of orders for a shop that does not exist, with @faker-js/faker. The generator
-- is seeded, so the same seed always tells the same story, and the rows are written through
-- csv-stringify as a stream rather than built up in memory.

local fs = require('node:fs')
local path = require('node:path')
local events = require('node:events')
local stringify = require('csv-stringify').stringify
local dateFns = require('date-fns')
local faker = require('@faker-js/faker').faker

local CATEGORIES = {
    { name = 'Coffee', weight = 30, price = { 9, 24 }, things = { 'Espresso', 'House Blend', 'Dark Roast', 'Decaf' } },
    { name = 'Tea', weight = 18, price = { 6, 19 }, things = { 'Sencha', 'Oolong', 'Chai', 'Earl Grey' } },
    { name = 'Brewing gear', weight = 14, price = { 18, 140 }, things = { 'Dripper', 'Kettle', 'French Press', 'Moka Pot' } },
    { name = 'Grinders', weight = 6, price = { 60, 420 }, things = { 'Burr Grinder', 'Hand Grinder' } },
    { name = 'Cups & mugs', weight = 16, price = { 8, 36 }, things = { 'Mug', 'Tumbler', 'Cup', 'Flask' } },
    { name = 'Subscriptions', weight = 16, price = { 25, 60 }, things = { 'Monthly Box', 'Fortnightly Box' } },
}

-- How busy each month is compared to an average one: a slow summer, a rush before the holidays.
local SEASON = { 0.9, 0.85, 0.95, 1.0, 1.0, 0.9, 0.8, 0.8, 1.0, 1.1, 1.45, 1.7 }

local CHANNELS = {
    { weight = 62, value = 'web' },
    { weight = 27, value = 'app' },
    { weight = 11, value = 'store' },
}

local STATUSES = {
    { weight = 91, value = 'completed' },
    { weight = 6, value = 'refunded' },
    { weight = 3, value = 'cancelled' },
}

-- A Lua table is copied into a JS array every time it is handed to a JS function, which is
-- nothing for a call or two and a great deal for a list of hundreds picked from thousands of
-- times. `weighted` makes the copy once: what it returns is a JS array, which crosses for free.
local function weighted(options)
    return Array.from(options)
end

local function pick(options)
    return faker.helpers.weightedArrayElement(options)
end

CHANNELS, STATUSES = weighted(CHANNELS), weighted(STATUSES)

local QUANTITIES = weighted({
    { weight = 70, value = 1 }, { weight = 20, value = 2 }, { weight = 7, value = 3 }, { weight = 3, value = 6 },
})
local DISCOUNTS = Array(5, 10, 15, 20)

local function catalogue()
    local weights, taken = {}, {}
    for _, category in ipairs(CATEGORIES) do
        local things = Array.from(category.things)
        for _ = 1, 7 do
            -- "Sleek Kettle", "Rustic Oolong": an adjective and a thing, tried again until the
            -- pair is one that no other product has.
            local name
            repeat
                name = faker.commerce.productAdjective() .. ' ' .. faker.helpers.arrayElement(things)
            until not taken[name]
            taken[name] = true

            weights[#weights + 1] = {
                -- Within a category some products simply sell better than others.
                weight = category.weight * faker.number.float({ min = 0.3, max = 2 }),
                value = {
                    name = name,
                    category = category.name,
                    price = faker.number.float({ min = category.price[1], max = category.price[2], fractionDigits = 2 }),
                },
            }
        end
    end
    return weighted(weights)
end

local function customers(count)
    local countries = weighted({
        { weight = 26, value = 'Portugal' }, { weight = 18, value = 'Spain' }, { weight = 14, value = 'France' },
        { weight = 12, value = 'Germany' }, { weight = 9, value = 'Brazil' }, { weight = 7, value = 'United Kingdom' },
        { weight = 5, value = 'Netherlands' }, { weight = 4, value = 'Italy' }, { weight = 3, value = 'United States' },
        { weight = 2, value = 'Japan' },
    })
    local list = {}
    for index = 1, count do
        list[index] = {
            weight = faker.number.float({ min = 0.2, max = 3 }) ^ 2,
            value = { id = ('C%04d'):format(index), name = faker.person.fullName(), country = pick(countries) },
        }
    end
    return weighted(list)
end

-- Writes `options.orders` orders placed during `options.year` to `file`. Returns how many rows.
return function(file, options)
    faker.seed(options.seed)
    local products = catalogue()
    local buyers = customers(math.max(20, options.orders // 18))

    local months = {}
    for month, busy in ipairs(SEASON) do
        months[month] = { weight = busy, value = month }
    end
    months = weighted(months)

    local daysIn = {}
    for month = 1, 12 do
        daysIn[month] = dateFns.getDaysInMonth(Date.new(options.year, month - 1, 1))
    end

    fs.mkdirSync(path.dirname(file), { recursive = true })
    local columns = { 'order_id', 'date', 'customer_id', 'customer', 'country', 'product', 'category', 'quantity', 'unit_price', 'discount', 'channel', 'status' }
    local csv = stringify({ header = true, columns = columns })
    local output = fs.createWriteStream(file)
    csv:pipe(output)

    for index = 1, options.orders do
        -- A month by how busy it is, then any day of it. The date is put together as text, so
        -- that the file is the same whatever time zone it is generated in.
        local month = pick(months)
        local day = faker.number.int({ min = 1, max = daysIn[month] })
        local product, buyer = pick(products), pick(buyers)
        -- Most orders are for one of something. Discounts are rare, and bigger late in the year.
        local quantity = pick(QUANTITIES)
        local discount = faker.datatype.boolean({ probability = month >= 11 and 0.35 or 0.12 })
            and faker.helpers.arrayElement(DISCOUNTS) or 0

        local accepted = csv:write({
            order_id = ('O%06d'):format(index),
            date = ('%04d-%02d-%02d'):format(options.year, month, day),
            customer_id = buyer.id,
            customer = buyer.name,
            country = buyer.country,
            product = product.name,
            category = product.category,
            quantity = quantity,
            unit_price = ('%.2f'):format(product.price),
            discount = discount,
            channel = pick(CHANNELS),
            status = pick(STATUSES),
        })
        -- A stream that is full says so. Waiting for it to drain keeps memory flat however many
        -- rows there are to write.
        if not accepted then events.once(csv, 'drain'):await() end
    end

    csv['end']()
    events.once(output, 'finish'):await()
    return options.orders
end
