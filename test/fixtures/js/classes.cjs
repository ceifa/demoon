class Animal {
    #sound
    static count = 0
    static create(name) {
        return new Animal(name, 'generic')
    }
    constructor(name, sound) {
        this.name = name
        this.#sound = sound
        Animal.count++
    }
    speak() {
        return `${this.name} says ${this.#sound}`
    }
    get loud() {
        return this.#sound.toUpperCase()
    }
}

function callable(value) {
    return `called with ${value}`
}
callable.helper = () => 'helper'
callable.version = '1.2.3'

const builder = Object.setPrototypeOf((text) => `[${text}]`, {
    get bold() {
        return (text) => `**${text}**`
    },
})

module.exports = {
    Animal,
    callable,
    builder,
    getAnimal: () => Animal,
    getCallable: () => callable,
    getBuilder: () => builder,
    getPlain: () => (value) => value + 1,
    same: (a, b) => a === b,
    kind: (value) => typeof value,
    arity: (fn) => fn.length,
    callOn: (receiver, fn, ...args) => fn.apply(receiver, args),
    callTwice: (fn) => [fn(1), fn(2)],
    callLater: (fn, ms) => new Promise((resolve) => setTimeout(() => resolve(fn()), ms)),
    fail: () => {
        throw new RangeError('out of range')
    },
    rejects: () => Promise.reject(new Error('rejected')),
    nullish: () => null,
    undef: () => undefined,
    echo: (...args) => args,
    describe: (...args) => args.map((value) => (value === undefined ? 'undefined' : value === null ? 'null' : typeof value)),
    describeResult: (fn, ...args) => {
        const result = fn(...args)
        return result === undefined ? 'undefined' : result === null ? 'null' : typeof result
    },
    withDefault: (value = 'default') => value,
    countTo: function* (limit) {
        for (let value = 1; value <= limit; value++) yield value
    },
    slowly: (values, log) => ({
        async *[Symbol.asyncIterator]() {
            try {
                for (const value of values) {
                    await new Promise((resolve) => setTimeout(resolve, 1))
                    yield value
                }
            } finally {
                log.push('released')
            }
        },
    }),
}
