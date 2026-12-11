local M = {}

-- A tail call, made long after this file returned and from wherever the caller lives.
function M.load(name)
    return require('./' .. name)
end

function M.importSibling()
    return import('./sibling.mjs')
end

return M
