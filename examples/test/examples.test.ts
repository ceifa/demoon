// Runs every example that needs no network, the way a person would, and checks what it does.
// The examples have dependencies of their own: `npm install` in this directory comes first.

import assert from 'node:assert/strict'
import { type ChildProcess, spawn } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it, type TestContext } from 'node:test'
import { cli, demoon, graceful, stop } from '../../test/helpers.ts'

const examples = path.join(import.meta.dirname, '..')
const json = async (response: Promise<Response> | Response): Promise<any> => (await response).json()
const run = (args: string[], env: NodeJS.ProcessEnv = {}) => demoon(args, { cwd: examples, env })

function temporaryDirectory(context: TestContext): string {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'demoon-examples-'))
    context.after(() => fs.rmSync(directory, { recursive: true, force: true }))
    return directory
}

/** Starts an example that serves something, and resolves to its address once it has printed it. */
async function serve(context: TestContext, args: string[], env: NodeJS.ProcessEnv = {}) {
    const child: ChildProcess = spawn(process.execPath, [cli, ...args], {
        cwd: examples,
        env: { ...process.env, NO_COLOR: '1', PORT: '0', ...env },
        stdio: ['ignore', 'pipe', 'pipe'],
    })
    context.after(() => stop(child, 'SIGKILL'))

    let output = ''
    child.stderr!.setEncoding('utf8').on('data', (chunk) => (output += chunk))
    const port = await new Promise<number>((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error(`the server never said where it is:\n${output}`)), 10_000)
        child.on('exit', (code) => reject(new Error(`the server exited with ${code}:\n${output}`)))
        child.stdout!.setEncoding('utf8').on('data', (chunk) => {
            output += chunk
            const [, found] = /localhost:(\d+)/.exec(output) ?? []
            if (found) {
                clearTimeout(timeout)
                resolve(Number(found))
            }
        })
    })

    return {
        url: `http://localhost:${port}`,
        port,
        output: () => output,
        /** Asks the server to stop, and resolves to how it ended: 0 wherever it could be asked. */
        stop: async (signal: NodeJS.Signals = 'SIGINT') => {
            child.removeAllListeners('exit')
            stop(child, signal)
            const [code] = await once(child, 'exit')
            return graceful ? (code as number | null) : 0
        },
    }
}

describe('basics', () => {
    it('hello.lua greets whoever it is told to', async () => {
        const result = await run(['basics/hello.lua', 'Ada'])
        assert.match(result.stdout, /^Hello, Ada!\nThis is Lua 5\.5 on Node\.js v\d+/)
        assert.equal(result.code, 0)
    })

    it('modules/main.lua requires Lua, CommonJS, ES modules, TypeScript, JSON and packages', async () => {
        const result = await run(['basics/modules/main.lua'])
        assert.equal(result.stderr, '')
        assert.equal(
            result.stdout,
            [
                'Olá, Lua!',
                'this file is\tmain.lua\tin\tmodules',
                'chalk says colours are off',
                'a circle of radius 2 has area 12.57',
                'the hypotenuse of 3 and 4 is\t5',
                'creme-brulee-a-la-carte',
                'separator:\t-\tsame function:\ttrue',
                '21°C is 69.8°F',
                'modules\t3\tLua\ttrue',
                'same module:\ttrue',
                'resolves to:\ttemperature.ts',
                '',
            ].join('\n'),
        )
    })

    it('tour.lua goes through every section', async () => {
        const result = await run(['basics/tour.lua'])
        assert.equal(result.stderr, '')
        assert.equal(result.code, 0)
        for (const expected of [
            '== Globals ==',
            "console.log takes Lua values: [ 1, 2, 3 ] { language: 'Lua' }",
            'Map:\t42\t1\ttrue\tobject',
            'length:\t3\tfirst:\ta\tjoined:\ta+b+c',
            'email is null:\ttrue\t  phone is nil:\ttrue',
            '{"email":null}',
            'one\t->\t1',
            'sorted by a Lua comparator:\t1 3 5 8',
            'listeners left:\t0',
            'false\tENOENT\ttrue',
            'false\tbasics/tour.lua:103: raised in Lua',
            'the fastest:\thare',
            'the timer awaited',
            '1088 bytes gzip to 48, and back to 1088',
        ]) {
            assert.ok(result.stdout.includes(expected), `expected the tour to print ${JSON.stringify(expected)}`)
        }
    })

    it('files.lua reads, compresses and restores a file', async () => {
        const result = await run(['basics/files.lua'])
        assert.match(result.stdout, /^files\.lua: \d+ lines, \d+ words/)
        assert.match(result.stdout, /the copy starts with 1f 8b/)
        assert.match(result.stdout, /restored correctly:\ttrue\n$/)
    })

    it('http-server.lua answers its routes, the slow ones too', async (context) => {
        const server = await serve(context, ['basics/http-server.lua'])

        const home = await json(fetch(server.url))
        assert.equal(home.message, 'Hello from Lua')
        assert.deepEqual(home.routes.toSorted(), ['GET /', 'GET /countdown', 'GET /time', 'POST /echo'])

        const [countdown, echo] = await Promise.all([
            fetch(`${server.url}/countdown`).then((response) => response.text()),
            json(fetch(`${server.url}/echo`, { method: 'POST', body: 'three small words' })),
        ])
        assert.equal(countdown, '3...\n2...\n1...\nliftoff\n')
        assert.deepEqual(echo, { length: 17, upper: 'THREE SMALL WORDS', words: 3 })

        const missing = await fetch(`${server.url}/nowhere`)
        assert.equal(missing.status, 404)

        assert.equal(await server.stop(), 0)
    })
})

describe('bookmarks', () => {
    it('main.lua renders its pages with components, and takes a form', async (context) => {
        const server = await serve(context, ['bookmarks/main.lua'])
        const form = (fields: Record<string, string>) =>
            fetch(`${server.url}/bookmarks`, { method: 'POST', body: new URLSearchParams(fields), redirect: 'manual' })

        const home = await fetch(server.url)
        assert.equal(home.headers.get('content-type'), 'text/html; charset=UTF-8')
        assert.match(home.headers.get('server-timing') ?? '', /^app;dur=[\d.]+$/)
        const page = await home.text()
        assert.match(
            page,
            /^<!doctype html><html lang="en"><head><meta charset="utf-8"\/><title>All · bookmarks<\/title>/,
        )
        assert.match(page, /<a href="https:\/\/www\.lua\.org\/manual\/5\.5\/">Lua 5\.5 reference manual<\/a>/)
        // The style sheet is the one thing on the page that is not escaped.
        assert.match(page, /<style>[^<]*h1 > a \{/)

        const tagged = await (await fetch(`${server.url}/?tag=lua`)).text()
        assert.match(tagged, /<title>#lua · bookmarks<\/title>/)
        assert.match(tagged, /<a class="tag active" href="\/\?tag=lua">#lua<\/a>/)
        assert.doesNotMatch(tagged, /nodejs\.org/)

        // A table raised in a handler that awaits is the table the error handler renders from.
        const refused = await form({ url: 'not an address', title: '<script>' })
        assert.equal(refused.status, 422)
        const again = await refused.text()
        assert.match(again, /<p class="error">That does not look like the address of a web page\.<\/p>/)
        assert.match(again, /value="not an address"/)
        assert.match(again, /value="&lt;script&gt;"/)

        const added = await form({ url: 'https://example.com/', title: 'An <em>example</em>', tags: 'Test, two-words' })
        assert.equal(added.status, 303)
        assert.equal(added.headers.get('location'), '/')
        assert.match(await (await fetch(server.url)).text(), />An &lt;em&gt;example&lt;\/em&gt;<\/a>/)
        assert.deepEqual(await json(fetch(`${server.url}/api/bookmarks?tag=two-words`)), {
            count: 1,
            bookmarks: [
                { id: 4, url: 'https://example.com/', title: 'An <em>example</em>', tags: ['test', 'two-words'] },
            ],
        })

        const removed = await fetch(`${server.url}/bookmarks/4/delete`, { method: 'POST', redirect: 'manual' })
        assert.equal(removed.status, 303)
        assert.deepEqual(await json(fetch(`${server.url}/api/bookmarks?tag=test`)), { count: 0, bookmarks: [] })

        const missing = await fetch(`${server.url}/nowhere`)
        assert.equal(missing.status, 404)
        assert.match(await missing.text(), /<p>Nothing lives at \/nowhere\.<\/p>/)

        assert.equal(await server.stop(), 0)
    })
})

describe('tasks-api', () => {
    it('smoke.lua goes through every route of the API', async () => {
        const result = await run(['tasks-api/smoke.lua'])
        assert.equal(result.stderr, '')
        assert.match(result.stdout, /\n19 passed, 0 failed\n$/)
        assert.equal(result.code, 0)
    })

    it('main.lua serves, keeps its data in a file and shuts down when asked', async (context) => {
        const database = path.join(temporaryDirectory(context), 'tasks.db')
        const contentType = { 'content-type': 'application/json' }

        const first = await serve(context, ['tasks-api/main.lua'], { DATABASE: database })
        const registration = await fetch(`${first.url}/auth/register`, {
            method: 'POST',
            headers: contentType,
            body: JSON.stringify({ email: 'ana@example.com', name: 'Ana', password: 'correct horse' }),
        })
        assert.equal(registration.status, 201)
        const { token } = await json(registration)
        const headers = { ...contentType, authorization: `Bearer ${token}` }
        const created = await fetch(`${first.url}/tasks`, {
            method: 'POST',
            headers,
            body: JSON.stringify({ title: 'Persist' }),
        })
        assert.equal(created.status, 201)
        assert.equal(await first.stop('SIGTERM'), 0)
        // Every request was logged, and so was the reason for stopping.
        assert.match(first.output(), /POST \/auth\/register 201 .+\n.+POST \/tasks 201 /)
        if (graceful) assert.match(first.output(), /SIGTERM received, shutting down/)

        // A second server on the same file finds what the first one stored.
        const second = await serve(context, ['tasks-api/main.lua'], { DATABASE: database })
        const list = await json(fetch(`${second.url}/tasks`, { headers }))
        assert.equal(list.total, 1)
        assert.equal(list.tasks[0].title, 'Persist')
        assert.equal(await second.stop(), 0)
    })
})

describe('chat', () => {
    it('bots.lua holds the conversation it expects', async () => {
        const result = await run(['chat/bots.lua'])
        assert.equal(result.stderr, '')
        assert.match(result.stdout, /The conversation went as expected\.\n$/)
        assert.equal(result.code, 0)
    })

    it('server.lua serves the page and relays messages between sockets', async (context) => {
        const server = await serve(context, ['chat/server.lua'])

        const page = await fetch(server.url)
        assert.equal(page.headers.get('content-type'), 'text/html; charset=utf-8')
        assert.match(await page.text(), /<title>demoon chat<\/title>/)
        assert.equal((await fetch(`${server.url}/..%2fserver.lua`)).status, 404)

        const connect = async (nick: string) => {
            const socket = new WebSocket(`ws://localhost:${server.port}`)
            const events: any[] = []
            const waiting: Array<{ type: string; resolve: (event: any) => void }> = []
            socket.addEventListener('message', ({ data }) => {
                const event = JSON.parse(String(data))
                const index = waiting.findIndex((waiter) => waiter.type === event.type)
                if (index === -1) events.push(event)
                else waiting.splice(index, 1)[0]!.resolve(event)
            })
            const next = (type: string) =>
                new Promise<any>((resolve) => {
                    const index = events.findIndex((event) => event.type === type)
                    if (index === -1) waiting.push({ type, resolve })
                    else resolve(events.splice(index, 1)[0])
                })
            await once(socket, 'open')
            socket.send(JSON.stringify({ type: 'join', nick, room: 'test' }))
            await next('welcome')
            return { socket, next, say: (text: string) => socket.send(JSON.stringify({ type: 'say', text })) }
        }

        const ada = await connect('ada')
        const grace = await connect('grace')
        assert.deepEqual((await ada.next('joined')).members, ['ada', 'grace'])

        ada.say('hello from a test')
        const heard = await grace.next('message')
        assert.equal(heard.from, 'ada')
        assert.equal(heard.text, 'hello from a test')

        ada.socket.close()
        assert.deepEqual((await grace.next('left')).members, ['grace'])
        grace.socket.close()
        await server.stop()
    })
})

describe('blog', () => {
    it('build.lua turns the content into a site', async (context) => {
        const out = temporaryDirectory(context)
        const result = await run(['blog/build.lua', '--out', out])
        assert.equal(result.stderr, '')
        assert.match(result.stdout, /^Built 4 posts, 1 pages and 5 tags into 14 files/)

        const read = (...segments: string[]) => fs.readFileSync(path.join(out, ...segments), 'utf8')
        const index = read('index.html')
        assert.match(index, /<title>Moonlit Notes<\/title>/)
        // Newest first.
        assert.ok(index.indexOf('A site generator in an afternoon') < index.indexOf('Why run Lua on Node.js at all'))
        assert.doesNotMatch(index, /Notes that are not ready/)

        const post = read('posts', 'tables-arrays-and-null', 'index.html')
        assert.match(post, /<time datetime="2026-11-20">November 20, 2026<\/time>/)
        assert.match(post, /<h2 id="one-table-two-types">One table, two types<\/h2>/)
        assert.match(post, /<li class="level-3"><a href="#the-other-direction">/)
        assert.match(post, /<span class="hljs-string">/)
        // The layout indents what it wraps, but never what is inside a <pre>.
        assert.match(post, /\n<pre><code class="hljs language-lua">JSON\.stringify\(\{ <span/)
        assert.match(post, /rel="prev" href="\/posts\/await-without-colors\/"/)

        assert.match(read('tags', 'lua', 'index.html'), /4 posts with this tag/)
        assert.match(read('feed.xml'), /<entry>\n    <title>A site generator in an afternoon<\/title>/)
        assert.equal(read('sitemap.xml').match(/<url>/g)?.length, 11)
        assert.ok(fs.existsSync(path.join(out, 'style.css')))
    })

    it('includes the drafts when asked', async (context) => {
        const out = temporaryDirectory(context)
        const result = await run(['blog/build.lua', '--drafts', '-o', out])
        assert.match(result.stdout, /^Built 5 posts, 1 pages and 6 tags/)
        assert.ok(fs.existsSync(path.join(out, 'posts', 'draft-notes', 'index.html')))
    })

    it('serves the site and reloads the pages when a source changes', async (context) => {
        const out = temporaryDirectory(context)
        const server = await serve(context, ['blog/build.lua', '--serve', '--port', '0', '--out', out])

        const page = await (await fetch(server.url)).text()
        assert.match(page, /new EventSource\('\/__reload'\)/)
        assert.equal((await fetch(`${server.url}/nothing/`)).status, 404)

        const stream = await fetch(`${server.url}/__reload`)
        const reader = stream.body!.pipeThrough(new TextDecoderStream()).getReader()
        const source = path.join(examples, 'blog', 'static', 'style.css')
        fs.utimesSync(source, new Date(), new Date())

        let received = ''
        while (!received.includes('event: reload')) {
            const { value, done } = await reader.read()
            assert.equal(done, false, 'the stream ended before a reload was announced')
            received += value
        }
        await reader.cancel()
        assert.match(server.output(), /style\.css changed\nBuilt 4 posts/)
        await server.stop()
    })
})

describe('weather', () => {
    const weather = (...args: string[]) => run(['weather/weather.lua', ...args, '--replay', 'weather/fixtures'])

    it('reports the weather from recorded responses', async () => {
        const now = await weather('now', 'Lisbon')
        assert.equal(now.stderr, '')
        assert.match(now.stdout, /^Lisbon, Lisbon District, Portugal \(38\.73, -9\.15, Europe\/Lisbon\)\n/)
        assert.match(now.stdout, /Next 24 hours {2}[▁▂▃▄▅▆▇█]{24} /)

        // No colours asked for, so none in the output: not from chalk, and not from the tables.
        const escape = String.fromCharCode(27)
        assert.equal(now.stdout.includes(escape), false)

        const forecast = await weather('forecast', 'São Paulo', '--days', '3')
        assert.equal(forecast.stdout.includes(escape), false)
        assert.match(forecast.stdout, /│ Day\s+│ Conditions\s+│\s+Low │\s+High │/)
        assert.equal(forecast.stdout.match(/°C │/g)?.length, 6)

        const compare = await weather('compare', 'Reykjavik', 'Lisbon', 'São Paulo')
        const order = ['São Paulo', 'Lisbon', 'Reykjavik'].map((place) => compare.stdout.indexOf(`│ ${place}`))
        assert.deepEqual(
            order,
            order.toSorted((a, b) => a - b),
            'the warmest place comes first',
        )
    })

    it('prints data with --json and converts with --units', async () => {
        const data = JSON.parse((await weather('now', 'Reykjavik', '--json')).stdout)
        assert.equal(data.place.name, 'Reykjavik')
        assert.equal(data.units.temperature, '°C')
        assert.equal(data.hours.length, 24)

        const imperial = await weather('forecast', 'Lisbon', '-u', 'imperial')
        assert.match(imperial.stdout, /°F/)
    })

    it('explains what went wrong, and exits with 1', async () => {
        const unknown = await weather('now', 'Atlantis')
        assert.equal(unknown.stderr, 'weather: there is no recording of geocode-atlantis.json in weather/fixtures\n')
        assert.equal(unknown.code, 1)

        const invalid = await weather('forecast', 'Lisbon', '--days', '40')
        assert.match(invalid.stderr, /needs a whole number from 1 to 16/)
        assert.equal(invalid.code, 1)

        const help = await run(['weather/weather.lua', '--help'])
        assert.match(help.stdout, /^Usage: weather \[options\] \[command\]/)
        assert.equal(help.code, 0)
    })
})

describe('sales-report', () => {
    it('generates a year of orders, reads it back and writes the report', async (context) => {
        const out = temporaryDirectory(context)
        const result = await run(['sales-report/main.lua', '--orders', '800', '--out', out])
        assert.equal(result.stderr, '')
        assert.equal(result.code, 0)
        assert.match(result.stdout, /^Generated 800 orders into /)
        assert.match(result.stdout, /Read 800 rows/)
        for (const heading of [
            'Overview',
            'Revenue by month',
            'Revenue by category',
            'Top products',
            'Best customers',
        ]) {
            assert.ok(result.stdout.includes(`\n${heading}\n`), `expected a section called ${heading}`)
        }

        const orders = fs.readFileSync(path.join(out, 'orders.csv'), 'utf8').trimEnd().split('\n')
        assert.equal(orders.length, 801)
        assert.equal(
            orders[0],
            'order_id,date,customer_id,customer,country,product,category,quantity,unit_price,discount,channel,status',
        )
        assert.match(orders[1]!, /^O000001,2025-\d\d-\d\d,C\d{4},/)

        const summary = JSON.parse(fs.readFileSync(path.join(out, 'summary.json'), 'utf8'))
        assert.equal(summary.rows, 800)
        assert.equal(summary.months.length, 12)
        assert.equal(
            summary.orders + summary.cancelled + Math.round(summary.refundRate * (summary.rows - summary.cancelled)),
            800,
        )
        const monthly = summary.months.reduce((total: number, month: { revenue: number }) => total + month.revenue, 0)
        assert.ok(Math.abs(monthly - summary.revenue) < 0.01, 'the months add up to the total')
        assert.ok(Array.isArray(summary.products) && summary.products.length === 10)

        assert.match(
            fs.readFileSync(path.join(out, 'report.md'), 'utf8'),
            /^# Sales report\n\n800 orders read from `orders\.csv`/,
        )
        const csv = fs.readFileSync(path.join(out, 'monthly.csv'), 'utf8').trimEnd().split('\n')
        assert.equal(csv[0], 'month,orders,units,revenue,average_order,growth')
        assert.equal(csv.length, 13)
    })

    it('tells the same story for the same seed, and reads a file it is given', async (context) => {
        const first = temporaryDirectory(context)
        const second = temporaryDirectory(context)
        await run(['sales-report/main.lua', '-q', '-n', '300', '-s', '7', '-o', first])
        // The second run is given the orders of the first instead of making up its own.
        const result = await run(['sales-report/main.lua', '-q', '-i', path.join(first, 'orders.csv'), '-o', second])
        assert.equal(result.stdout, '')
        assert.equal(
            fs.readFileSync(path.join(second, 'summary.json'), 'utf8'),
            fs.readFileSync(path.join(first, 'summary.json'), 'utf8'),
        )
        assert.equal(fs.existsSync(path.join(second, 'orders.csv')), false)
    })
})
