import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { inspect } from 'node:util'
import {
    type CreateStateOptions,
    type EnvironmentVariables,
    LuaError,
    LuaMultiReturn,
    LuaReturn,
    LuaRuntime,
    type LuaState,
} from 'wasmoon'
import { type ArityOf, indexedMetamethods, installInterop, moduleValue } from './interop.ts'
import { ModuleResolver } from './resolver.ts'

const require = createRequire(import.meta.url)

/** The version of demoon itself. */
export const version: string = require('../package.json').version
/** The version of the wasmoon this demoon runs on. */
export const wasmoonVersion: string = require('wasmoon/package.json').version

const PRELUDE = new URL('../lua/prelude.lua', import.meta.url)

type LuaFunction = (...args: any[]) => any

interface Compiled {
    chunk?: LuaFunction
    error?: string
}

/** One line of the REPL, compiled: something to run, a request for more input, or a syntax error. */
export interface ReplChunk {
    run?: LuaFunction
    incomplete?: boolean
    error?: string
}

export interface ReplCompletions {
    /** Every way the expression can go on, each one the whole expression. */
    completions: string[]
    /** The part of the line that was completed. */
    expression: string
}

/** The functions the prelude returns for the host to call. */
interface Internals {
    compileFile(path: string): Compiled
    compileString(code: string, name: string): Compiled
    setMain(path: string): void
    setArgs(script: string, args: readonly string[], options: readonly string[]): void
    flush(): void
    arity(fn: LuaFunction): number
    require: LuaFunction
    replCompile(code: string): ReplChunk
    complete(line: string): ReplCompletions
}

export interface DemoonOptions {
    /** The environment `os.getenv` reads. Defaults to the process's own. */
    env?: EnvironmentVariables | undefined
    /**
     * Called with the error of a function started through Lua's `async` when nothing was waiting
     * on the promise it returned, such as an event listener. Without a handler such an error is an
     * unhandled promise rejection, which by default ends the process.
     */
    onAsyncError?: ((error: unknown) => void) | undefined
    /** Called with the absolute path of each local Lua or JS file a `require` resolves to. */
    onLoad?: ((file: string) => void) | undefined
    /**
     * Passed on to wasmoon when the state is created: `limits`, `memory`, `gc` and `onWarn`. The
     * rest is demoon's to decide.
     */
    state?: StateOptions | undefined
}

/**
 * The part of wasmoon's `CreateStateOptions` that is the embedder's to decide. Spelled out field
 * by field rather than picked, so that each stays optional even for a consumer whose TypeScript
 * cannot make sense of wasmoon's own declarations and sees `any` in their place.
 */
export interface StateOptions {
    /** What every run may use before it is interrupted: `timeout`, `maxInstructions`, `signal`. */
    limits?: CreateStateOptions['limits']
    /** `{ max }` caps what the state may allocate, `{ trace }` only measures it. */
    memory?: CreateStateOptions['memory']
    gc?: CreateStateOptions['gc']
    /** Where wasmoon's diagnostics go. Defaults to `console.warn`. */
    onWarn?: CreateStateOptions['onWarn']
}

export interface RunStringOptions {
    /** The chunk name used in error messages. Defaults to `=(demoon)`. */
    name?: string | undefined
    /** What the chunk receives as `...`. */
    args?: readonly unknown[] | undefined
}

/**
 * A class with a few members more, for Lua only. It is the class in every way that matters,
 * `new` and `instanceof` included, without anything being added to the real one, which the rest
 * of the process shares.
 */
function withExtras<T extends object>(target: T, extras: Record<string, unknown>): T {
    return new Proxy(target, {
        get: (_, key) =>
            typeof key === 'string' && Object.hasOwn(extras, key) ? extras[key] : Reflect.get(target, key),
    })
}

/** A list as JS wants it: an array, an iterable such as a Set, or the object an empty Lua table became. */
function toArray(list: unknown): unknown[] {
    if (Array.isArray(list)) return list
    if (typeof list === 'object' && list !== null) {
        return Symbol.iterator in list ? Array.from(list as Iterable<unknown>) : Object.values(list)
    }
    throw new TypeError('expected a list of promises')
}

/** What each open state has to do before the process exits. One listener serves them all. */
const flushes = new Set<() => void>()

function flushOnExit(flush: () => void): void {
    if (flushes.size === 0 && process.listeners('exit').every((listener) => listener !== runFlushes)) {
        process.on('exit', runFlushes)
    }
    flushes.add(flush)
}

function runFlushes(): void {
    for (const flush of flushes) flush()
}

let stdioIsSynchronous = false

/**
 * Lua writes to standard output with a system call, there and then. Node.js writes to it through
 * a stream, and for that puts a pipe in non-blocking mode, which is a property of the pipe and
 * not of who writes to it: from then on a write by Lua to a pipe that is full fails instead of
 * waiting, and what it was writing is gone.
 *
 * So the streams are made synchronous, as they already are for a file and a terminal, and as
 * Node.js itself makes pipes on Windows. A program that prints from both languages then gets its
 * output in the order it was written, all of it, and still has it when it calls `os.exit`.
 */
function makeStdioSynchronous(): void {
    if (stdioIsSynchronous) return
    stdioIsSynchronous = true
    for (const stream of [process.stdout, process.stderr]) {
        // Node.js has no public way to ask for this. The handle is where it does it itself.
        // oxlint-disable-next-line no-underscore-dangle
        const handle = (stream as { _handle?: { setBlocking?: (blocking: boolean) => unknown } })._handle
        try {
            handle?.setBlocking?.(true)
        } catch {
            // A stream that cannot be made synchronous stays as Node.js set it up.
        }
    }
}

/** Every property name reachable on a value, for the REPL to complete. */
function propertyNames(value: unknown): string[] {
    const names = new Set<string>()
    const isFunction = typeof value === 'function'
    for (let current = value; current !== null && current !== undefined; current = Object.getPrototypeOf(current)) {
        // What every function has says nothing about this one.
        if (isFunction && current === Function.prototype) break
        for (const name of Object.getOwnPropertyNames(current)) names.add(name)
    }
    if (isFunction) {
        for (const name of ['length', 'name', 'prototype', 'arguments', 'caller']) names.delete(name)
        if (typeof (value as { prototype?: unknown }).prototype === 'object') names.add('new')
    }
    return [...names]
}

/**
 * The iterator of anything JS can iterate, asynchronously if it can be, behind two functions that
 * Lua can call without reaching for a symbol.
 */
function iterator(iterable: any): { next: () => unknown; return: () => unknown } {
    const create = iterable?.[Symbol.asyncIterator] ?? iterable?.[Symbol.iterator]
    if (typeof create !== 'function') throw new TypeError('demoon.each expects something JS can iterate')
    const source = create.call(iterable)
    return {
        next: () => source.next(),
        return: () => source.return?.(),
    }
}

function describe(value: unknown): string {
    if (value instanceof Error) return `${value.name}: ${value.message}`
    return inspect(value, { depth: 2, breakLength: 100, colors: process.stdout.hasColors?.() ?? false })
}

/**
 * A Lua state that lives in Node.js: `require` reaches Lua files, Node builtins and npm packages
 * alike, the JS globals are Lua globals, and promises can be awaited.
 *
 * ```js
 * import { Demoon } from 'demoon'
 *
 * await using demoon = await Demoon.create()
 * await demoon.runFile('app.lua')
 * ```
 */
export class Demoon {
    /** The wasmoon runtime the state was created on. The filesystem it sees is the real one. */
    readonly runtime: LuaRuntime
    /** The Lua state itself, for everything wasmoon offers: `set`, `get`, `defineClass`, ... */
    readonly state: LuaState
    /** How `require` finds modules. */
    readonly resolver: ModuleResolver

    private readonly internals: Internals
    /** Set once the prelude has run, which is also the first moment a Lua function can cross. */
    private arity: ArityOf | undefined

    /** Loads the Lua runtime and prepares a state. */
    static async create(options: DemoonOptions = {}): Promise<Demoon> {
        makeStdioSynchronous()
        const runtime = await LuaRuntime.load({ fs: 'host', env: options.env ?? process.env })
        return new Demoon(runtime, options)
    }

    private constructor(runtime: LuaRuntime, options: DemoonOptions) {
        this.runtime = runtime
        this.resolver = new ModuleResolver()
        this.resolver.onLoad = options.onLoad
        this.state = runtime.createState({
            ...options.state,
            // `Promise` and `Error` are defined below instead, as the JS classes they are in JS.
            inject: ['null', 'async'],
            objects: 'proxy',
            onAsyncError: options.onAsyncError,
        })
        installInterop(this.state, () => this.arity)

        // The combinators take a Lua table, which is an object and not an array when it is empty.
        // `create` is how wasmoon spells `new`, and stays for the code that knows it by that name.
        this.state.set(
            'Promise',
            withExtras(Promise, {
                create: (executor: ConstructorParameters<typeof Promise>[0]) => new Promise(executor),
                all: (list: unknown) => Promise.all(toArray(list)),
                allSettled: (list: unknown) => Promise.allSettled(toArray(list)),
                any: (list: unknown) => Promise.any(toArray(list)),
                race: (list: unknown) => Promise.race(toArray(list)),
            }),
        )
        this.state.set('Error', withExtras(Error, { create: (message?: string) => new Error(message) }))
        this.state.set('__demoon_host', this.createHost())
        this.internals = this.state.doStringSync<Internals>(fs.readFileSync(PRELUDE, 'utf8'), { name: '=[demoon]' })
        this.arity = this.internals.arity
        flushOnExit(this.flush)
    }

    /** What the prelude calls back into. Everything Lua needs from Node goes through here. */
    private createHost(): Record<string, unknown> {
        const { resolver } = this
        return {
            global: globalThis,
            version,
            wasmoonVersion,

            resolve: (name: string, parent: string | undefined, packagePath: string) => {
                try {
                    const { kind, id } = resolver.resolve(name, parent, packagePath)
                    return LuaMultiReturn.of(kind, id)
                } catch (error) {
                    return LuaMultiReturn.of(undefined, error instanceof Error ? error.message : String(error))
                }
            },
            requireSync: (id: string, parent: string | undefined) => {
                const loaded = resolver.requireSync(id, parent)
                return loaded ? LuaMultiReturn.of(true, moduleValue(loaded.exports)) : LuaMultiReturn.of(false)
            },
            importDefault: async (id: string) => moduleValue(await resolver.importResolved(id)),
            import: (name: string, parent: string | undefined) => resolver.import(name, parent),
            absolute: (source: string) => resolver.absolute(source),
            display: (file: string) => resolver.display(file),
            dirname: (file: string) => path.dirname(file),

            construct: (constructor: unknown, ...args: unknown[]) => {
                if (typeof constructor !== 'function') {
                    throw new TypeError(
                        `new expects a class, got ${constructor === null ? 'null' : typeof constructor}`,
                    )
                }
                return Reflect.construct(constructor, args)
            },
            typeof: (value: unknown) => typeof value,
            instanceof: (value: unknown, constructor: unknown) =>
                typeof constructor === 'function' && value instanceof constructor,

            sleep: (milliseconds: number) => sleep(milliseconds),
            iterator,
            indexedMetamethods,
            method: (fn: unknown) => {
                if (typeof fn !== 'function') throw new TypeError(`demoon.method expects a function, got ${typeof fn}`)
                return function (this: unknown, ...args: unknown[]) {
                    return fn(this, ...args)
                }
            },

            inspect: describe,
            // A Lua function has no members, though the JS function that wraps it here does.
            keys: (value: unknown) => (this.state.isLuaFunction(value) ? [] : propertyNames(value)),
            exit: (code: number) => process.exit(code),
        }
    }

    /**
     * Runs a Lua file as the program's entry script. The arguments are what it receives as `...`,
     * and the promise resolves to the first value it returns.
     *
     * The first file run this way becomes `demoon.main`, and its directory is searched for Lua
     * modules after the directory of whichever file requires one.
     */
    async runFile(file: string, ...args: unknown[]): Promise<any> {
        const absolute = path.resolve(file)
        // Before anything can go wrong with it: a file that does not compile is still one to watch.
        this.resolver.onLoad?.(absolute)
        const compiled = this.internals.compileFile(absolute)
        if (!compiled.chunk) {
            const missing = compiled.error?.startsWith('cannot open') ?? false
            throw new LuaError(
                missing ? LuaReturn.ErrorFile : LuaReturn.ErrorSyntax,
                compiled.error ?? 'cannot load file',
            )
        }
        if (this.resolver.entryDir === undefined) {
            this.resolver.entryDir = path.dirname(absolute)
            this.internals.setMain(absolute)
        }
        return this.state.async(compiled.chunk)(...args)
    }

    /** Runs Lua code, and resolves to the first value it returns. */
    async runString(code: string, options: RunStringOptions = {}): Promise<any> {
        const compiled = this.internals.compileString(code, options.name ?? '=(demoon)')
        if (!compiled.chunk) throw new LuaError(LuaReturn.ErrorSyntax, compiled.error ?? 'cannot load code')
        return this.state.async(compiled.chunk)(...(options.args ?? []))
    }

    /**
     * Requires a module the way Lua code run from the current directory would, and resolves to its
     * value: a Lua table copied into an object, a JS module as it is.
     */
    require(name: string): Promise<any> {
        return this.state.async(this.internals.require)(name)
    }

    /** Sets the global `arg` table: the script at 0, its arguments after it, and the options before. */
    setArgs(script: string, args: readonly string[] = [], options: readonly string[] = []): void {
        this.internals.setArgs(script, args, options)
    }

    /** Retrieves the value of a Lua global. */
    get<T = any>(name: string): T {
        return this.state.get<T>(name)
    }

    /** Sets a Lua global. */
    set(name: string, value: unknown): void {
        this.state.set(name, value)
    }

    /** Compiles one piece of REPL input. */
    replCompile(code: string): ReplChunk {
        return this.internals.replCompile(code)
    }

    /** The ways the expression at the end of `line` can be completed. */
    complete(line: string): ReplCompletions {
        const { completions, expression } = this.internals.complete(line)
        return { completions: Object.values(completions ?? {}), expression }
    }

    /**
     * Writes out what Lua has buffered for the files it has open. Closing a file does it, and so
     * does closing the state, but a process that exits does neither: this runs when it does.
     */
    private readonly flush = (): void => {
        try {
            if (!this.state.isClosed()) this.internals.flush()
        } catch {
            // The process is on its way out, and has nobody left to tell.
        }
    }

    /** Closes the state. Lua functions that JS still holds can no longer be called afterwards. */
    close(): void {
        flushes.delete(this.flush)
        this.runtime.close()
    }

    async [Symbol.asyncDispose](): Promise<void> {
        this.close()
    }
}
