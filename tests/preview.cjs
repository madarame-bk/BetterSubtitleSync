const { chromium, webkit } = require('playwright');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const { resolve } = require('node:path');
const test = require('node:test');

test('sync, adjust, reset and cancel without seeking', async t => {
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ hasTouch: true });
    page.setDefaultTimeout(4000);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    const button = page.locator('#bss-subtitle-sync');
    const picker = page.locator('#bss-picker');
    const selection = picker.locator('[aria-selected=true]');
    const cue = i => page.locator('video').evaluate((v, i) => v.textTracks[0].cues[i].startTime, i);
    const closed = () => picker.waitFor({ state: 'detached' });
    await page.goto(pathToFileURL(resolve(__dirname, '../demo/index.html')).href);
    assert.equal(await selection.textContent(), 'There’s a light in the valley.');
    assert.equal(await picker.locator('output').innerText(), '-1.25 s');
    assert.equal(await picker.locator('h2, p').count(), 0);
    assert.equal(await button.isVisible(), false);
    await picker.getByText('I thought we were alone.').tap();
    await closed();
    assert.equal(await button.isVisible(), true);
    assert.equal(await cue(14), 53.5);
    await button.click();
    assert.equal(await selection.textContent(), 'I thought we were alone.');
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('Enter');
    await closed();
    assert.equal(await cue(13), 53.5);
    await button.click();
    await page.keyboard.press('End');
    assert.equal(await selection.textContent(), 'We’re on our way.');
    await page.keyboard.press('Escape');
    await closed();
    assert.equal(await cue(13), 53.5);
    await button.click();
    await picker.locator('.reset').click();
    await closed();
    assert.equal(await cue(13), 52.25);
    assert.deepEqual(await page.locator('video').evaluate(v => [v.currentTime, v.paused]), [53.5, true]);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator('.btnSubtitles').tap();
    await button.tap();
    assert.match(await picker.locator('.message').innerText(), /Choose a text subtitle/);
    await picker.locator('.close').tap();
    await closed();
    await page.locator('.btnSubtitles').tap();
    await button.tap();
    await page.setViewportSize({ width: 844, height: 390 });
    await picker.locator('.wheel').hover();
    await page.mouse.wheel(0, 130);
    await page.waitForFunction(() => document.getElementById('bss-picker').shadowRoot
        .querySelector('[aria-selected=true]').id !== 'line-13');
    await picker.locator('.check').click();
    await closed();
    assert.ok(await cue(13) < 52.25);
    assert.deepEqual(errors, []);
});

test('WebKit opens the preview and syncs to the paused frame on tap', async t => {
    const browser = await webkit.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    page.setDefaultTimeout(8000);
    await page.goto(pathToFileURL(resolve(__dirname, '../demo/index.html')).href);
    assert.equal(await page.locator('[aria-selected=true]').textContent(), 'There’s a light in the valley.');
    const time = await page.locator('video').evaluate(v => v.currentTime);
    await page.getByText('I thought we were alone.').tap();
    await page.locator('#bss-picker').waitFor({ state: 'detached' });
    const start = await page.locator('video').evaluate(v => v.textTracks[0].cues[14].startTime);
    assert.ok(Math.abs(start - time) <= .001);
});

test('swiping moves the dialogue without applying a line until tapped', async t => {
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ isMobile: true, hasTouch: true });
    const client = await page.context().newCDPSession(page);
    const selected = page.locator('#bss-picker [aria-selected=true]');
    const swipe = (type, y) => client.send('Input.dispatchTouchEvent', {
        type, touchPoints: type === 'touchEnd' ? [] : [{ x: 128, y }]
    });
    page.setDefaultTimeout(4000);
    for (const [width, height] of [[390, 844], [844, 390]]) {
        await page.setViewportSize({ width, height });
        await page.goto(pathToFileURL(resolve(__dirname, '../demo/index.html')).href);
        assert.equal(await selected.getAttribute('id'), 'line-13');
        const start = Math.round(height * .64);
        await swipe('touchStart', start);
        for (let step = 1; step <= 8; step++) {
            await swipe('touchMove', start - 14 * step);
        }
        await page.waitForTimeout(120);
        await swipe('touchEnd');
        await page.waitForFunction(() => {
            const row = document.querySelector('#bss-picker')?.shadowRoot.querySelector('[aria-selected=true]');
            if (!row || row.id === 'line-13') return false;
            const rect = row.getBoundingClientRect();
            return Math.abs(rect.y + rect.height / 2 - innerHeight / 2) < 2;
        });
        const index = Number((await selected.getAttribute('id')).slice(5));
        assert.ok(index > 13);
        await selected.tap();
        await page.locator('#bss-picker').waitFor({ state: 'detached' });
        assert.equal(await page.locator('video').evaluate((v, i) => v.textTracks[0].cues[i].startTime, index), 53.5);
    }
});
