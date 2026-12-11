#!/usr/bin/env demoon
-- One `require` for everything: Lua files, the modules of Node.js, packages from node_modules,
-- and JavaScript, TypeScript and JSON files.
--
--   demoon main.lua

-- A Lua file, relative to this one. The extension is optional.
local Greeter = require('./greeter')
local greeter = Greeter.new('Olá')
print(greeter:greet('Lua'))

-- A module that is part of Node.js. The `node:` prefix is optional, except for the few names
-- that Lua's own libraries already use: `require('os')` is Lua's, `require('node:os')` is Node's.
local path = require('node:path')
print('this file is', path.basename(__filename), 'in', path.basename(__dirname))

-- A package from node_modules, found the way Node.js finds it: upwards from this file.
local chalk = require('chalk')
print(chalk.bold('chalk') .. ' says colours are ' .. (chalk.level > 0 and 'on' or 'off'))

-- CommonJS, as it is.
local geometry = require('./geometry.cjs')
print(('a circle of radius 2 has area %.2f'):format(geometry.circle(2).area))
print('the hypotenuse of 3 and 4 is', geometry.hypotenuse(3, 4))

-- An ES module: its default export when it has one...
local slugify = require('./slugify.mjs')
print(slugify('Crème Brûlée, à la carte'))
-- ... and all of its exports through import(), which is a promise like the one of JS.
local namespace = import('./slugify.mjs'):await()
print('separator:', namespace.separator, 'same function:', namespace.default('A B') == slugify('A B'))

-- TypeScript, with its types stripped by Node.js.
local temperature = require('./temperature.ts')
print(('21°C is %.1f°F'):format(temperature.convert(21, 'fahrenheit')))

-- JSON. An array is counted from 1 on this side, and a null is `null`, not nil.
local settings = require('./settings.json')
print(settings.name, #settings.languages, settings.languages[1], settings.nested.nothing == null)

-- A module is loaded once, however it is spelled.
print('same module:', require('./greeter.lua') == Greeter)
-- And `demoon.resolve` says what a name would load, without loading it.
print('resolves to:', path.relative(__dirname, demoon.resolve('./temperature', __filename)))
