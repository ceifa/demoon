-- The numbers. Everything here is plain Lua: tables in, tables out. The orders arrive one at a
-- time, so the file can be of any size, and only the totals are kept.

local dateFns = require('date-fns')

local Analysis = {}
Analysis.__index = Analysis

local WEEKDAYS = { 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun' }

local function bucket(groups, key, extra)
    local group = groups[key]
    if not group then
        group = { key = key, revenue = 0, orders = 0, units = 0 }
        for name, value in pairs(extra or {}) do
            group[name] = value
        end
        groups[key] = group
    end
    return group
end

function Analysis.new()
    return setmetatable({
        rows = 0,
        orders = 0,
        units = 0,
        revenue = 0,
        discounts = 0,
        refunded = { orders = 0, revenue = 0 },
        cancelled = 0,
        byMonth = {},
        byCategory = {},
        byCountry = {},
        byChannel = {},
        byProduct = {},
        byCustomer = {},
        byWeekday = {},
        largest = nil,
    }, Analysis)
end

-- Takes one row of the file, as csv-parse hands it over: an object with a field per column.
function Analysis:add(row)
    self.rows = self.rows + 1

    local quantity = tonumber(row.quantity)
    local gross = quantity * tonumber(row.unit_price)
    local discount = gross * tonumber(row.discount) / 100
    local total = gross - discount

    if row.status == 'cancelled' then
        self.cancelled = self.cancelled + 1
        return
    end
    if row.status == 'refunded' then
        self.refunded.orders = self.refunded.orders + 1
        self.refunded.revenue = self.refunded.revenue + total
        return
    end

    self.orders = self.orders + 1
    self.units = self.units + quantity
    self.revenue = self.revenue + total
    self.discounts = self.discounts + discount

    -- date-fns does the calendar work: which weekday a date was, with Monday as 1.
    local date = dateFns.parseISO(row.date)
    local groups = {
        bucket(self.byMonth, row.date:sub(1, 7)),
        bucket(self.byCategory, row.category),
        bucket(self.byCountry, row.country),
        bucket(self.byChannel, row.channel),
        bucket(self.byProduct, row.product, { category = row.category }),
        bucket(self.byCustomer, row.customer_id, { name = row.customer, country = row.country }),
        bucket(self.byWeekday, dateFns.getISODay(date)),
    }
    for _, group in ipairs(groups) do
        group.revenue = group.revenue + total
        group.orders = group.orders + 1
        group.units = group.units + quantity
    end

    if not self.largest or total > self.largest.total then
        self.largest = { id = row.order_id, total = total, customer = row.customer, product = row.product, date = row.date }
    end
end

-- The groups of a table as a list, ordered by `field` from the largest down, each knowing its
-- share of the total. Ties go to the key, so the same data always gives the same order.
local function ranked(groups, field, limit)
    local list, total = {}, 0
    for _, group in pairs(groups) do
        list[#list + 1] = group
        total = total + group[field]
    end
    table.sort(list, function(a, b)
        if a[field] ~= b[field] then return a[field] > b[field] end
        return tostring(a.key) < tostring(b.key)
    end)
    for index, group in ipairs(list) do
        group.share = total > 0 and group[field] / total or 0
        if limit and index > limit then list[index] = nil end
    end
    return list
end

local function chronological(groups)
    local list = {}
    for _, group in pairs(groups) do
        list[#list + 1] = group
    end
    table.sort(list, function(a, b) return a.key < b.key end)
    return list
end

-- What the report is written from.
function Analysis:summary()
    local months = chronological(self.byMonth)
    for index, month in ipairs(months) do
        local previous = months[index - 1]
        month.label = dateFns.format(dateFns.parseISO(month.key .. '-01'), 'MMM yyyy')
        month.average = month.revenue / month.orders
        -- How much more, or less, than the month before.
        month.growth = previous and (month.revenue - previous.revenue) / previous.revenue or nil
    end

    local weekdays = chronological(self.byWeekday)
    for _, day in ipairs(weekdays) do
        day.label = WEEKDAYS[day.key]
    end

    local best, worst = months[1], months[1]
    for _, month in ipairs(months) do
        if month.revenue > best.revenue then best = month end
        if month.revenue < worst.revenue then worst = month end
    end

    local placed = self.orders + self.refunded.orders
    return {
        rows = self.rows,
        orders = self.orders,
        units = self.units,
        revenue = self.revenue,
        discounts = self.discounts,
        averageOrder = self.revenue / self.orders,
        customers = #chronological(self.byCustomer),
        refundRate = placed > 0 and self.refunded.orders / placed or 0,
        refundedRevenue = self.refunded.revenue,
        cancelled = self.cancelled,
        largest = self.largest,
        bestMonth = best,
        worstMonth = worst,
        months = months,
        weekdays = weekdays,
        categories = ranked(self.byCategory, 'revenue'),
        countries = ranked(self.byCountry, 'revenue', 8),
        channels = ranked(self.byChannel, 'revenue'),
        products = ranked(self.byProduct, 'revenue', 10),
        topCustomers = ranked(self.byCustomer, 'revenue', 10),
    }
end

return Analysis
