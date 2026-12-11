-- A Lua module: a file that returns a value. `...` holds the name it was required by and the
-- path it was found at, and `__filename` and `__dirname` say where the file is.

local Greeter = {}
Greeter.__index = Greeter

function Greeter.new(greeting)
    return setmetatable({ greeting = greeting, greeted = 0 }, Greeter)
end

function Greeter:greet(name)
    self.greeted = self.greeted + 1
    return ('%s, %s!'):format(self.greeting, name)
end

return Greeter
