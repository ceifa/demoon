-- Counts how many times it was loaded, in a global the tests read.
load_count = (load_count or 0) + 1
local name, file = ...
return { loads = load_count, name = name, file = file, filename = __filename, dirname = __dirname }
