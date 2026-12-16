// Optional read-only test against a server running the installed plugin.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const server = process.env.JELLYFIN_URL;
test('Jellyfin serves exactly one versioned copy of the bundled player', { skip: !server }, async () => {
    const root = new URL(server.replace(/\/*$/, '/'));
    const expected = fs.readFileSync(path.resolve(__dirname, '../better-subtitle-sync.user.js'), 'utf8');
    for (const name of ['web/', 'web/index.html']) {
        const page = await fetch(new URL(name, root), { headers: { 'If-None-Match': '*' } });
        assert.equal(page.status, 200);
        const html = await page.text();
        const tags = [...html.matchAll(/<script [^>]*src="([^"]*BetterSubtitleSync\/player\.js\?v=[\d.]+)"/g)];
        assert.equal(tags.length, 1);
        const script = new URL(tags[0][1], page.url);
        assert.equal(script.pathname, new URL('BetterSubtitleSync/player.js', root).pathname);
        assert.equal(script.origin, root.origin);
        const response = await fetch(script);
        assert.equal(response.status, 200);
        assert.match(response.headers.get('content-type'), /javascript/);
        assert.equal((await response.text()).replaceAll('\r\n', '\n'), expected.replaceAll('\r\n', '\n'));
    }
});
