// A TypeScript module, loaded as it is: Node.js strips the types.
export type Scale = 'celsius' | 'fahrenheit'

export function convert(degrees: number, to: Scale): number {
    return to === 'fahrenheit' ? degrees * 1.8 + 32 : (degrees - 32) / 1.8
}
