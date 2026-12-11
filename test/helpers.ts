import { type ChildProcess, spawn, spawnSync } from 'node:child_process'
import path from 'node:path'
import { Demoon, type DemoonOptions } from '../src/index.ts'

export const root = path.join(import.meta.dirname, '..')
export const fixtures = path.join(import.meta.dirname, 'fixtures')
export const cli = path.join(root, 'src', 'cli.ts')

export const fixture = (...segments: string[]): string => path.join(fixtures, ...segments)

/** A state, and a way to run Lua on it with `F` bound to the fixtures directory. */
export async function createLua(options?: DemoonOptions) {
    const instance = await Demoon.create(options)
    const lua = <T = any>(code: string): Promise<T> =>
        instance.runString(`local F = ...\n${code}`, { name: '=test', args: [fixtures] })
    return { demoon: instance, lua, [Symbol.dispose]: () => instance.close() }
}

/** Whether a process can be asked to stop, and gets to say how it went. On Windows it can only be killed. */
export const graceful = process.platform !== 'win32'

/**
 * Stops a process: with the signal where there are signals, and otherwise by ending it and
 * everything it started, which on Windows would be left running and holding its output open.
 */
export function stop(child: ChildProcess, signal: NodeJS.Signals = 'SIGINT'): void {
    if (graceful) child.kill(signal)
    else if (child.pid !== undefined) spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'])
}

export interface CliResult {
    code: number | null
    signal: NodeJS.Signals | null
    stdout: string
    stderr: string
}

export interface CliOptions {
    input?: string
    cwd?: string
    env?: NodeJS.ProcessEnv
}

/** Runs the command line with `args` and collects what it printed and how it ended. */
export function demoon(args: readonly string[], options: CliOptions = {}): Promise<CliResult> {
    return new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [cli, ...args], {
            cwd: options.cwd ?? fixtures,
            env: { ...process.env, NO_COLOR: '1', DEMOON_HISTORY: '', ...options.env },
            stdio: ['pipe', 'pipe', 'pipe'],
        })
        let stdout = ''
        let stderr = ''
        child.stdout.setEncoding('utf8').on('data', (chunk) => (stdout += chunk))
        child.stderr.setEncoding('utf8').on('data', (chunk) => (stderr += chunk))
        child.on('error', reject)
        child.on('close', (code, signal) => resolve({ code, signal, stdout, stderr }))
        child.stdin.end(options.input ?? '')
    })
}
