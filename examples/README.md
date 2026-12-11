# Examples

Programs written in Lua, each doing a real job with a handful of npm packages. They are meant to
be read as much as run: the comments say why things are done the way they are, and where the two
languages meet.

```sh
$ npm install            # in this directory: the packages the examples use, and demoon itself
$ npx demoon basics/tour.lua
```

From a checkout of the repository, run `npm install` at the root first: it builds demoon, which
this directory then links to.

| Example                        | Lines of Lua | What to look at                                                          |
| ------------------------------ | -----------: | ------------------------------------------------------------------------ |
| [basics](#basics)              |          330 | the bridge itself: values, classes, modules, promises, streams           |
| [tasks-api](#tasks-api)        |        1,050 | a layered Express application; errors and validation across the boundary |
| [bookmarks](#bookmarks)        |          300 | Hono, and JSX components written in Lua; a raised table as a form error  |
| [chat](#chat)                  |          510 | long-lived connections and events; Lua objects keyed by JS ones          |
| [blog](#blog)                  |          570 | calling into libraries that call back; a dev server with live reload     |
| [weather](#weather)            |          490 | a command line tool; concurrent requests; retries; record and replay     |
| [sales-report](#sales-report)  |          670 | streams in both directions; where the cost of crossing shows, and goes   |

Every example is exercised by [`test/examples.test.ts`](test/examples.test.ts), which is run with
`npm run test:examples` from the root of the repository.

## basics

Small programs, one idea each.

```sh
$ npx demoon basics/hello.lua Ada      # arguments, a Node.js module
$ npx demoon basics/tour.lua           # a guided tour: every section prints what it shows
$ npx demoon basics/modules/main.lua   # require: Lua, CommonJS, ES modules, TypeScript, JSON, npm
$ npx demoon basics/files.lua          # io and node:fs on the same disk; streams in a for loop
$ npx demoon basics/http-server.lua    # node:http, with handlers that await
```

## tasks-api

A task list behind a REST API: accounts, tokens, validation, filtering, pagination, statistics.

**express** · **node:sqlite** · **zod** · **jsonwebtoken** · **bcryptjs**

```sh
$ npx demoon tasks-api/main.lua               # serves on http://localhost:3000
$ npx demoon --watch tasks-api/main.lua       # ... and restarts when a file changes
$ npx demoon tasks-api/smoke.lua              # a client that goes through every route
$ DATABASE=tasks.db PORT=8000 npx demoon tasks-api/main.lua
```

```sh
$ curl -s localhost:3000/auth/register -H 'content-type: application/json' \
    -d '{"email":"ana@example.com","name":"Ana","password":"correct horse"}'
$ curl -s localhost:3000/tasks -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
    -d '{"title":"Write the report","priority":"high","tags":["work"]}'
$ curl -s 'localhost:3000/tasks?tag=work&sort=priority' -H "authorization: Bearer $TOKEN"
```

Worth reading:

- [`app.lua`](tasks-api/app.lua) puts the pieces together, and each piece is a Lua module that
  takes what it needs as an argument.
- [`http/errors.lua`](tasks-api/http/errors.lua): routes raise tables, `error(errors.notFound(...))`,
  and one handler turns whatever was raised, in either language, into a response. The table
  crosses Express and is a table again on the other side; and Express knows the handler is an
  error handler because the Lua function declares four parameters.
- [`routes/auth.lua`](tasks-api/routes/auth.lua): handlers that wait for bcrypt are `async`, and
  Express waits for the promise they return.
- [`repositories/tasks.lua`](tasks-api/repositories/tasks.lua): `nil` against `null` where it
  matters most, between "not sent" and "set to nothing", and SQL built from fixed lists.
- [`schemas.lua`](tasks-api/schemas.lua): zod schemas read almost the same as in TypeScript.

## bookmarks

A page of bookmarks rendered on the server, with tags to filter by and a form to add to it.

**hono** · **hono/jsx** · **@hono/node-server**

```sh
$ npx demoon bookmarks/main.lua               # then open http://localhost:8787
$ curl -s 'localhost:8787/api/bookmarks?tag=lua'
```

Worth reading:

- [`jsx.lua`](bookmarks/jsx.lua): JSX is a call underneath, and forty lines give that call a Lua
  shape, `h.li { class = 'done', 'text' }`: the named fields of a table are the props and the
  numbered ones are the children.
- [`views.lua`](bookmarks/views.lua): components are Lua functions from props to elements. Hono
  calls them, so a list in the props is a JS array by then, and `ipairs` walks it all the same.
- [`main.lua`](bookmarks/main.lua): handlers in the style of `fetch`, a middleware that awaits the
  rest of the chain, and a form whose validation raises a table that `onError` renders from.

## chat

A chat server with rooms, nicknames, history, slash commands, a rate limit and a heartbeat, and a
page to use it from.

**ws** · **node:http** · **chalk**

```sh
$ npx demoon chat/server.lua     # then open http://localhost:8080 in two windows
$ npx demoon chat/bots.lua       # three bots hold a scripted conversation, and check it
$ npx demoon chat/bots.lua ws://localhost:8080     # ... against a server that is already up
```

Worth reading:

- [`server.lua`](chat/server.lua): a client is a Lua object with a metatable around a JS socket;
  rooms are Lua tables keyed by those objects. The file is a module and a program at once,
  through `demoon.main == __filename`.
- [`bots.lua`](chat/bots.lua): `Bot:expect` turns "the next message of this kind" into something
  to await, with a timeout from `Promise.race`.

## blog

A static site generator: Markdown with front matter in, a website with a feed and a sitemap out.
The posts it builds are about demoon.

**marked** · **marked-highlight** · **marked-gfm-heading-id** · **highlight.js** · **gray-matter** · **handlebars**

```sh
$ npx demoon blog/build.lua                 # writes blog/dist
$ npx demoon blog/build.lua --serve         # serves it, rebuilds on changes, reloads the page
$ npx demoon blog/build.lua --drafts --out /tmp/site
```

Worth reading:

- [`lib/markdown.lua`](blog/lib/markdown.lua): marked calls a Lua function for every code block,
  which calls highlight.js.
- [`lib/templates.lua`](blog/lib/templates.lua): Handlebars helpers in Lua, one of which needs
  `this` and gets it through `demoon.method`.
- [`lib/content.lua`](blog/lib/content.lua): a date in YAML arrives as a JS `Date` and is used
  as one.
- [`lib/feed.lua`](blog/lib/feed.lua): no package at all. Lua is good at strings.
- [`lib/server.lua`](blog/lib/server.lua): a development server with live reload over
  server-sent events, in a hundred lines.

## weather

The weather on the command line, from [Open-Meteo](https://open-meteo.com), which is free and
needs no key.

**commander** · **chalk** · **cli-table3** · `fetch`

```sh
$ npx demoon weather/weather.lua now Lisbon
$ npx demoon weather/weather.lua forecast "São Paulo" --days 5 --units imperial
$ npx demoon weather/weather.lua compare Lisbon Reykjavik Tokyo Nairobi
$ npx demoon weather/weather.lua now Lisbon --json
$ npx demoon weather/weather.lua now Lisbon --replay weather/fixtures    # no network needed
```

Worth reading:

- [`weather.lua`](weather/weather.lua): commander actions are `async` functions; `compare`
  starts one task per place before awaiting any.
- [`api.lua`](weather/api.lua): timeouts with `AbortSignal`, retries with `pcall` around an
  await, and responses that can be recorded to a directory and replayed from it.
- [`render.lua`](weather/render.lua): a sparkline in eight lines of Lua.

## sales-report

A year of orders for a shop that does not exist: made up, written to CSV, read back, added up and
reported three ways.

**@faker-js/faker** · **csv-stringify** · **csv-parse** · **date-fns** · **lodash** · **asciichart** · **cli-table3** · **chalk**

```sh
$ npx demoon sales-report/main.lua                           # 6,000 orders
$ npx demoon sales-report/main.lua --orders 50000 --seed 7   # a bigger year, and a different one
$ npx demoon sales-report/main.lua --input orders.csv        # a file of your own
```

It prints a report with tables and charts, and writes `report.md`, `summary.json` and
`monthly.csv` next to the orders in `sales-report/out`.

Worth reading:

- [`main.lua`](sales-report/main.lua): the CSV is parsed as a stream and read with
  `demoon.each`, one record at a time.
- [`generate.lua`](sales-report/generate.lua): writing to a stream and waiting for it to drain;
  and `weighted`, which is the difference between four seconds and four tenths of one.
- [`analysis.lua`](sales-report/analysis.lua): the aggregation is plain Lua tables.
- [`report.lua`](sales-report/report.lua): `Intl.NumberFormat` from Lua; a JSON replacer written
  in Lua that makes the output stable.
