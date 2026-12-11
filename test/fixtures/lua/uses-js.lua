local path = require('path')
local cjs = require('../js/cjs.cjs')
return { sep = path.sep, answer = cjs.answer }
