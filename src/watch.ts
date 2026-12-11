import { type ChildProcess, spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { styleText } from 'node:util'

/** Set in the process that runs the script, which reports the files it loads to its parent. */
export const WATCH_CHILD = 'DEMOON_WATCH_CHILD'

interface LoadMessage {
    demoon: 'load'
    file: string
}

/** Tells the watching parent, when there is one, that the script loaded `file`. */
export function reportLoad(file: string): void {
    process.send?.({ demoon: 'load', file } satisfies LoadMessage)
}

/** Whether this process runs under a watcher. */
export function isWatchChild(): boolean {
    return process.env[WATCH_CHILD] !== undefined && typeof process.send === 'function'
}

/**
 * The channel to the parent would keep a finished script alive, since Node waits for it like for
 * any other open handle.
 */
export function detachFromParent(): void {
    process.channel?.unref()
}

const log = (message: string) =>
    process.stderr.write(`${styleText('dim', `[demoon] ${message}`, { stream: process.stderr })}\n`)

/**
 * Runs demoon with `args` in a child process, and again whenever a file it loaded changes: the
 * script, every Lua file it required and every local JS file. `files` are watched from the
 * start, for a script that fails before it gets to say what it loaded. Resolves with the exit
 * code to leave with once the watcher is interrupted.
 */
export function watch(entry: string, args: readonly string[], files: readonly string[] = []): Promise<number> {
    const directories = new Map<string, { watcher: fs.FSWatcher; files: Set<string> }>()
    let child: ChildProcess | undefined
    let restarting = false
    let stopping = false
    let timer: NodeJS.Timeout | undefined

    const { promise, resolve } = Promise.withResolvers<number>()

    const track = (file: string) => {
        const directory = path.dirname(file)
        let watched = directories.get(directory)
        if (!watched) {
            const names = new Set<string>()
            // The directory rather than the file: editors that save by renaming a new file over
            // the old one leave a watcher on the file itself looking at something that is gone.
            const watcher = fs.watch(directory, (_event, name) => {
                if (name !== null && names.has(name.toString())) changed(path.join(directory, name.toString()))
            })
            watcher.on('error', () => {})
            watched = { watcher, files: names }
            directories.set(directory, watched)
        }
        watched.files.add(path.basename(file))
    }

    const tryTrack = (file: string) => {
        try {
            track(file)
        } catch {
            // A directory that cannot be watched is one whose changes go unnoticed.
        }
    }

    const start = () => {
        restarting = false
        child = spawn(process.execPath, [...process.execArgv, entry, ...args], {
            stdio: ['inherit', 'inherit', 'inherit', 'ipc'],
            env: { ...process.env, [WATCH_CHILD]: '1' },
        })
        child.on('message', (message: LoadMessage) => {
            if (message?.demoon === 'load' && typeof message.file === 'string') tryTrack(message.file)
        })
        child.on('exit', (code, signal) => {
            child = undefined
            if (stopping) return resolve(code ?? 0)
            if (restarting) return start()
            log(`${signal ? `killed by ${signal}` : `exited with code ${code}`}, waiting for changes...`)
        })
    }

    const changed = (file: string) => {
        clearTimeout(timer)
        // Editors write a file in several steps; one restart for all of them.
        timer = setTimeout(() => {
            log(`${path.relative(process.cwd(), file) || file} changed, restarting...`)
            if (!child) return start()
            restarting = true
            child.kill('SIGTERM')
        }, 80)
    }

    const stop = () => {
        stopping = true
        clearTimeout(timer)
        for (const { watcher } of directories.values()) watcher.close()
        if (child) child.kill('SIGTERM')
        else resolve(0)
    }
    process.on('SIGINT', stop)
    process.on('SIGTERM', stop)

    files.forEach(tryTrack)
    start()
    return promise
}
