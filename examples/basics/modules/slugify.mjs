// An ES module with a default export, which is what `require` gives Lua.
export default function slugify(text) {
    return text
        .normalize('NFD')
        .replace(/\p{Diacritic}/gu, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '')
}

// Named exports next to a default one are reached with `import()`.
export const separator = '-'
