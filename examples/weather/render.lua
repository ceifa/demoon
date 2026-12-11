-- Everything that turns a forecast into something to read on a terminal.

local chalk = require('chalk')
local Table = require('cli-table3')

local render = {}

-- The codes of the World Meteorological Organization that Open-Meteo answers with.
local CONDITIONS = {
    [0] = { '☀', 'Clear sky' },
    [1] = { '🌤', 'Mainly clear' },
    [2] = { '⛅', 'Partly cloudy' },
    [3] = { '☁', 'Overcast' },
    [45] = { '🌫', 'Fog' },
    [48] = { '🌫', 'Rime fog' },
    [51] = { '🌦', 'Light drizzle' },
    [53] = { '🌦', 'Drizzle' },
    [55] = { '🌦', 'Heavy drizzle' },
    [56] = { '🌧', 'Freezing drizzle' },
    [57] = { '🌧', 'Heavy freezing drizzle' },
    [61] = { '🌧', 'Light rain' },
    [63] = { '🌧', 'Rain' },
    [65] = { '🌧', 'Heavy rain' },
    [66] = { '🌧', 'Freezing rain' },
    [67] = { '🌧', 'Heavy freezing rain' },
    [71] = { '🌨', 'Light snow' },
    [73] = { '🌨', 'Snow' },
    [75] = { '❄', 'Heavy snow' },
    [77] = { '🌨', 'Snow grains' },
    [80] = { '🌦', 'Light showers' },
    [81] = { '🌦', 'Showers' },
    [82] = { '⛈', 'Violent showers' },
    [85] = { '🌨', 'Snow showers' },
    [86] = { '❄', 'Heavy snow showers' },
    [95] = { '⛈', 'Thunderstorm' },
    [96] = { '⛈', 'Thunderstorm with hail' },
    [99] = { '⛈', 'Thunderstorm with heavy hail' },
}

function render.condition(code)
    local known = CONDITIONS[code]
    if not known then return '?', 'Unknown (' .. tostring(code) .. ')' end
    return known[1], known[2]
end

local COMPASS = { 'N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW' }

-- Where the wind comes from, in the eight directions of a compass.
function render.compass(degrees)
    return COMPASS[math.floor((degrees % 360) / 45 + 0.5) % 8 + 1]
end

-- A temperature, coloured from cold to hot. The thresholds are in Celsius, so Fahrenheit is
-- converted first.
function render.temperature(value, unit)
    local celsius = unit == '°F' and (value - 32) / 1.8 or value
    local paint = celsius <= 0 and chalk.cyanBright
        or celsius < 10 and chalk.cyan
        or celsius < 20 and chalk.green
        or celsius < 28 and chalk.yellow
        or chalk.red
    return paint(('%.0f%s'):format(value, unit))
end

local BARS = { '▁', '▂', '▃', '▄', '▅', '▆', '▇', '█' }

-- A row of bars, each as tall as its value is between the lowest and the highest.
function render.sparkline(values)
    local low, high = math.huge, -math.huge
    for _, value in ipairs(values) do
        low, high = math.min(low, value), math.max(high, value)
    end
    local span = high - low
    local bars = {}
    for index, value in ipairs(values) do
        local level = span == 0 and 4 or math.floor((value - low) / span * (#BARS - 1) + 0.5) + 1
        bars[index] = BARS[level]
    end
    return table.concat(bars), low, high
end

local weekday = Intl.DateTimeFormat.new('en', { weekday = 'short', month = 'short', day = 'numeric', timeZone = 'UTC' })

local function dayLabel(date, index)
    if index == 1 then return 'Today' end
    return weekday:format(Date.new(date .. 'T00:00:00Z'))
end

-- A table without the colours cli-table3 gives its headers: the header is styled here instead.
-- The borders are dimmed only when chalk would colour too. cli-table3 decides for itself whether
-- to use colours, and on Windows it decides to even when the output is a file or a pipe.
local function newTable(head, alignments)
    for index, title in ipairs(head) do
        head[index] = chalk.bold(title)
    end
    return Table.new({
        head = head,
        colAligns = alignments,
        style = {
            head = Array(),
            border = chalk.level > 0 and Array('dim') or Array(),
            ['padding-left'] = 1,
            ['padding-right'] = 1,
        },
    })
end

local function title(forecast)
    local place = forecast.place
    local where = place.region ~= '' and (place.name .. ', ' .. place.region) or place.name
    return chalk.bold(where) .. chalk.dim((' (%.2f, %.2f, %s)'):format(place.latitude, place.longitude, place.timezone))
end

function render.now(forecast)
    local current, units, today = forecast.current, forecast.units, forecast.days[1]
    local icon, description = render.condition(current.code)

    local temperatures = {}
    for index, hour in ipairs(forecast.hours) do
        temperatures[index] = hour.temperature
    end
    local bars, low, high = render.sparkline(temperatures)

    local lines = {
        title(forecast),
        '',
        ('  %s  %s, %s'):format(icon, render.temperature(current.temperature, units.temperature), description),
        ('  Feels like %s · humidity %d%% · wind %.0f %s from %s'):format(
            render.temperature(current.feelsLike, units.temperature),
            current.humidity, current.wind, units.wind, render.compass(current.windDirection)),
        ('  Today %s to %s · sunrise %s · sunset %s'):format(
            render.temperature(today.low, units.temperature), render.temperature(today.high, units.temperature),
            today.sunrise, today.sunset),
        '',
        ('  Next 24 hours  %s  %s to %s'):format(
            chalk.yellow(bars), render.temperature(low, units.temperature), render.temperature(high, units.temperature)),
        chalk.dim(('  As of %s local time'):format(current.time)),
    }
    return table.concat(lines, '\n')
end

function render.forecast(forecast)
    local units = forecast.units
    local days = newTable({ 'Day', 'Conditions', 'Low', 'High', 'Rain', 'Chance', 'Wind' },
        { 'left', 'left', 'right', 'right', 'right', 'right', 'right' })

    for index, day in ipairs(forecast.days) do
        -- No icons in the tables: terminals disagree on how wide an emoji is, and columns that
        -- do not line up are worse than columns without pictures.
        local _, description = render.condition(day.code)
        days:push({
            dayLabel(day.date, index),
            description,
            render.temperature(day.low, units.temperature),
            render.temperature(day.high, units.temperature),
            day.precipitation > 0 and ('%.1f %s'):format(day.precipitation, units.precipitation) or chalk.dim('-'),
            day.chance ~= null and ('%d%%'):format(day.chance) or chalk.dim('-'),
            ('%.0f %s'):format(day.wind, units.wind),
        })
    end
    return title(forecast) .. '\n' .. days:toString()
end

-- Several places side by side, the warmest first.
function render.compare(forecasts)
    table.sort(forecasts, function(a, b) return a.current.temperature > b.current.temperature end)

    local places = newTable({ 'Place', 'Now', 'Feels', 'Conditions', 'Humidity', 'Wind', 'Local time' },
        { 'left', 'right', 'right', 'left', 'right', 'right', 'right' })
    for _, forecast in ipairs(forecasts) do
        local current, units = forecast.current, forecast.units
        local _, description = render.condition(current.code)
        places:push({
            forecast.place.name,
            render.temperature(current.temperature, units.temperature),
            render.temperature(current.feelsLike, units.temperature),
            description,
            ('%d%%'):format(current.humidity),
            ('%.0f %s %s'):format(current.wind, units.wind, render.compass(current.windDirection)),
            current.time,
        })
    end
    return places:toString()
end

return render
