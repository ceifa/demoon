return require("dotted.name").kind .. "+" .. require("pkg").kind .. "+" .. select("#", ...) .. "+" .. tostring(demoon.main == __filename)
