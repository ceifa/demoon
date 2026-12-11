import fs from 'node:fs'
import { createRequire, isBuiltin, registerHooks } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

/**
 * How a resolved module is loaded:
 *
 * - `lua`: a Lua file, compiled and run by the prelude.
 * - `js`: anything Node's `require` loads: a builtin, CommonJS, an ES module, JSON, TypeScript.
 * - `esm`: a package that can only be reached with `import`, because its `exports` has no entry
 *   for `require`. Resolved by Node when it is imported.
 */
export type ModuleKind = 'lua' | 'js' | 'esm'

export interface ResolvedModule {
    kind: ModuleKind
    /** What the module is cached under: an absolute path, a builtin's name or an import specifier. */
    id: string
}

/** The extensions Node's own resolution does not try, in the order they are tried here. */
const EXTRA_EXTENSIONS = ['.mjs', '.cjs', '.ts', '.mts', '.cts']

const IMPORT_PREFIX = 'demoon-import:'

let hooksRegistered = false

/**
 * `import()` resolves a bare specifier from the module that contains the call, which is this one
 * and not the Lua file that asked. Node has no API to resolve with the `import` conditions from
 * somewhere else, so the request travels inside the specifier and a resolve hook puts the right
 * parent back.
 */
function importSpecifier(specifier: string, parentFile: string): string {
    if (!hooksRegistered) {
        hooksRegistered = true
        registerHooks({
            resolve(request, context, nextResolve) {
                if (!request.startsWith(IMPORT_PREFIX)) return nextResolve(request, context)
                const wanted = JSON.parse(decodeURIComponent(request.slice(IMPORT_PREFIX.length)))
                return nextResolve(wanted.specifier, { ...context, parentURL: wanted.parent })
            },
        })
    }
    const parent = pathToFileURL(parentFile).href
    return IMPORT_PREFIX + encodeURIComponent(JSON.stringify({ specifier, parent }))
}

function isFile(file: string): boolean {
    return fs.statSync(file, { throwIfNoEntry: false })?.isFile() ?? false
}

function isPathLike(name: string): boolean {
    return /^\.{1,2}([\\/]|$)/.test(name) || path.isAbsolute(name)
}

function errorCode(error: unknown): string | undefined {
    return typeof error === 'object' && error !== null ? (error as NodeJS.ErrnoException).code : undefined
}

/**
 * A builtin is cached under its name with the prefix, whichever way it was asked for. Under the
 * bare name it would be found, the next time, ahead of a Lua file of that name next to whoever
 * is asking then.
 */
function builtin(name: string): ResolvedModule {
    return { kind: 'js', id: name.startsWith('node:') ? name : `node:${name}` }
}

function insideNodeModules(file: string): boolean {
    return file.split(path.sep).includes('node_modules')
}

/**
 * Finds what `require(name)` means for the Lua file that called it, and loads the JS side of it.
 *
 * A name is looked up the way its shape suggests:
 *
 * - `./x`, `../x`, `/abs/x`: a path, relative to the requiring file. A Lua file (`x`, `x.lua`,
 *   `x/init.lua`) wins over a JS one (`x.js`, `x.json`, `x/index.js`, `x.ts`, ...).
 * - `node:x`: a Node.js builtin.
 * - anything else: a Lua module, with dots as directory separators, next to the requiring file,
 *   next to the entry script and then along `package.path`; then a Node.js builtin; then a
 *   package from `node_modules`, searched upwards from the requiring file.
 */
export class ModuleResolver {
    /** What the relative chunk names Lua reports are relative to. Fixed, unlike the process cwd. */
    readonly baseDir: string
    /** The directory of the entry script, searched for Lua modules after the requiring file's own. */
    entryDir: string | undefined
    /** Called with each local file loaded through `require`, for whoever wants to watch them. */
    onLoad: ((file: string) => void) | undefined

    private readonly requires = new Map<string, NodeJS.Require>()

    constructor(baseDir: string = process.cwd()) {
        this.baseDir = path.resolve(baseDir)
    }

    /** The absolute path behind a chunk name, as `debug.getinfo` reports it without its `@`. */
    absolute(source: string): string {
        return path.resolve(this.baseDir, source)
    }

    /**
     * The chunk name for a file: relative to the base directory when the file is inside it, so
     * that error messages stay short. Lua truncates a chunk name to 60 characters, which an
     * absolute path rarely fits in.
     */
    display(file: string): string {
        const relative = path.relative(this.baseDir, file)
        const outside = relative === '' || relative.startsWith('..') || path.isAbsolute(relative)
        // With forward slashes on every system, so that a message reads the same on all of them.
        return outside ? file : relative.split(path.sep).join('/')
    }

    resolve(name: string, parent: string | undefined, packagePath = ''): ResolvedModule {
        const resolved = this.find(name, this.parentFile(parent), packagePath)
        if (this.onLoad && path.isAbsolute(resolved.id) && !insideNodeModules(resolved.id)) {
            this.onLoad(resolved.id)
        }
        return resolved
    }

    /**
     * Loads a resolved JS module synchronously, as `require` does. Returns undefined for the one
     * thing that cannot be: an ES module graph with a top level await, which has to be imported.
     */
    requireSync(id: string, parent: string | undefined): { exports: unknown } | undefined {
        try {
            return { exports: this.requireFrom(this.parentFile(parent))(id) }
        } catch (error) {
            if (errorCode(error) === 'ERR_REQUIRE_ASYNC_MODULE') return undefined
            throw error
        }
    }

    /** Imports a resolved JS module, and resolves to its namespace. */
    importResolved(id: string): Promise<unknown> {
        const specifier = isBuiltin(id) || id.startsWith(IMPORT_PREFIX) ? id : pathToFileURL(id).href
        return import(specifier)
    }

    /** `import(name)` as the Lua file `parent` would write it: only JS, and always the namespace. */
    import(name: string, parent: string | undefined): Promise<unknown> {
        const parentFile = this.parentFile(parent)
        if (isBuiltin(name)) return import(name)
        if (/^[a-z][a-z\d+.-]*:/i.test(name) && !path.isAbsolute(name)) return import(name)
        if (isPathLike(name)) return import(pathToFileURL(path.resolve(path.dirname(parentFile), name)).href)
        return import(importSpecifier(name, parentFile))
    }

    /** A file in the directory requires are resolved from: the requiring file, or the cwd without one. */
    private parentFile(parent: string | undefined): string {
        return parent === undefined ? path.join(process.cwd(), '[demoon]') : this.absolute(parent)
    }

    private requireFrom(parentFile: string): NodeJS.Require {
        const directory = path.dirname(parentFile)
        let require = this.requires.get(directory)
        if (require === undefined) {
            require = createRequire(parentFile)
            this.requires.set(directory, require)
        }
        return require
    }

    private find(name: string, parentFile: string, packagePath: string): ResolvedModule {
        if (name.startsWith('node:')) {
            if (isBuiltin(name)) return builtin(name)
            throw new Error(`module '${name}' not found:\n\tno Node.js builtin module '${name}'`)
        }

        const tried: string[] = []
        const resolved = isPathLike(name)
            ? this.findPath(path.resolve(path.dirname(parentFile), name), parentFile, tried)
            : this.findBare(name, parentFile, packagePath, tried)
        if (resolved) return resolved

        throw new Error(`module '${name}' not found:${tried.map((entry) => `\n\t${entry}`).join('')}`)
    }

    private findPath(target: string, parentFile: string, tried: string[]): ResolvedModule | undefined {
        if (isFile(target)) return { kind: target.endsWith('.lua') ? 'lua' : 'js', id: target }
        tried.push(`no file '${target}'`)

        for (const candidate of [`${target}.lua`, path.join(target, 'init.lua')]) {
            if (isFile(candidate)) return { kind: 'lua', id: candidate }
            tried.push(`no file '${candidate}'`)
        }

        try {
            return { kind: 'js', id: this.requireFrom(parentFile).resolve(target) }
        } catch (error) {
            if (errorCode(error) !== 'MODULE_NOT_FOUND') throw error
        }
        for (const extension of EXTRA_EXTENSIONS) {
            if (isFile(target + extension)) return { kind: 'js', id: target + extension }
        }
        tried.push(`no Node.js module at '${target}'`)
        return undefined
    }

    private findBare(
        name: string,
        parentFile: string,
        packagePath: string,
        tried: string[],
    ): ResolvedModule | undefined {
        const parentDir = path.dirname(parentFile)
        const directories = [...new Set([parentDir, this.entryDir ?? parentDir])]

        // `require('helper.lua')` names a file, where the dots are not separators.
        const candidates = name.endsWith('.lua')
            ? [...directories, process.cwd()].map((directory) => path.resolve(directory, name))
            : [
                  ...directories.flatMap((directory) => [
                      path.join(directory, '?.lua'),
                      path.join(directory, '?', 'init.lua'),
                  ]),
                  ...packagePath.split(';').filter(Boolean),
              ].map((template) => path.resolve(template.replaceAll('?', name.replaceAll('.', path.sep))))

        for (const candidate of new Set(candidates)) {
            if (isFile(candidate)) return { kind: 'lua', id: candidate }
            tried.push(`no file '${candidate}'`)
        }

        if (isBuiltin(name)) return builtin(name)

        // From the requiring file first, then from where the program lives, for a Lua module that
        // was itself found outside the project.
        const origins = new Set([parentFile, ...directories.map((directory) => path.join(directory, '[demoon]'))])
        let importOnly: ResolvedModule | undefined
        for (const origin of origins) {
            try {
                return { kind: 'js', id: this.requireFrom(origin).resolve(name) }
            } catch (error) {
                const code = errorCode(error)
                if (code === 'ERR_PACKAGE_PATH_NOT_EXPORTED') {
                    importOnly ??= { kind: 'esm', id: importSpecifier(name, origin) }
                } else if (code !== 'MODULE_NOT_FOUND') {
                    throw error
                }
            }
        }
        if (importOnly) return importOnly

        tried.push(`no Node.js module '${name}' (looked up from '${parentDir}')`)
        return undefined
    }
}
