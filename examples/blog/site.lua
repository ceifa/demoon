-- What the templates know about the site as a whole.
return {
    title = 'Moonlit Notes',
    description = 'Notes on running Lua where the JavaScript lives.',
    author = 'The demoon examples',
    -- Where the site will be published. Feeds and sitemaps need absolute addresses.
    url = os.getenv('SITE_URL') or 'https://example.com',
    language = 'en',
}
