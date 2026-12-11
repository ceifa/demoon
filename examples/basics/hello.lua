#!/usr/bin/env demoon
-- The smallest program: Lua's own library, a Node.js module and the script's arguments.
--
--   demoon hello.lua
--   demoon hello.lua Ada

local os = require('node:os')

local name = ... or os.userInfo().username
print(('Hello, %s!'):format(name))
print(('This is %s on Node.js %s, running on %s.'):format(_VERSION, process.version, os.platform()))
