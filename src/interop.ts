import { types } from 'node:util'
import {
    copy,
    LUA_REGISTRYINDEX,
    LuaError,
    LuaMarshalled,
    LuaReturn,
    type LuaState,
    LuaThread,
    LuaType,
    proxy,
    raw,
} from 'wasmoon'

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

/**
 * What the patch of `LuaThread.prototype` below keeps, under a registered symbol so that two
 * copies of demoon in one process share one patch instead of stacking two.
 */
interface NilPatch {
    /** The states that asked for this, by their marshaller, which every thread of a state shares. */
    states: WeakMap<object, LuaState>
    /** How many values the last `resume` to return left on its thread. */
    resultCount: number
}

const NIL_PATCH = Symbol.for('demoon.nilIsUndefined')

/** Where a LuaError keeps the registry reference of the table it was raised with. */
const RAISED = Symbol.for('demoon.raisedTable')
/** On a function that only stands for a value in the Lua registry: the reference of that value. */
const REGISTRY_VALUE = Symbol('demoon.registryValue')

type RaisedTable = LuaError & { [RAISED]?: { marshaller: object; reference: number } }

/**
 * Makes a Lua nil read as `undefined` on the states that ask for it.
 *
 * wasmoon reads nil as `null`, the argument a Lua function was not given and the result it did
 * not return included. JS tells the two apart, and it is `undefined` that means what nil means: a
 * default parameter only applies to it, `JSON.stringify` only leaves it out, `Intl.NumberFormat`
 * only takes it for "the default locale", and a callback that returns nothing returns it. With
 * the `null` global there to say null, reading nil as `undefined` loses nothing.
 *
 * There is no option for this, and no hook per state: every thread of every state reads through
 * `LuaThread.prototype.getValue`. So that is patched, once, to do something only for the states
 * registered here and to leave every other user of wasmoon in the process as it was.
 */
function nilPatch(): NilPatch {
    const prototype = LuaThread.prototype as unknown as {
        [NIL_PATCH]?: NilPatch
        getValue(this: LuaThread, index: number, type?: LuaType, cache?: unknown): unknown
        resume(this: LuaThread, argCount?: number): { resultCount: number }
        assertOk(this: LuaThread, status: LuaReturn): void
        pushReturnValues(this: LuaThread, value: unknown, nilOnUndefined?: boolean): number
    }
    const existing = prototype[NIL_PATCH]
    if (existing) return existing

    const patch: NilPatch = { states: new WeakMap(), resultCount: -1 }
    const { getValue, resume, assertOk } = prototype

    // An error leaves Lua as a LuaError holding a copy of what was raised. For a table that is a
    // copy without its identity or its metatable, which is most of what an error object written
    // as a class is. So the table itself is kept in the registry for as long as the LuaError
    // lives, and handed back when the error returns to Lua: see `raisedValue`.
    const released = new FinalizationRegistry<{ state: LuaState; reference: number }>(({ state, reference }) => {
        if (!state.isClosed()) state.module.luaL_unref(state.address, LUA_REGISTRYINDEX, reference)
    })
    prototype.assertOk = function (status) {
        const state = status > LuaReturn.Yield ? patch.states.get(this.marshaller) : undefined
        if (!state || this.getTop() === 0 || this.module.lua_type(this.address, -1) !== LuaType.Table) {
            return assertOk.call(this, status)
        }
        this.module.lua_pushvalue(this.address, -1)
        const reference = this.module.luaL_ref(this.address, LUA_REGISTRYINDEX)
        try {
            assertOk.call(this, status)
        } catch (error) {
            if (error instanceof LuaError) {
                ;(error as RaisedTable)[RAISED] = { marshaller: this.marshaller, reference }
                released.register(error, { state, reference })
            } else {
                this.module.luaL_unref(this.address, LUA_REGISTRYINDEX, reference)
            }
            throw error
        }
    }

    prototype.getValue = function (index, type, cache) {
        const value = getValue.call(this, index, type, cache)
        // null is a nil or the null sentinel, which is a userdata: only the first becomes undefined.
        if (value !== null || !patch.states.has(this.marshaller)) return value
        return this.module.lua_type(this.address, index) === LuaType.Nil ? undefined : value
    }

    // A function that returned nothing has no value to read at all, and wasmoon answers null
    // without asking. The count of what it did return is the only trace, and is recorded here for
    // the function wrapper to look at.
    prototype.resume = function (argCount) {
        const outcome = resume.call(this, argCount)
        patch.resultCount = outcome.resultCount
        return outcome
    }

    // And the other way around: a JS function that returns undefined returns one nil, where
    // wasmoon returns no value at all. To JS every call has a value, and Lua code that passes the
    // result on, `type(map:get(key))`, would otherwise find that it passed nothing.
    const { pushReturnValues } = prototype
    prototype.pushReturnValues = function (value, nilOnUndefined) {
        return pushReturnValues.call(this, value, nilOnUndefined || patch.states.has(this.marshaller))
    }

    prototype[NIL_PATCH] = patch
    return patch
}

/** A function wasmoon read off a proxy, together with the object it was read from. */
type BoundMember = LuaMarshalled<AnyFunction> & { self: object }

interface FunctionExtension {
    getValue(thread: LuaThread, index: number): AnyFunction
    push(thread: LuaThread, referent: unknown): void
    /** The member the function at `index` was pushed for, if it was pushed for one. */
    methodAt(L: number, index: number): BoundMember | undefined
    /** The thread wasmoon creates the threads of nested calls on. */
    getCallbackContext?(): LuaThread
    /** The symbol under which a wrapper carries the registry reference of its Lua function. */
    luaFunction?: symbol
}

/**
 * Whether a value is a row of numbered slots that is not an array: a Buffer, a typed array.
 * wasmoon numbers an array from 1 for Lua and leaves these numbered from 0, though `#` and
 * `ipairs` treat both alike. Here they are numbered from 1 too, so that the two agree.
 */
export function isIndexed(value: unknown): value is ArrayLike<unknown> {
    return ArrayBuffer.isView(value) && !(value instanceof DataView)
}

/** `__newindex` and `__pairs` for proxies, around wasmoon's own, that number those rows from 1. */
export function indexedMetamethods(
    newindex: (self: any, key: unknown, value: unknown) => void,
    pairs: (self: unknown) => unknown,
): { newindex: typeof newindex; pairs: typeof pairs } {
    return {
        newindex: (self, key, value) => {
            if (typeof key === 'number' && isIndexed(self)) (self as unknown[])[key - 1] = value
            else newindex(self, key, value)
        },
        // An array is what wasmoon already walks by position.
        pairs: (self) => pairs(isIndexed(self) ? Array.from(self) : self),
    }
}

/** Room for a `lua_Debug`, which is some 120 bytes where pointers are 32 bits wide. */
const LUA_DEBUG_SIZE = 256
/** Where `lua_Debug.namewhat` is: after `int event` and `const char *name`. */
const NAMEWHAT_OFFSET = 8
/** The first letters of the two `namewhat`s of a call written as `object.name(...)` or `name(...)`. */
const FIELD = 'f'.charCodeAt(0)
const GLOBAL = 'g'.charCodeAt(0)

/** How deep Lua functions called by JS may nest: Lua, to JS, to Lua, to JS... As many as Lua allows C calls. */
const MAX_NESTED_CALLS = 200
/** The room made for the threads of those calls, with plenty to spare. */
const CALLBACK_DEPTH = 10_000

/** How many parameters a Lua function declares, given the JS function that wraps it. */
export type ArityOf = (fn: AnyFunction) => number

/**
 * Makes functions keep their identity across the boundary, in both directions.
 *
 * wasmoon wraps a Lua function in a new JS function every time it reads one, and does the same to
 * a JS function coming back from Lua. Node's APIs compare functions by identity, though:
 * `emitter.off(event, listener)`, `removeEventListener`, a `Set` of callbacks... With a fresh
 * wrapper per crossing none of them can ever find what they are asked to remove.
 *
 * So a Lua function is given one wrapper for as long as JS holds it, a JS function that Lua hands
 * back is read as the function it was, and a wrapper handed to Lua is the Lua function again. The
 * wrapper holds the registry reference that keeps the Lua function alive, so while the weak
 * reference to it is live the address it is keyed by cannot belong to any other function.
 *
 * A wrapper also reports the number of parameters its Lua function declares as its `length`,
 * which is how Express tells an error handler from a middleware, among other things. And a nil
 * is read as `undefined`: see {@link nilPatch}.
 *
 * This reaches into wasmoon's marshaller, which has no public hook for it. It is written against
 * wasmoon 2.0.0-next.1 and steps aside when the pieces it relies on are not there.
 */
export function preserveFunctionIdentity(state: LuaState, arityOf: () => ArityOf | undefined): void {
    const functions = state.marshaller?.functions as unknown as FunctionExtension | undefined
    const { module } = state
    if (
        typeof functions?.getValue !== 'function' ||
        typeof functions.push !== 'function' ||
        typeof functions.methodAt !== 'function' ||
        typeof module.lua_getstack !== 'function' ||
        typeof module.lua_getinfo !== 'function' ||
        typeof module.lua_topointer !== 'function' ||
        typeof module.lua_tocfunction !== 'function' ||
        typeof module.getReferenceBox !== 'function'
    ) {
        return
    }

    const read = functions.getValue.bind(functions)
    const push = functions.push.bind(functions)
    const reference = functions.luaFunction
    const nil = nilPatch()
    nil.states.set(state.marshaller, state)

    // A Lua function called by JS while another one is running gets a thread of its own, which
    // wasmoon pushes onto the stack of one shared thread without making room for it first. A Lua
    // stack starts with space for some forty values, so the forty-somethingth nested call wrote
    // past its end. With the room made here, a recursion through JS callbacks runs until the
    // limit on nested calls stops it.
    if (typeof functions.getCallbackContext === 'function' && typeof module.lua_checkstack === 'function') {
        module.lua_checkstack(functions.getCallbackContext().address, CALLBACK_DEPTH)
    }

    // What JS calls: wasmoon's own wrapper, except that a Lua function that returned nothing
    // returns undefined. It carries the same registry reference, which is what makes it a Lua
    // function to `state.async` and to the push below.
    //
    // It also counts how deep these calls are nested: Lua, to JS, to Lua, to JS... Each level
    // costs JS stack, and running out of it in the middle of a crossing is not something that can
    // be relied on to end well: depending on where the last bit of stack went, the script gets
    // a clean error, a garbled one, or the process dies. Lua allows itself 200 nested C calls
    // before it says "C stack overflow", and the same limit is applied here, long before the
    // stack is short, with an error that `pcall` catches on every system.
    let nested = 0
    const wrap = (inner: AnyFunction): AnyFunction => {
        if (typeof reference !== 'symbol') return inner
        const wrapper = (...args: unknown[]): unknown => {
            if (nested >= MAX_NESTED_CALLS) {
                throw new RangeError(
                    `stack overflow: more than ${MAX_NESTED_CALLS} calls between Lua and JavaScript are nested in each other`,
                )
            }
            nested++
            try {
                const result = inner(...args)
                return result === null && nil.resultCount === 0 ? undefined : result
            } finally {
                nested--
            }
        }
        const tagged = wrapper as unknown as Record<symbol, unknown>
        tagged[reference] = (inner as unknown as Record<symbol, unknown>)[reference]
        return wrapper
    }
    const wrappers = new Map<number, WeakRef<AnyFunction>>()
    const collected = new FinalizationRegistry<number>((pointer) => {
        if (wrappers.get(pointer)?.deref() === undefined) wrappers.delete(pointer)
    })

    functions.getValue = (thread, index) => {
        const L = thread.address

        if (module.jsFunctionCFunction && module.lua_tocfunction(L, index) === module.jsFunctionCFunction) {
            // A JS function: its first upvalue boxes what was pushed, which is the function
            // itself unless it is a method bound to its proxy, which wasmoon unwraps on its own.
            module.lua_getupvalue(L, index, 1)
            const boxed = module.getReferenceBox(L, -1)
            module.lua_pop(L, 1)
            return typeof boxed === 'function' ? (boxed as AnyFunction) : read(thread, index)
        }

        const pointer = module.lua_topointer(L, index)
        const known = wrappers.get(pointer)?.deref()
        if (known !== undefined) return known

        const wrapper = wrap(read(thread, index))
        Object.defineProperty(wrapper, 'length', {
            configurable: true,
            get: () => {
                try {
                    return arityOf()?.(wrapper) ?? 0
                } catch {
                    return 0
                }
            },
        })
        wrappers.set(pointer, new WeakRef(wrapper))
        collected.register(wrapper, pointer)
        return wrapper
    }

    if (typeof reference !== 'symbol') return
    const registryIndex = (fn: unknown): unknown =>
        typeof fn === 'function' ? (fn as unknown as Record<symbol, unknown>)[reference] : undefined

    functions.push = (thread, referent) => {
        const index =
            registryIndex(referent) ??
            (typeof referent === 'function'
                ? (referent as unknown as Record<symbol, unknown>)[REGISTRY_VALUE]
                : undefined)
        if (typeof index === 'number') module.lua_rawgeti(thread.address, LUA_REGISTRYINDEX, index)
        else push(thread, referent)
    }

    // A function read off a proxy is called on the object it was read from, however Lua wrote the
    // call: `object:method(x)` and `object.method(x)` are both `object.method(x)` to JS. wasmoon
    // gets there by dropping a first argument that is the object, which is the receiver of a call
    // written with a colon, and is an argument like any other in `set.add(set)` or
    // `buffer.equals(buffer)`. The two look the same from inside the call, but not to Lua, which
    // knows how the call was written and is asked: only the receiver of a `:` is dropped, and a
    // call whose form Lua cannot tell, one made by `pcall` say, is taken for the method call that
    // `pcall(object.method, object)` means in Lua.
    // oxlint-disable-next-line no-underscore-dangle
    const scratch = module.emscripten._malloc(LUA_DEBUG_SIZE)
    const writtenWithDot = (L: number): boolean => {
        if (!module.lua_getstack(L, 0, scratch) || !module.lua_getinfo(L, 'n', scratch)) return false
        const { HEAPU8, HEAPU32 } = module.emscripten
        const how = HEAPU8[HEAPU32[(scratch + NAMEWHAT_OFFSET) >> 2]!]
        return how === FIELD || how === GLOBAL
    }

    const members = new WeakMap<BoundMember, LuaMarshalled>()
    const bound = new WeakMap<object, BoundMember>()
    const callable = (member: BoundMember): LuaMarshalled => {
        let method = members.get(member)
        if (method === undefined) {
            const { target, self } = member
            method = raw((thread, argCount) => {
                if (argCount === 0) return thread.pushReturnValues(target.call(self))
                const first = thread.getValue(1)
                const args: unknown[] = first === self && !writtenWithDot(thread.address) ? [] : [first]
                for (let position = 2; position <= argCount; position++) args.push(thread.getValue(position))
                return thread.pushReturnValues(target.apply(self, args))
            })
            members.set(member, method)
            bound.set(method, member)
        }
        return method
    }

    // What wasmoon asks to find the function behind such a member again: to read it back into
    // JS as the function it is, and to reach the members of its own, `Date.now` and `URL.new`.
    functions.methodAt = (L, position) => {
        if (!module.jsFunctionCFunction || module.lua_tocfunction(L, position) !== module.jsFunctionCFunction) {
            return undefined
        }
        module.lua_getupvalue(L, position, 1)
        const boxed = module.getReferenceBox(L, -1)
        module.lua_pop(L, 1)
        if (!(boxed instanceof LuaMarshalled)) return undefined
        return bound.get(boxed) ?? (boxed.as === 'method' ? (boxed as BoundMember) : undefined)
    }

    const proxies = state.marshaller.proxies as unknown as { index(self: unknown, key: unknown): unknown }
    if (typeof proxies?.index !== 'function') return
    const index = proxies.index.bind(proxies)
    proxies.index = (self, key) => {
        // A Buffer or a typed array counts from 1 in Lua, as an array does. See `isIndexed`.
        const member = index(self, typeof key === 'number' && isIndexed(self) ? key - 1 : key)
        if (!(member instanceof LuaMarshalled) || member.as !== 'method') return member
        // A Lua function that was only stored there, `listeners[1]`, is not a method of anything.
        if (typeof registryIndex(member.target) === 'number') return member.target
        return callable(member as BoundMember)
    }
}

/**
 * What Lua should see of a LuaError. An error raised in Lua crosses JS inside one, and comes back
 * inside it: from a JS function that called a Lua callback, from a promise an `async` function
 * rejected. Lua code that catches it wants what was raised, not the envelope it travelled in.
 *
 * So a LuaError around a table is that table again, the very one when it was raised in this
 * state and a copy otherwise, and one around a JS error is that error. One around a string stays
 * as it is: it reads as the string, and is the only place the traceback is kept.
 */
function raisedValue(state: LuaState, error: LuaError): unknown {
    const kept = (error as RaisedTable)[RAISED]
    if (kept?.marshaller === state.marshaller) {
        // Only a function reaches the push that reads the registry, so one stands in for the table.
        return Object.assign(() => {}, { [REGISTRY_VALUE]: kept.reference })
    }
    const raised: unknown = error.luaValue
    if (typeof raised !== 'object' || raised === null) return error
    const prototype = Object.getPrototypeOf(raised)
    const plain = prototype === Object.prototype || prototype === Array.prototype || prototype === null
    return plain ? copy(raised) : raised
}

/** Teaches the state how the JS values wasmoon has no special case for should look in Lua. */
export function installInterop(state: LuaState, arityOf: () => ArityOf | undefined): void {
    preserveFunctionIdentity(state, arityOf)

    // wasmoon builds the metatable of each kind of value the first time one crosses. When the
    // first error to cross is "Maximum call stack size exceeded", there is no stack left to
    // build it with: it is left half made, and every error after it reads as `js_error: 0x...`.
    // One value of each kind crosses here, while there is room.
    for (const sample of [new Error('sample'), Promise.resolve(), {}, () => {}, null]) {
        state.set('__demoon_sample', sample)
    }
    state.set('__demoon_sample', undefined)

    // A Lua function returns what it returned, null included. wasmoon turns the null of an
    // asynchronous one into undefined, for states where nil itself reads as null.
    const runAnchored = state.runAnchored.bind(state)
    state.runAnchored = (prepare, options) => runAnchored(prepare, options, false)

    state.defineType({
        name: 'js_indexable_function',
        // Not the JS side of a Lua function, which goes back as that function whatever JS
        // code hung on it in the meantime.
        match: (value) => isIndexableFunction(value) && !state.isLuaFunction(value),
        toLua: (fn: AnyFunction) => proxy(fn),
    })
    state.defineType({
        name: 'js_lua_error',
        match: (value) => value instanceof LuaError,
        toLua: (error: LuaError) => raisedValue(state, error),
    })
}
