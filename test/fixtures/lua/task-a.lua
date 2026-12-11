local b = async(function() return require("./task-b") end)():await() return { b = b }
