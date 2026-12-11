import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'
import { LuaAbortError } from 'wasmoon'
import { type Demoon, version } from './demoon.ts'
import { formatError } from './report.ts'

export interface ReplOptions {
    input?: NodeJS.ReadableStream | undefined
    output?: NodeJS.WritableStream | undefined
    /** Whether to treat the streams as a terminal. Defaults to whether they both are one. */
    terminal?: boolean | undefined
    /** Where the history is kept. Defaults to `$DEMOON_HISTORY`, or `~/.demoon_history`; false for nowhere. */
    history?: string | false | undefined
}

const PROMPT = '> '
const CONTINUATION_PROMPT = '>> '
const HISTORY_SIZE = 1000

const HELP = `.exit    leave the REPL (so do Ctrl+D, and Ctrl+C twice)
.help    show this message

An expression prints its values, anything else runs as a statement. Input that stops in
the middle of something continues on the next line. Tab completes names, and a promise
can be awaited right here: fetch('https://example.com'):await().status`

const CTRL_C = 0x03
/** How often, in milliseconds, a line that is computing looks at the keyboard. */
const KEYBOARD_INTERVAL = 50

/**
 * Lets Ctrl+C reach a line that is busy computing.
 *
 * Such a line has the only thread there is, so no event can tell it to stop: the keypress waits
 * in the terminal for an event loop that is not turning. But wasmoon asks the signal of a run
 * whether it was aborted every thousand instructions, and that question is a place to look: the
 * terminal is read there, directly and without waiting, and a Ctrl+C found in it aborts the run.
 * Whatever else was typed in the meantime is kept, to be handed to the prompt afterwards.
 *
 * Only for a terminal that can be opened by name, which leaves Windows out.
 */
class Keyboard {
    private readonly descriptor: number | undefined
    private readonly buffer = Buffer.alloc(256)
    private typed: number[] = []
    private lookedAt = 0

    constructor(terminal: boolean) {
        if (!terminal || process.platform === 'win32') return
        try {
            this.descriptor = fs.openSync('/dev/tty', fs.constants.O_RDONLY | fs.constants.O_NONBLOCK)
        } catch {
            // No terminal to look at: Ctrl+C then only reaches a line that is waiting.
        }
    }

    /** A controller whose signal, asked whether it was aborted, first looks for a Ctrl+C. */
    watch(): AbortController {
        const controller = new AbortController()
        const { signal } = controller
        if (this.descriptor === undefined) return controller

        const aborted = Object.getOwnPropertyDescriptor(AbortSignal.prototype, 'aborted')?.get
        if (!aborted) return controller
        Object.defineProperty(signal, 'aborted', {
            configurable: true,
            get: () => {
                if (this.pressed()) controller.abort()
                return aborted.call(signal)
            },
        })
        return controller
    }

    /** What was typed while a line was running, apart from the Ctrl+C that stopped it. */
    take(): string {
        const typed = Buffer.from(this.typed).toString('utf8')
        this.typed = []
        return typed
    }

    close(): void {
        if (this.descriptor !== undefined) fs.closeSync(this.descriptor)
    }

    private pressed(): boolean {
        const now = performance.now()
        if (now - this.lookedAt < KEYBOARD_INTERVAL) return false
        this.lookedAt = now

        let count = 0
        try {
            count = fs.readSync(this.descriptor!, this.buffer)
        } catch {
            // Nothing was typed, which is what a read that would have to wait reports.
            return false
        }
        const bytes = this.buffer.subarray(0, count)
        if (bytes.includes(CTRL_C)) {
            this.typed = []
            return true
        }
        this.typed.push(...bytes)
        return false
    }
}

function readHistory(file: string | false): string[] {
    if (file === false) return []
    try {
        // Most recent first, which is the order readline keeps it in.
        return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).slice(0, HISTORY_SIZE)
    } catch {
        return []
    }
}

function writeHistory(file: string | false, history: readonly string[]): void {
    if (file === false) return
    try {
        fs.writeFileSync(file, `${history.join('\n')}\n`, { mode: 0o600 })
    } catch {
        // A history that cannot be saved is not worth interrupting the session for.
    }
}

/**
 * Starts an interactive session on a state, and resolves when it ends.
 *
 * Each input is an expression whose values are printed or, failing that, a statement, as in the
 * `lua` REPL. An input that stops in the middle of something continues on the next line, a
 * promise can be awaited right at the prompt, and tab completes globals and fields, Lua's and
 * JS's alike.
 */
export async function startRepl(demoon: Demoon, options: ReplOptions = {}): Promise<void> {
    const input = options.input ?? process.stdin
    const output = options.output ?? process.stdout
    const terminal =
        options.terminal ?? Boolean((input as NodeJS.ReadStream).isTTY && (output as NodeJS.WriteStream).isTTY)
    const colors = terminal && ((output as NodeJS.WriteStream).hasColors?.() ?? false)
    const configured = options.history ?? process.env.DEMOON_HISTORY ?? path.join(os.homedir(), '.demoon_history')
    const historyFile = terminal && configured !== '' ? configured : false

    const write = (text: string) => output.write(`${text}\n`)
    const fail = (error: unknown) => write(formatError(error, { colors }))

    const session = readline.createInterface({
        input,
        output,
        terminal,
        prompt: PROMPT,
        history: readHistory(historyFile),
        historySize: HISTORY_SIZE,
        removeHistoryDuplicates: true,
        completer: (line: string): [string[], string] => {
            try {
                const { completions, expression } = demoon.complete(line)
                return [completions, expression]
            } catch {
                return [[], line]
            }
        },
    })
    session.on('history', (history) => writeHistory(historyFile, history))

    /** The lines of an input that is not finished yet. */
    let pending = ''
    let interrupted = false
    /** What stops the line that is running, while one is. */
    let running: AbortController | undefined
    const keyboard = new Keyboard(terminal && input === process.stdin)

    // Piped input is read ahead of the lines being run, and the session closes when it ends: it
    // would prompt for nothing. Away from a terminal a prompt is only a marker in the output, and
    // is written as one.
    let closed = false
    session.once('close', () => {
        closed = true
    })

    const prompt = () => {
        const text = pending === '' ? PROMPT : CONTINUATION_PROMPT
        if (!terminal) return void output.write(text)
        if (closed) return
        session.setPrompt(text)
        session.prompt()
    }

    session.on('SIGINT', () => {
        // A line that is waiting for something is told to stop waiting. One that is busy
        // computing cannot be reached: it has the only thread there is.
        if (running) return running.abort()
        if (pending !== '' || session.line !== '') {
            // Abandons what is being typed, as a shell does.
            pending = ''
            interrupted = false
            output.write('\n')
            session.write(null, { ctrl: true, name: 'u' })
            return prompt()
        }
        if (interrupted) return session.close()
        interrupted = true
        write('\n(To exit, press Ctrl+C again or Ctrl+D or type .exit)')
        prompt()
    })

    write(`Welcome to demoon v${version} (${demoon.get('_VERSION')}, Node.js ${process.version}).`)
    write('Type ".help" for more information.')
    prompt()

    // The iterator hands over one line at a time and holds the rest back while a line is still
    // running, so piped input behaves like typed input even when a line awaits something.
    for await (const line of session) {
        interrupted = false

        if (pending === '' && /^\s*\.[a-z]+\s*$/.test(line)) {
            const command = line.trim()
            if (command === '.exit') break
            write(command === '.help' ? HELP : `Invalid REPL keyword: ${command}`)
            prompt()
            continue
        }

        const source = pending === '' ? line : `${pending}\n${line}`
        pending = ''
        if (source.trim() === '') {
            prompt()
            continue
        }

        try {
            const chunk = demoon.replCompile(source)
            if (chunk.incomplete) {
                pending = source
            } else if (chunk.run) {
                running = keyboard.watch()
                const result: unknown = await demoon.state.async(chunk.run, { signal: running.signal })()
                if (typeof result === 'string') write(result)
            } else {
                write(chunk.error ?? 'syntax error')
            }
        } catch (error) {
            if (error instanceof LuaAbortError) write('interrupted')
            else fail(error)
        } finally {
            running = undefined
        }
        prompt()
        // What was typed while the line was computing went past readline. It gets it now.
        const typed = keyboard.take()
        if (typed !== '' && !closed) session.write(typed)
    }

    session.close()
    keyboard.close()
    if (!terminal) output.write('\n')
}
