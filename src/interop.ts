import { types } from 'node:util'
import { type LuaState, proxy } from 'wasmoon'

type AnyFunction = (...args: any[]) => unknown

/** The prototypes a function has when nobody gave it another one. */
const INTRINSIC_FUNCTION_PROTOTYPES = new Set<unknown>([
    Function.prototype,
    Object.getPrototypeOf(async () => {}),
    Object.getPrototypeOf(function* () {}),
    Object.getPrototypeOf(async function* () {}),
])

const constructors = new WeakMap<AnyFunction, boolean>()

/** Whether `fn` was written to be constructed: a `class`, or a function with methods on its prototype. */
function isConstructor(fn: AnyFunction): boolean {
    let known = constructors.get(fn)
    if (known === undefined) {
        const prototype: unknown = fn.prototype
        known =
            typeof prototype === 'object' &&
            prototype !== null &&
            (Object.getOwnPropertyNames(prototype).length > 1 ||
                Function.prototype.toString.call(fn).startsWith('class'))
        constructors.set(fn, known)
    }
    return known
}

/**
 * Whether a function carries more than its call: a class, a function with properties of its own
 * (`express.json`, `axios.get`), or one with a prototype chain of its own (a `chalk` builder).
 *
 * wasmoon hands a function to Lua as a plain Lua function, which can only be called. One of these
 * is worth more as a proxy, which can still be called but also indexed and constructed.
 */
export function isIndexableFunction(value: unknown): value is AnyFunction {
    if (typeof value !== 'function') return false
    const fn = value as AnyFunction
    return (
        Object.keys(fn).length > 0 || !INTRINSIC_FUNCTION_PROTOTYPES.has(Object.getPrototypeOf(fn)) || isConstructor(fn)
    )
}

/**
 * What `require` hands to Lua for a JS module: the default export of an ES module when it has one,
 * as `import x from` would give, and its namespace otherwise. A CommonJS module is its `exports`.
 */
export function moduleValue(exports: unknown): unknown {
    const namespace = exports as Record<string, unknown>
    const value = types.isModuleNamespaceObject(exports) && 'default' in namespace ? namespace.default : exports
    // A module that is a function always has its members reachable, whatever it looks like.
    return typeof value === 'function' ? proxy(value) : value
}

/** Teaches the state how the JS values wasmoon has no special case for should look in Lua. */
export function installInterop(state: LuaState): void {
    state.defineType({
        name: 'js_indexable_function',
        // Not the JS side of a Lua function, which goes back as that function whatever JS
        // code hung on it in the meantime.
        match: (value) => isIndexableFunction(value) && !state.isLuaFunction(value),
        toLua: (fn: AnyFunction) => proxy(fn),
    })
}
