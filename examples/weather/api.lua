-- A client for Open-Meteo (https://open-meteo.com), which needs no key: one call finds a place,
-- another asks for its weather. Requests time out, are retried when the network hiccups, and can
-- be recorded to a directory and replayed from it, so the program also works without a network.

local fs = require('node:fs')
local path = require('node:path')

local GEOCODING = 'https://geocoding-api.open-meteo.com/v1/search'
local FORECAST = 'https://api.open-meteo.com/v1/forecast'

local UNITS = {
    metric = { temperature_unit = 'celsius', wind_speed_unit = 'kmh', precipitation_unit = 'mm' },
    imperial = { temperature_unit = 'fahrenheit', wind_speed_unit = 'mph', precipitation_unit = 'inch' },
}

local Api = {}
Api.__index = Api

-- options.record: a directory to save every response in.
-- options.replay: a directory to read responses from, instead of asking the network.
function Api.new(options)
    options = options or {}
    return setmetatable({
        record = options.record,
        replay = options.replay,
        timeout = options.timeout or 8000,
        retries = options.retries or 2,
        requests = 0,
    }, Api)
end

-- "São Paulo" -> "sao-paulo": decomposed by JS, which knows Unicode, then stripped by Lua of the
-- combining marks (U+0300 to U+036F, which is what these two byte ranges are in UTF-8).
local function slug(text)
    local decomposed = String.new(text):normalize('NFD')
    local plain = decomposed:gsub('\204[\128-\191]', ''):gsub('\205[\128-\175]', '')
    return (plain:lower():gsub('[^%w]+', '-'):gsub('^%-', ''):gsub('%-$', ''))
end

local function queryString(parameters)
    local search = URLSearchParams.new()
    local names = {}
    for name in pairs(parameters) do
        names[#names + 1] = name
    end
    table.sort(names)
    for _, name in ipairs(names) do
        search:append(name, tostring(parameters[name]))
    end
    return search:toString()
end

-- One attempt: a response that is not a success is an error like any other.
local function attempt(url, timeout)
    local response = fetch(url, {
        headers = { accept = 'application/json' },
        signal = AbortSignal.timeout(timeout),
    }):await()
    if not response.ok then
        local reason = response:text():await()
        error({ status = response.status, message = ('%d %s: %s'):format(response.status, response.statusText, reason) })
    end
    return response:json():await()
end

-- Fetches JSON, or reads it from the replay directory. `name` is what the response is saved as.
function Api:get(name, url, parameters)
    local file = name .. '.json'
    if self.replay then
        local saved = path.join(self.replay, file)
        if not fs.existsSync(saved) then
            error({ message = ('there is no recording of %s in %s'):format(file, self.replay) })
        end
        return JSON.parse(fs.readFileSync(saved, 'utf8'))
    end

    local address = url .. '?' .. queryString(parameters)
    local data, failure
    for try = 0, self.retries do
        -- Waits a little longer before each new try: 0.3s, 0.6s...
        if try > 0 then demoon.sleep(300 * try):await() end
        self.requests = self.requests + 1
        local ok, result = pcall(attempt, address, self.timeout)
        if ok then
            data = result
            break
        end
        failure = result
        -- A 4xx is our mistake, and asking again will not fix it.
        local status = type(result) == 'table' and result.status
        if status and status < 500 then break end
    end
    if not data then
        local message = type(failure) == 'table' and failure.message or tostring(failure.message or failure)
        error({ message = 'could not reach Open-Meteo: ' .. message })
    end

    if self.record then
        fs.mkdirSync(self.record, { recursive = true })
        fs.writeFileSync(path.join(self.record, file), JSON.stringify(data, null, 2) .. '\n')
    end
    return data
end

-- The best match for a place name: where it is, and what time it keeps.
function Api:locate(name)
    local data = self:get('geocode-' .. slug(name), GEOCODING, { name = name, count = 1, language = 'en', format = 'json' })
    local match = data.results and data.results[1]
    if not match then error({ message = ('no place called "%s" was found'):format(name) }) end

    local region = {}
    for _, part in ipairs({ match.admin1, match.country }) do
        if part and part ~= match.name then region[#region + 1] = part end
    end
    return {
        name = match.name,
        region = table.concat(region, ', '),
        latitude = match.latitude,
        longitude = match.longitude,
        timezone = match.timezone,
        slug = slug(name),
    }
end

-- The weather at a place now, hour by hour for two days, and day by day for `days`.
function Api:forecast(place, options)
    local parameters = {
        latitude = place.latitude,
        longitude = place.longitude,
        timezone = 'auto',
        forecast_days = options.days,
        current = 'temperature_2m,apparent_temperature,relative_humidity_2m,precipitation,weather_code,wind_speed_10m,wind_direction_10m,is_day',
        hourly = 'temperature_2m',
        forecast_hours = 24,
        daily = 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum,precipitation_probability_max,wind_speed_10m_max,sunrise,sunset',
    }
    for name, value in pairs(UNITS[options.units]) do
        parameters[name] = value
    end
    local data = self:get(('forecast-%s-%s'):format(place.slug, options.units), FORECAST, parameters)

    -- The API answers with one array per measurement. A list of days, each with its
    -- measurements, is easier to work with.
    local days = {}
    for index = 1, math.min(#data.daily.time, options.days) do
        days[index] = {
            date = data.daily.time[index],
            code = data.daily.weather_code[index],
            high = data.daily.temperature_2m_max[index],
            low = data.daily.temperature_2m_min[index],
            precipitation = data.daily.precipitation_sum[index],
            chance = data.daily.precipitation_probability_max[index],
            wind = data.daily.wind_speed_10m_max[index],
            sunrise = data.daily.sunrise[index]:sub(12),
            sunset = data.daily.sunset[index]:sub(12),
        }
    end

    local hours = {}
    for index = 1, #data.hourly.time do
        hours[index] = { time = data.hourly.time[index]:sub(12), temperature = data.hourly.temperature_2m[index] }
    end

    local current = data.current
    return {
        place = place,
        units = {
            temperature = data.current_units.temperature_2m,
            wind = data.current_units.wind_speed_10m,
            precipitation = data.current_units.precipitation,
        },
        current = {
            time = current.time:sub(12),
            temperature = current.temperature_2m,
            feelsLike = current.apparent_temperature,
            humidity = current.relative_humidity_2m,
            precipitation = current.precipitation,
            code = current.weather_code,
            wind = current.wind_speed_10m,
            windDirection = current.wind_direction_10m,
            day = current.is_day == 1,
        },
        hours = hours,
        days = days,
    }
end

Api.slug = slug

return Api
