// A CommonJS module. `require` gives Lua its `module.exports`.
module.exports = {
    circle: (radius) => ({ area: Math.PI * radius ** 2, perimeter: 2 * Math.PI * radius }),
    hypotenuse: (a, b) => Math.hypot(a, b),
}
