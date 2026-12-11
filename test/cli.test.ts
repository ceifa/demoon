import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { version } from '../src/index.ts'
import { cli, demoon, fixture, graceful, stop } from './helpers.ts'

// With a forward slash, which every system takes, so that the names in the output are the same.
const script = (name: string) => `cli/${name}`

describe('demoon <script>', () => {
    it('runs a script with its arguments', async () => {
        const result = await demoon([script('args.lua'), 'one', 'two'])
        assert.equal(result.stderr, '')
        assert.equal(result.stdout, `2\tone\ttwo\n${script('args.lua')}\tone\ttwo\t2\ntrue\n`)
        assert.equal(result.code, 0)
    })

    it('keeps Lua and JS output in the order it was written, and loses none of it', async () => {
        const result = await demoon([script('output-order.lua')])
        assert.equal(
            result.stdout,
            'lua-partial js-line\nlua-print\t1\tnil\ttrue\njs-partial lua-rest\nno newline at the end',
        )
        assert.equal(result.stderr, 'to-stderr\n')
    })

    it('prints JS values as Node would', async () => {
        const result = await demoon([script('print-js.lua')])
        assert.equal(result.stdout, `true\tMap(1) { 'a' => 1 }\tPromise { 1 }\nboom\nnull\tnil\n`)
    })

    it('waits for what the script left pending, then exits', async () => {
        const result = await demoon([script('keeps-alive.lua')])
        assert.equal(result.stdout, 'main done\ntimer fired\n')
        assert.equal(result.code, 0)
    })

    it('loses nothing on a pipe that is slow to be read, once JS has written to it too', async () => {
        // Node.js makes a pipe non-blocking the moment its stream is used, here by print having a
        // JS value to show. A write by Lua then fails, instead of waiting, when the pipe is full.
        const child = spawn(
            process.execPath,
            [cli, '-e', 'print(JSON.parse("[]")) for line = 1, 20000 do print(line, ("x"):rep(100)) end'],
            { stdio: ['ignore', 'pipe', 'inherit'] },
        )
        // Long enough for the pipe to fill up before anything reads from it.
        await new Promise((resolve) => setTimeout(resolve, 400))
        let output = ''
        child.stdout.setEncoding('utf8').on('data', (chunk) => (output += chunk))
        // 'close' rather than 'exit': it comes once the output has been read to its end.
        const [code] = await once(child, 'close')

        assert.equal(code, 0)
        const lines = output.trimEnd().split('\n')
        assert.equal(lines.length, 20001)
        assert.equal(lines.at(-1), `20000\t${'x'.repeat(100)}`)
    })

    it('writes out the files a script left open, however it ends', async (context) => {
        const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'demoon-files-'))
        context.after(() => fs.rmSync(directory, { recursive: true, force: true }))
        const endings = {
            'returns.txt': '',
            'exits.txt': 'os.exit(0)',
            'fails.txt': 'error("after writing")',
            'waits.txt': 'setTimeout(function() end, 20)',
        }
        for (const [name, ending] of Object.entries(endings)) {
            const file = path.join(directory, name)
            await demoon(['-e', `local file = io.open(${JSON.stringify(file)}, 'w') file:write('kept') ${ending}`])
            assert.equal(fs.readFileSync(file, 'utf8'), 'kept', name)
        }

        const redirected = path.join(directory, 'output.txt')
        await demoon(['-e', `io.output(${JSON.stringify(redirected)}) io.write('redirected')`])
        assert.equal(fs.readFileSync(redirected, 'utf8'), 'redirected')
    })

    it('reads the standard input from Lua', async () => {
        const result = await demoon([script('reads-stdin.lua')], { input: 'first\n42\nthe rest\n' })
        assert.equal(result.stdout, 'first\n42\n\nthe rest\n\n')
    })

    it('exits with the code of os.exit, at once', async () => {
        const result = await demoon([script('exit.lua')])
        assert.equal(result.stdout, 'before\n')
        assert.equal(result.code, 7)
        assert.equal((await demoon(['-e', 'os.exit(true)'])).code, 0)
        assert.equal((await demoon(['-e', 'os.exit(false)'])).code, 1)
    })
})

describe('errors', () => {
    it('reports a Lua error with its position and exits with 1', async () => {
        const result = await demoon([script('error-lua.lua')])
        assert.equal(result.stdout, '')
        assert.match(
            result.stderr,
            /^demoon: cli\/error-lua\.lua:2: attempt to index a nil value \(local 'nothing'\)\n/,
        )
        assert.equal(result.code, 1)
    })

    it('reports a JS error with the Lua traceback and the JS frames', async () => {
        const result = await demoon([script('error-js.lua')])
        assert.match(result.stderr, /^demoon: Error: ENOENT: no such file or directory, open '.*definitely.not.here'\n/)
        assert.match(
            result.stderr,
            /stack traceback:\n\t\[C\]: in field 'readFileSync'\n\tcli\/error-js\.lua:1: in main chunk\n/,
        )
        assert.match(result.stderr, /js stack:\n(\s+at .+\n)*\s+at Object\.readFileSync \(node:fs/)
        assert.doesNotMatch(result.stderr, /wasm:\/\/|\[demoon\]:\d+/)
        assert.equal(result.code, 1)
    })

    it('shows what is in a table raised as an error', async () => {
        const result = await demoon([script('error-object.lua')])
        assert.match(result.stderr, /^demoon: \(error object\) \{ code: 42 \}\n/)
        assert.equal(result.code, 1)
    })

    it('reports a syntax error and a missing file', async () => {
        const syntax = await demoon(['lua/syntax-error.lua'])
        assert.equal(syntax.stderr, 'demoon: lua/syntax-error.lua:2: unexpected symbol near <eof>\n')
        assert.equal(syntax.code, 1)

        const missing = await demoon(['nowhere.lua'])
        assert.equal(missing.stderr, 'demoon: cannot open nowhere.lua: No such file or directory\n')
        assert.equal(missing.code, 1)
    })

    it('shows the frames of a failing module without its own', async () => {
        const result = await demoon(['-e', 'require("./lua/throws")'])
        assert.equal(
            result.stderr,
            [
                'demoon: lua/throws.lua:2: module failure',
                'stack traceback:',
                "\t[C]: in global 'error'",
                "\tlua/throws.lua:2: in local 'fail'",
                '\tlua/throws.lua:4: in main chunk',
                "\t[demoon]: in function 'require'",
                '\t(command line):1: in main chunk',
                '',
            ].join('\n'),
        )
    })

    it('shows where an awaited error came from, and where it was awaited', async () => {
        const result = await demoon([script('error-awaited.lua')])
        assert.equal(
            result.stderr,
            [
                'demoon: cli/error-awaited.lua:2: inside the task',
                'stack traceback:',
                "\t[C]: in global 'error'",
                '\tcli/error-awaited.lua:2: in function <cli/error-awaited.lua:1>',
                "\t[C]: in method 'await'",
                '\tcli/error-awaited.lua:5: in main chunk',
                '',
            ].join('\n'),
        )
        assert.equal(result.code, 1)
    })

    it('describes whatever was raised or rejected with', async () => {
        const described = await demoon([
            '-e',
            'error(setmetatable({}, { __tostring = function() return "custom!" end }))',
        ])
        assert.match(described.stderr, /^demoon: custom!\n/)

        const rejected = await demoon(['-e', 'Promise.reject({ code = 1 })'])
        assert.equal(rejected.stderr, 'demoon: { code: 1 }\n')
        assert.equal(rejected.code, 1)

        const directory = await demoon(['lua'])
        // Where a directory can be opened it cannot be read, and where it cannot be opened that is said.
        assert.match(directory.stderr, /^demoon: cannot (read|open) lua: .+\n$/)
    })

    it('dies of an error in a callback, though the event loop is busy', async () => {
        const timer = await demoon([script('error-timer.lua')])
        assert.match(timer.stderr, /^demoon: cli\/error-timer\.lua:1: in a timer\n/)
        assert.equal(timer.code, 1)

        const asynchronous = await demoon([script('error-async.lua')])
        assert.match(asynchronous.stderr, /^demoon: cli\/error-async\.lua:1: in an async timer\n/)
        assert.equal(asynchronous.code, 1)
    })
})

describe('options', () => {
    it('-e runs code, in order, before the script', async () => {
        const result = await demoon(['-e', 'x = 20', '--eval', 'x = x + 1', '-e', 'print(x * 2, arg[0])'])
        assert.equal(result.stdout, '42\tdemoon\n')
    })

    it('-l requires a module into a global', async () => {
        const result = await demoon([
            '-l',
            'path',
            '-l',
            'ev=node:events',
            '-l',
            './lua/pkg',
            '-e',
            'print(path.sep, ev ~= nil, pkg.kind)',
        ])
        assert.equal(result.stdout, `${path.sep}\ttrue\tinit\n`)
    })

    it('-W turns warnings on', async () => {
        assert.equal((await demoon([script('warns.lua')])).stderr, '')
        const result = await demoon(['-W', script('warns.lua')])
        assert.equal(result.stderr, 'Lua warning: careful\n')
        assert.equal(result.stdout, 'done\n')
    })

    it('-v shows the versions', async () => {
        const result = await demoon(['-v'])
        assert.match(
            result.stdout,
            new RegExp(`^demoon ${version.replaceAll('.', '\\.')} \\(Lua 5\\.5, wasmoon .+, Node\\.js v\\d+`),
        )
        assert.equal(result.code, 0)
    })

    it('-h shows the usage', async () => {
        const result = await demoon(['--help'])
        assert.match(result.stdout, /^usage: demoon \[options\] \[script \[args\]\]/)
        assert.equal(result.code, 0)
    })

    it('refuses an option it does not know', async () => {
        const result = await demoon(['--frobnicate'])
        assert.match(result.stderr, /^demoon: unrecognized option '--frobnicate'\nusage: demoon/)
        assert.equal(result.code, 1)
    })

    it('waits for a script that is slow to arrive on the standard input', async () => {
        const child = spawn(process.execPath, [cli], { cwd: fixture(), stdio: ['pipe', 'pipe', 'pipe'] })
        let stdout = ''
        let stderr = ''
        child.stdout.setEncoding('utf8').on('data', (chunk) => (stdout += chunk))
        child.stderr.setEncoding('utf8').on('data', (chunk) => (stderr += chunk))

        await new Promise((resolve) => setTimeout(resolve, 300))
        child.stdin.write('#!/usr/bin/env demoon\nprint("part one")\n')
        await new Promise((resolve) => setTimeout(resolve, 200))
        child.stdin.end('print("part two", debug.getinfo(1, "l").currentline)\n')

        const [code] = await once(child, 'exit')
        assert.equal(stderr, '')
        assert.equal(stdout, 'part one\npart two\t3\n')
        assert.equal(code, 0)
    })

    it('- runs the standard input, and so does nothing at all when it is piped', async () => {
        const explicit = await demoon(['-', 'a', 'b'], { input: 'print("stdin", ...)' })
        assert.equal(explicit.stdout, 'stdin\ta\tb\n')
        const implicit = await demoon([], { input: 'print("implicit")' })
        assert.equal(implicit.stdout, 'implicit\n')
    })

    it('-- ends the options', async () => {
        const result = await demoon(['--', script('args.lua'), '-e'])
        assert.match(result.stdout, /^1\t-e\n/)
    })

    it('puts the options at the negative indices of arg', async () => {
        const result = await demoon(['-W', script('args.lua'), 'x'])
        assert.equal(result.code, 0)
        const negative = await demoon(['-W', '-e', 'print(arg[-2], arg[-1])', script('args.lua')])
        assert.match(negative.stdout, /^cli\/args\.lua\tnil/m)
    })
})

describe('repl', () => {
    const repl = (input: string) => demoon(['-i'], { input })

    it('prints the values of expressions and runs statements', async () => {
        const result = await repl('1 + 1\nx = { a = 1, list = { 1, 2 } }\nx\n"two", nil, 3\n')
        assert.equal(
            result.stdout.split('\n').slice(2).join('\n'),
            '> 2\n> > { a = 1, list = { 1, 2 } }\n> "two"\tnil\t3\n> \n',
        )
        assert.equal(result.code, 0)
    })

    it('continues an unfinished input on the next line', async () => {
        const result = await repl('function add(a, b)\n  return a + b\nend\nadd(2, 3)\n')
        assert.match(result.stdout, /> >> >> > 5\n/)
    })

    it('awaits, and runs one line at a time even when a line takes its time', async () => {
        const result = await repl(
            'later = demoon.sleep(20):next(function() return "slept" end)\nlater:await()\n"after"\n',
        )
        assert.match(result.stdout, /> > "slept"\n> "after"\n/)
    })

    it('survives errors, the asynchronous ones too', async () => {
        const result = await repl(
            'error("oops")\n1 +* 2\nsetTimeout(async(function() error("late") end), 1) and nil\ndemoon.sleep(30):await()\n"alive"\n',
        )
        assert.match(result.stdout, /> stdin:1: oops\nstack traceback:\n/)
        assert.match(result.stdout, /> stdin:1: unexpected symbol near '\*'\n/)
        assert.match(result.stderr, /^demoon: stdin:1: late\n/)
        assert.match(result.stdout, /> "alive"\n/)
        assert.equal(result.code, 0)
    })

    it(
        'is interrupted by Ctrl+C in a terminal, whether a line is computing or waiting',
        { skip: process.platform !== 'linux' && 'needs the script command of util-linux for a terminal' },
        async (context) => {
            // `script` gives the REPL a terminal of its own, and passes on what it is sent.
            const child = spawn('script', ['-qfec', `${process.execPath} ${cli} -i`, '/dev/null'], {
                cwd: fixture(),
                env: { ...process.env, NO_COLOR: '1', DEMOON_HISTORY: '', TERM: 'xterm' },
                stdio: ['pipe', 'pipe', 'pipe'],
            })
            context.after(() => stop(child, 'SIGKILL'))

            // What the terminal was told to do with the cursor is not what the test is about.
            const escapes = new RegExp(`${String.fromCharCode(27)}\\[[\\d;?]*[A-Za-z]`, 'g')
            let output = ''
            child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
                output += chunk.replaceAll(escapes, '').replaceAll('\r', '')
            })
            const seen = (text: string, from = 0) =>
                new Promise<number>((resolve, reject) => {
                    const timeout = setTimeout(() => reject(new Error(`never saw "${text}" in:\n${output}`)), 15_000)
                    const check = () => {
                        const at = output.indexOf(text, from)
                        if (at === -1) return
                        clearTimeout(timeout)
                        child.stdout.off('data', check)
                        resolve(at + text.length)
                    }
                    child.stdout.on('data', check)
                    check()
                })
            const pause = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds))

            let position = await seen('Type ".help" for more information.')
            child.stdin.write('while true do end\r')
            await pause(400)
            child.stdin.write('\x03')
            position = await seen('interrupted', position)

            // Typed while a line computes, and run once it is done.
            child.stdin.write('local n = 0 for i = 1, 2e7 do n = n + i end return n\r')
            await pause(100)
            child.stdin.write('"typed ahead"\r')
            position = await seen('200000010000000', position)
            // Once as it is echoed at the prompt, and once as the value it evaluates to.
            position = await seen('"typed ahead"', position)
            position = await seen('"typed ahead"', position)

            child.stdin.write('demoon.sleep(60000):await()\r')
            await pause(300)
            child.stdin.write('\x03')
            position = await seen('interrupted', position)

            child.stdin.write('.exit\r')
            const [code] = await once(child, 'exit')
            assert.equal(code, 0)
        },
    )

    it('has its dot commands', async () => {
        const result = await repl('.help\n.nope\n.exit\n"never"\n')
        assert.match(result.stdout, /\.exit {4}leave the REPL/)
        assert.match(result.stdout, /Invalid REPL keyword: \.nope/)
        assert.doesNotMatch(result.stdout, /never"\n/)
    })

    it('starts after the script with -i, with its globals', async () => {
        const result = await demoon(['-e', 'answer = 42', '-i'], { input: 'answer\n' })
        assert.match(result.stdout, /> 42\n/)
    })
})

describe('--watch', () => {
    it('restarts the script when a file it loaded changes', async (context) => {
        const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'demoon-watch-'))
        context.after(() => fs.rmSync(directory, { recursive: true, force: true }))
        fs.writeFileSync(path.join(directory, 'dependency.lua'), 'return 1')
        fs.writeFileSync(
            path.join(directory, 'app.lua'),
            'print("run " .. require("./dependency")) setInterval(function() end, 1000)',
        )

        const child = spawn(process.execPath, [cli, '--watch', 'app.lua'], {
            cwd: directory,
            env: { ...process.env, NO_COLOR: '1' },
            stdio: ['ignore', 'pipe', 'pipe'],
        })
        context.after(() => stop(child, 'SIGKILL'))

        let stdout = ''
        let stderr = ''
        child.stderr.setEncoding('utf8').on('data', (chunk) => (stderr += chunk))
        const seen = (text: string) =>
            new Promise<void>((resolve, reject) => {
                const timeout = setTimeout(
                    () => reject(new Error(`never saw "${text}" in:\n${stdout}\n${stderr}`)),
                    10_000,
                )
                const check = () => {
                    if (!stdout.includes(text)) return
                    clearTimeout(timeout)
                    child.stdout.off('data', check)
                    resolve()
                }
                child.stdout.on('data', check)
                check()
            })
        child.stdout.setEncoding('utf8').on('data', (chunk) => (stdout += chunk))

        await seen('run 1')
        fs.writeFileSync(path.join(directory, 'dependency.lua'), 'return 2')
        await seen('run 2')
        fs.writeFileSync(path.join(directory, 'app.lua'), 'print("run again " .. require("./dependency"))')
        await seen('run again 2')

        assert.match(stderr, /\[demoon\] dependency\.lua changed, restarting\.\.\./)
        assert.match(stderr, /\[demoon\] app\.lua changed, restarting\.\.\./)

        stop(child)
        const [code] = await once(child, 'exit')
        if (graceful) assert.equal(code, 0)
    })

    it('waits for a script that does not compile to be fixed, and follows JS files into what they load', async (context) => {
        const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'demoon-watch-'))
        context.after(() => fs.rmSync(directory, { recursive: true, force: true }))
        fs.writeFileSync(path.join(directory, 'leaf.cjs'), 'module.exports = "first"')
        fs.writeFileSync(path.join(directory, 'branch.cjs'), 'module.exports = require("./leaf.cjs")')
        fs.writeFileSync(path.join(directory, 'app.lua'), 'print("oops" ')

        const child = spawn(process.execPath, [cli, '--watch', 'app.lua'], {
            cwd: directory,
            env: { ...process.env, NO_COLOR: '1' },
            stdio: ['ignore', 'pipe', 'pipe'],
        })
        context.after(() => stop(child, 'SIGKILL'))

        let output = ''
        const seen = (text: string) =>
            new Promise<void>((resolve, reject) => {
                const timeout = setTimeout(() => reject(new Error(`never saw "${text}" in:\n${output}`)), 10_000)
                const check = () => {
                    if (!output.includes(text)) return
                    clearTimeout(timeout)
                    resolve()
                }
                child.stdout.on('data', check)
                child.stderr.on('data', check)
                check()
            })
        child.stdout.setEncoding('utf8').on('data', (chunk) => (output += chunk))
        child.stderr.setEncoding('utf8').on('data', (chunk) => (output += chunk))

        // The first run fails before it has loaded anything, and the watcher is still there.
        await seen('exited with code 1, waiting for changes')
        fs.writeFileSync(path.join(directory, 'app.lua'), 'print("loaded " .. require("./branch.cjs"))')
        await seen('loaded first')

        // leaf.cjs was never required from Lua: branch.cjs did that.
        fs.writeFileSync(path.join(directory, 'leaf.cjs'), 'module.exports = "second"')
        await seen('loaded second')

        stop(child)
        await once(child, 'exit')
    })

    it('needs a script', async () => {
        const result = await demoon(['--watch'])
        assert.equal(result.stderr, 'demoon: --watch needs a script file to run\n')
        assert.equal(result.code, 1)
    })
})

describe('the fixtures themselves', () => {
    it('are where the tests expect them', () => {
        assert.ok(fs.existsSync(fixture('cli', 'args.lua')))
    })
})
