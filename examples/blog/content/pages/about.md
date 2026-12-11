---
title: About
---

This site is the output of a program written in Lua.

The program reads a directory of Markdown files, turns each one into a page with a handful of
npm packages, and writes the result to disk. It is one of the examples that come with
[demoon](https://github.com/ceifa/demoon), a runtime that lets Lua code `require` anything Node.js
can load.

Everything you are reading was built by `build.lua`:

| Step                | Done by                  |
| ------------------- | ------------------------ |
| Front matter        | `gray-matter`            |
| Markdown            | `marked`                 |
| Code highlighting   | `highlight.js`           |
| Templates           | `handlebars`             |
| Feed and sitemap    | forty lines of plain Lua |
