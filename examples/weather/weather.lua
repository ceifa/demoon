#!/usr/bin/env demoon
-- The weather, on the command line.
--
--   commander     the commands, their options and the help
--   chalk         colours
--   cli-table3    tables
--   fetch         the requests to Open-Meteo, which is free and needs no key
--
--   demoon weather.lua now Lisbon
--   demoon weather.lua forecast "São Paulo" --days 5 --units imperial
--   demoon weather.lua compare Lisbon Reykjavik Tokyo Nairobi
--   demoon weather.lua now Lisbon --replay fixtures     (no network needed)

local commander = require('commander')
local chalk = require('chalk')
local Api = require('./api')
local render = require('./render')

local program = commander.Command.new()

program
    :name('weather')
    :description('The weather anywhere, from Open-Meteo')
    :version('1.0.0')
    :addOption(commander.Option.new('-u, --units <system>', 'units to show'):choices({ 'metric', 'imperial' }):default('metric'))
    :option('--json', 'print the data instead of a report')
    :option('--record <directory>', 'save every response in a directory')
    :option('--replay <directory>', 'read the responses from a directory instead of the network')
    :showHelpAfterError()

-- The options above belong to every command. `optsWithGlobals` merges them with a command's own.
local function setup(command)
    local options = command:optsWithGlobals()
    return options, Api.new({ record = options.record, replay = options.replay })
end

-- A replacer for JSON.stringify that puts the keys of every object in alphabetical order. The
-- keys of a Lua table have no order of their own, and output that changes from one run to the
-- next is no good to whoever compares it.
local function sortedKeys(_, value)
    if typeof(value) ~= 'object' or value == null or Array.isArray(value) then return value end
    return Object.fromEntries(Object.entries(value):sort())
end

local function output(options, data, report)
    if options.json then
        print(JSON.stringify(data, sortedKeys, 2))
    else
        print(report(data))
    end
end

-- An action is called by commander with its arguments, its options and the command itself. It is
-- `async` because it waits for the network, and commander waits for it in turn.
program
    :command('now')
    :description('the weather right now, and the next 24 hours')
    :argument('<place>', 'a city, as you would search for it')
    :action(async(function(name, _, command)
        local options, api = setup(command)
        local forecast = api:forecast(api:locate(name), { days = 1, units = options.units })
        output(options, forecast, render.now)
    end))

program
    :command('forecast')
    :description('the days ahead')
    :argument('<place>', 'a city, as you would search for it')
    :option('-d, --days <number>', 'how many days, up to 16', '7')
    :action(async(function(name, _, command)
        local options, api = setup(command)
        local days = math.tointeger(tonumber(options.days))
        if not days or days < 1 or days > 16 then
            command:error("error: option '-d, --days <number>' needs a whole number from 1 to 16")
        end
        local forecast = api:forecast(api:locate(name), { days = days, units = options.units })
        output(options, forecast, render.forecast)
    end))

program
    :command('compare')
    :description('several places side by side, the warmest first')
    :argument('<places...>', 'two or more cities')
    :action(async(function(names, _, command)
        local options, api = setup(command)

        -- One task per place, all started before any is awaited: the requests overlap.
        local lookup = async(function(name)
            return api:forecast(api:locate(name), { days = 1, units = options.units })
        end)
        local pending = {}
        for index, name in ipairs(names) do
            pending[index] = lookup(name)
        end

        local forecasts = {}
        for index, forecast in ipairs(Promise.all(pending):await()) do
            forecasts[index] = forecast
        end
        output(options, forecasts, render.compare)
        if not options.json and not options.replay then
            print(chalk.dim(('%d places, %d requests'):format(#forecasts, api.requests)))
        end
    end))

-- `...` holds what followed the script on the command line. Array.from makes it an array even
-- when there was nothing, and `from = 'user'` tells commander that the list starts at the
-- arguments rather than at the name of an executable.
local ok, failure = pcall(function(...)
    program:parseAsync(Array.from({ ... }), { from = 'user' }):await()
end, ...)

if not ok then
    -- The errors api.lua raises are tables with a message. Anything else is unexpected: show it all.
    local message = type(failure) == 'table' and failure.message or tostring(failure)
    io.stderr:write(chalk.red('weather: ') .. message .. '\n')
    os.exit(1)
end
