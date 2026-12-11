local b = coroutine.wrap(function() return require("./cross-b") end)() return { b = b }
