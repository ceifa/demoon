import { inspect, styleText } from 'node:util'
import { LuaError, LuaInterruptError } from 'wasmoon'

export interface FormatErrorOptions {
    /** Whether to use ANSI colors. Defaults to no. */
    colors?: boolean | undefined
}

/** A frame of the prelude: `[demoon]:273: in upvalue 'loadModule'`, `in function <[demoon]:68>`. */
const PRELUDE_FRAME = /^(\s*)\[demoon\]:\d+: in (.*?)(?: '([^']*)'| <.*)?$/
/** The kinds of frame that name something a script called. */
const CALLED_BY_NAME = new Set(['function', 'global', 'field', 'method', 'local'])
/** What a script calls by a name of its own choosing, and so is worth showing whatever it is called. */
const PUBLIC_FUNCTIONS = new Set(['require', 'import'])

/** The JS frames between the script and the error that belong to neither demoon nor wasmoon. */
const NOISE = [
    /wasm:\/\//,
    /[\\/]node_modules[\\/]wasmoon[\\/]/,
    /\bnode:internal\//,
    /[\\/]demoon[\\/](src|dist)[\\/]/,
]

/**
 * Takes out of a traceback what only says how demoon is built. A prelude function the script
 * called stays, without a line number that would point into the prelude; the helpers it is made
 * of, which Lua knows as upvalues and anonymous functions, go.
 */
function cleanTraceback(traceback: string): string {
    const lines: string[] = []
    for (const line of traceback.split('\n')) {
        const [, indent, kind, name] = PRELUDE_FRAME.exec(line) ?? []
        if (kind === undefined) lines.push(line)
        else if (name !== undefined && (CALLED_BY_NAME.has(kind) || PUBLIC_FUNCTIONS.has(name))) {
            lines.push(`${indent}[demoon]: in function '${name}'`)
        }
    }
    return lines.join('\n')
}

function jsFrames(error: Error): string[] {
    return (error.stack ?? '')
        .split('\n')
        .filter((line) => /^\s+at /.test(line) && !NOISE.some((pattern) => pattern.test(line)))
}

/**
 * An error as the command line shows it: the message, the Lua traceback and, when the error was
 * thrown by JS code, the JS frames it went through.
 */
export function formatError(error: unknown, options: FormatErrorOptions = {}): string {
    const dim = (text: string) => (options.colors ? styleText('dim', text, { validateStream: false }) : text)

    if (error instanceof LuaError) {
        const thrown = error.luaValue
        // An error that was awaited, or caught and raised again: what it says is in the error it
        // carries, and this one only adds where it surfaced.
        if (thrown instanceof LuaError) {
            const lines = [formatError(thrown, options)]
            if (error.traceback)
                lines.push(dim(cleanTraceback(error.traceback).replace(/^stack traceback:/, 'raised again from:')))
            return lines.join('\n')
        }
        const lines = [
            thrown instanceof Error
                ? `${thrown.name}: ${thrown.message}`
                : typeof thrown === 'object' && thrown !== null && /^table: 0x[\da-f]+$/.test(error.luaMessage)
                  ? // A table raised as an error, which Lua can only describe by its address,
                    // unless it has a __tostring to describe itself with.
                    `(error object) ${inspect(thrown, { depth: 3, colors: options.colors ?? false })}`
                  : error.luaMessage,
        ]
        if (error.traceback) lines.push(dim(cleanTraceback(error.traceback)))
        if (thrown instanceof Error) {
            const frames = jsFrames(thrown)
            if (frames.length > 0) lines.push(dim(['js stack:', ...frames].join('\n')))
        }
        return lines.join('\n')
    }
    if (error instanceof LuaInterruptError) return `${error.name}: ${error.message}`
    if (error instanceof Error) {
        // A JS error that reached the top by itself: an 'error' event nobody listened for, say.
        // Its stack starts with what it is, and goes on with frames, most of which may be the
        // machinery between the script and the function that failed.
        const [title = `${error.name}: ${error.message}`] = (error.stack ?? '').split(/\n\s+at /, 1)
        const frames = jsFrames(error)
        return frames.length > 0 ? `${title}\n${dim(frames.join('\n'))}` : title
    }
    // Anything can be thrown, and a promise can be rejected with anything.
    if (typeof error === 'object' && error !== null)
        return inspect(error, { depth: 3, colors: options.colors ?? false })
    return String(error)
}
