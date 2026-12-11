/** Something to do before the script runs, in the order it was given on the command line. */
export type CliAction =
    | { type: 'eval'; code: string }
    | { type: 'require'; module: string; global: string }
    | { type: 'warnings' }

export interface CliOptions {
    actions: CliAction[]
    /** The script to run, or `-` for standard input. */
    script: string | undefined
    /** What follows the script on the command line. */
    scriptArgs: string[]
    /** What precedes it: the options, which Lua convention puts at negative indices of `arg`. */
    interpreterArgs: string[]
    interactive: boolean
    watch: boolean
    version: boolean
    help: boolean
}

/** A command line that makes no sense. Shown along with the usage. */
export class UsageError extends Error {
    override readonly name = 'UsageError'
}

export const USAGE = `usage: demoon [options] [script [args]]

Options:
  -e, --eval <code>      execute a string of Lua code
  -l, --require <mod>    require a module into a global of the same name
                         (or -l name=mod to choose the global)
  -i, --interactive      enter the REPL after running the script
  -w, --watch            restart the script when a file it loaded changes
  -W                     turn Lua warnings on
  -v, --version          show version information
  -h, --help             show this help
  --                     stop handling options
  -                      execute stdin and stop handling options

With no script and no -e, demoon starts the REPL, or runs stdin when it is not a terminal.`

const VALUE_OPTIONS: Record<string, 'eval' | 'require'> = {
    '-e': 'eval',
    '--eval': 'eval',
    '-l': 'require',
    '--require': 'require',
}

/** Splits `name=module` into its halves, and gives a plain module the global its last segment names. */
function requireAction(value: string): CliAction {
    const separator = value.indexOf('=')
    if (separator > 0) return { type: 'require', global: value.slice(0, separator), module: value.slice(separator + 1) }
    const name = value.replace(/^node:/, '').replace(/\.(lua|[cm]?[jt]s|json)$/, '')
    const global = name.split(/[\\/.]/).findLast((segment) => /^[A-Za-z_]\w*$/.test(segment))
    if (!global) throw new UsageError(`cannot name a global after '${value}', use -l name=${value}`)
    return { type: 'require', module: value, global }
}

/** Parses the arguments that follow the executable and the demoon entry point. */
export function parseArgs(argv: readonly string[]): CliOptions {
    const options: CliOptions = {
        actions: [],
        script: undefined,
        scriptArgs: [],
        interpreterArgs: [],
        interactive: false,
        watch: false,
        version: false,
        help: false,
    }

    let index = 0
    for (; index < argv.length; index++) {
        const argument = argv[index]!
        if (argument === '--') {
            index++
            break
        }
        if (argument === '-' || !argument.startsWith('-')) break

        const [flag, inline] = argument.startsWith('--') ? argument.split(/=(.*)/s, 2) : [argument, undefined]
        const valued = VALUE_OPTIONS[flag!]
        if (valued) {
            const value = inline ?? argv[++index]
            if (value === undefined) throw new UsageError(`'${flag}' needs an argument`)
            options.actions.push(valued === 'eval' ? { type: 'eval', code: value } : requireAction(value))
            continue
        }
        if (inline !== undefined) throw new UsageError(`'${flag}' takes no argument`)

        switch (flag) {
            case '-i':
            case '--interactive':
                options.interactive = true
                break
            case '-w':
            case '--watch':
                options.watch = true
                break
            case '-W':
                options.actions.push({ type: 'warnings' })
                break
            case '-v':
            case '--version':
                options.version = true
                break
            case '-h':
            case '--help':
                options.help = true
                break
            default:
                throw new UsageError(`unrecognized option '${argument}'`)
        }
    }

    options.interpreterArgs = argv.slice(0, index)
    options.script = argv[index]
    options.scriptArgs = argv.slice(index + 1)
    return options
}
