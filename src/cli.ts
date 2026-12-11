import fs from 'node:fs'
import { registerHooks } from 'node:module'
import path from 'node:path'
import tty from 'node:tty'
import { fileURLToPath } from 'node:url'
import { Demoon, version, wasmoonVersion } from './demoon.ts'
import { type CliOptions, parseArgs, USAGE, UsageError } from './options.ts'
import { startRepl } from './repl.ts'
import { formatError } from './report.ts'
import { detachFromParent, isWatchChild, reportLoad, watch } from './watch.ts'

/** While the REPL is up an error is something to show, not something to die of. */
let interactive = false

/** Everything on the standard input. On Windows an input that is already at its end is an error, not an empty read. */
function readStdin(): string {
    try {
        return fs.readFileSync(0, 'utf8')
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EOF') return ''
        throw error
    }
}

function report(error: unknown): void {
    const colors = process.stderr.hasColors?.() ?? false
    process.stderr.write(`demoon: ${formatError(error, { colors })}\n`)
}

function fatal(error: unknown): void {
    report(error)
    if (!interactive) process.exit(1)
}

async function run(options: CliOptions): Promise<void> {
    const watched = isWatchChild()
    if (watched) {
        detachFromParent()
        // `require` reports the files Lua asks for. The JS files those import in turn are only
        // known to Node.js, which says so through a hook.
        registerHooks({
            load(url, context, nextLoad) {
                if (url.startsWith('file:') && !url.includes('/node_modules/')) reportLoad(fileURLToPath(url))
                return nextLoad(url, context)
            },
        })
    }

    const demoon = await Demoon.create({
        onAsyncError: fatal,
        onLoad: watched ? reportLoad : undefined,
    })
    // A Lua function that Node calls back and that raises has nobody above it to catch the error.
    process.on('uncaughtException', fatal)
    process.on('unhandledRejection', fatal)

    if (options.version) {
        console.log(
            `demoon ${version} (${demoon.get('_VERSION')}, wasmoon ${wasmoonVersion}, Node.js ${process.version})`,
        )
    }

    const { script } = options
    demoon.setArgs(script ?? 'demoon', options.scriptArgs, ['demoon', ...options.interpreterArgs])

    for (const action of options.actions) {
        if (action.type === 'eval') {
            await demoon.runString(action.code, { name: '=(command line)' })
        } else if (action.type === 'require') {
            // In Lua from start to finish: a Lua module that went through JS on its way to the
            // global would arrive there as a copy of itself.
            await demoon.runString('local name, module = ... _G[name] = require(module)', {
                name: '=(command line)',
                args: [action.global, action.module],
            })
        } else {
            await demoon.runString("warn('@on')")
        }
    }

    // As for a file: without a byte order mark, and without a first line that is a shebang.
    const runStdin = () => {
        const source = readStdin()
            .replace(/^\uFEFF/, '')
            .replace(/^#[^\n]*/, '')
        return demoon.runString(source, { name: '=stdin', args: options.scriptArgs })
    }
    if (script === '-') await runStdin()
    else if (script !== undefined) await demoon.runFile(script, ...options.scriptArgs)

    const idle = script === undefined && !options.version && !options.actions.some((action) => action.type === 'eval')
    // Asked of the descriptor rather than of `process.stdin`, which would turn a pipe into a
    // stream that can no longer simply be read to its end.
    if (options.interactive || (idle && tty.isatty(0))) {
        interactive = true
        await startRepl(demoon)
        process.exit()
    } else if (idle) {
        await runStdin()
    }
}

async function main(argv: readonly string[]): Promise<void> {
    let options: CliOptions
    try {
        options = parseArgs(argv)
    } catch (error) {
        if (!(error instanceof UsageError)) throw error
        process.stderr.write(`demoon: ${error.message}\n${USAGE}\n`)
        process.exitCode = 1
        return
    }

    if (options.help) {
        console.log(USAGE)
        return
    }

    if (options.watch && !isWatchChild()) {
        if (options.script === undefined || options.script === '-') {
            process.stderr.write('demoon: --watch needs a script file to run\n')
            process.exitCode = 1
            return
        }
        const rest = argv.filter((argument, index) => {
            const isOption = index < options.interpreterArgs.length
            return !(isOption && (argument === '-w' || argument === '--watch'))
        })
        process.exit(await watch(process.argv[1]!, rest, [path.resolve(options.script)]))
    }

    try {
        await run(options)
    } catch (error) {
        report(error)
        process.exit(1)
    }
}

await main(process.argv.slice(2))
