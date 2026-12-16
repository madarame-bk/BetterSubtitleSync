// ==UserScript==
// @name         Better Subtitle Sync for Jellyfin
// @namespace    https://github.com/madarame-bk/BetterSubtitleSync
// @version      1.2.0
// @description  Tap a line of dialogue to sync the active subtitles.
// @include      /^https?:\/\/[^/]+\/(?:[^?#]*\/)?web\/(?:index\.html)?(?:[?#].*)?$/
// @grant        none
// @inject-into  page
// @run-at       document-idle
// @noframes
// ==/UserScript==

(() => {
    'use strict';

    const triggerId = 'bss-subtitle-sync';
    const nativeOffsets = new WeakMap();
    const icon = path => '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' + path + '"/></svg>';
    let manager;
    let active;

    // Jellyfin Web's module IDs vary between builds.
    function playbackManager() {
        if (manager) return manager;
        const chunks = window.webpackChunk || window.webpackChunkjellyfin_web;
        if (!window.ApiClient || !chunks || chunks.push === Array.prototype.push) return;
        let runtime;
        chunks.push([['better-subtitle-sync'], {}, require => { runtime = require; }]);
        for (const [id, factory] of Object.entries(runtime?.m || {})) {
            const source = String(factory);
            if (!source.includes('canHandleOffsetOnCurrentSubtitle') ||
                !source.includes('getSubtitleStreamIndex')) continue;
            manager = Object.values(runtime(id)).find(value =>
                value?.getCurrentPlayer && value.getPlayerSubtitleOffset && value.setSubtitleOffset);
            if (manager) return manager;
        }
    }

    function showingTrack(video) {
        return Array.from(video.textTracks).find(track =>
            track.mode === 'showing' && ['subtitles', 'captions'].includes(track.kind));
    }

    function clean(text) {
        return String(text ?? '').replace(/\{\\[^}]*\}/g, '').replace(/\\[Nnh]|<br\s*\/?>/gi, ' ')
            .replace(/<\/?[\w.][^>]*>/g, '').replace(/[\u200e\u200f]/g, '')
            .replace(/&(lt|gt|amp|quot|apos|nbsp);/g, (_, key) =>
                ({ lt: '<', gt: '>', amp: '&', quot: '"', apos: "'", nbsp: ' ' })[key])
            .replace(/\s+/g, ' ').trim();
    }

    async function readEvents(pm, stream, player, signal) {
        // The .js subtitle endpoint returns timed JSON events.
        if (!stream?.DeliveryUrl || stream.IsExternalUrl) return [];
        const url = new URL(pm.getSubtitleUrl(stream, pm.currentItem(player).ServerId), location.href);
        if (!/\.(vtt|ass|ssa|srt|js)$/i.test(url.pathname)) return [];
        url.pathname = url.pathname.replace(/\.\w+$/, '.js');
        const response = await fetch(url, { signal });
        if (!response.ok) return [];
        const data = await response.json();
        return (data.TrackEvents || []).map(event => ({
            start: event.StartPositionTicks / 1e7,
            end: event.EndPositionTicks / 1e7,
            text: clean(event.Text)
        }));
    }

    async function snapshot(video, signal) {
        let pm;
        try { pm = playbackManager(); } catch { /* Native WebVTT is still usable. */ }
        const player = pm?.getCurrentPlayer();
        const track = showingTrack(video);
        const native = track?.cues?.length > 0;
        const index = player ? pm.getSubtitleStreamIndex(player) : -1;
        const stream = index >= 0 && pm.getSubtitleStream(player, index);
        const unsupported = 'Choose a text subtitle track in Jellyfin first. Image and burned-in subtitles can’t be matched.';
        if (player && (!stream || stream.IsTextSubtitleStream === false ||
            /^(pgssub|dvdsub|vobsub|hdmv_pgs_subtitle)$/i.test(stream.Codec) ||
            !pm.canHandleOffsetOnCurrentSubtitle(player))) throw new Error(unsupported);
        if (!player && !native) throw new Error(unsupported);

        const offset = (player ? pm.getPlayerSubtitleOffset(player) : nativeOffsets.get(track)) || 0;
        // Native cues include the current offset. Server events use the original timeline.
        const time = native ? video.currentTime : pm.currentTime(player) / 1000;
        const rows = native ? Array.from(track.cues, cue => ({
            start: cue.startTime + offset, end: cue.endTime + offset, text: clean(cue.text)
        })) : await readEvents(pm, stream, player, signal);
        const lines = rows.filter(line => line.text && Number.isFinite(line.start) && line.end > line.start)
            .sort((a, b) => a.start - b.start);
        if (!lines.length) throw new Error('No dialogue found. Try another text track or wait for subtitles to load.');

        return {
            lines, offset, time,
            valid: () => (!native || showingTrack(video) === track) && (!player ||
                (player === pm.getCurrentPlayer() && pm.getSubtitleStreamIndex(player) === index)),
            async apply(value) {
                if (player) {
                    pm.setSubtitleOffset(value, player);
                    // The Web player debounces changes for 100 ms.
                    await new Promise(resolve => setTimeout(resolve, 150));
                    if (signal.aborted) return;
                    if (Math.abs(pm.getPlayerSubtitleOffset(player) - value) > 0.001) {
                        throw new Error('Jellyfin couldn’t adjust this track. Try another text subtitle.');
                    }
                    // The slider's change handler would round the offset to tenths.
                    const slider = document.querySelector('.subtitleSyncSlider');
                    if (slider) slider.value = value;
                    document.querySelector('.subtitleSyncTextField')?.updateOffset?.(value);
                } else {
                    for (const cue of Array.from(track.cues)) {
                        cue.startTime += offset - value;
                        cue.endTime += offset - value;
                    }
                    nativeOffsets.set(track, value);
                }
            }
        };
    }

    function nearest(lines, time) {
        const next = lines.findIndex(line => line.start > time);
        if (next < 0) return lines.length - 1;
        if (!next) return 0;
        return time - lines[next - 1].end < lines[next].start - time ? next - 1 : next;
    }

    function wheel(list, state, select, apply, signal) {
        const { lines, time, offset } = state;
        let current = nearest(lines, time + offset);
        const fragment = document.createDocumentFragment();
        const rows = lines.map(({ text }, i) => {
            const row = document.createElement('div');
            row.id = 'line-' + i;
            row.setAttribute('role', 'option');
            row.dir = 'auto';
            row.textContent = text;
            fragment.append(row);
            return row;
        });
        list.append(fragment);
        const center = i => rows[i].offsetTop + rows[i].offsetHeight / 2;
        function mark(i) {
            rows[current].removeAttribute('aria-selected');
            current = i;
            rows[i].setAttribute('aria-selected', 'true');
            list.setAttribute('aria-activedescendant', rows[i].id);
            select(i);
        }
        function go(i) {
            mark(Math.min(rows.length - 1, Math.max(0, i)));
            list.scrollTop = center(current) - list.clientHeight / 2;
        }
        function layout() {
            list.style.paddingTop = Math.max(0, (list.clientHeight - rows[0].offsetHeight) / 2) + 'px';
            list.style.paddingBottom = Math.max(0, (list.clientHeight - rows.at(-1).offsetHeight) / 2) + 'px';
            go(current);
        }
        const resize = new ResizeObserver(layout);
        resize.observe(list, { box: 'border-box' });
        signal.addEventListener('abort', () => resize.disconnect());
        list.addEventListener('scroll', () => {
            const mid = list.scrollTop + list.clientHeight / 2;
            let lo = 0, hi = rows.length - 1;
            while (lo < hi) {
                const i = (lo + hi) >> 1;
                if (center(i) < mid) lo = i + 1;
                else hi = i;
            }
            if (lo && mid - center(lo - 1) < center(lo) - mid) lo--;
            if (lo !== current) mark(lo);
        }, { signal });
        list.addEventListener('click', event => {
            const row = event.target.closest('[role=option]');
            if (row) apply(Number(row.id.slice(5)));
        }, { signal });
        layout();
        return key => {
            const step = { ArrowUp: -1, ArrowDown: 1, PageUp: -5, PageDown: 5, Home: -lines.length, End: lines.length }[key];
            if (step) go(current + step);
            else if (key === 'Enter' || key === ' ') apply(current);
            else return false;
            return true;
        };
    }

    async function open(button) {
        const video = document.querySelector('video.htmlvideoplayer, .videoPlayerContainer video');
        if (active || !video || video.ended) return;
        const source = video.currentSrc;
        const resume = !video.paused;
        video.pause();
        const controller = new AbortController();
        const { signal } = controller;
        const host = document.createElement('div');
        host.id = 'bss-picker';
        const root = host.attachShadow({ mode: 'open' });
        root.innerHTML = template;
        const playerStyle = document.createElement('style');
        playerStyle.textContent = `
            video.htmlvideoplayer::cue { color: transparent !important; background: transparent !important; text-shadow: none !important; }
            #videoOsdPage .videoOsdBottom, .skinHeader.osdHeader, .videoPlayerContainer .videoSubtitles,
            .videoPlayerContainer .libassjs-canvas-parent, .subtitleSyncContainer { visibility: hidden !important; }
        `;
        host.append(playerStyle);
        (document.fullscreenElement || document.body).append(host);
        const find = selector => root.querySelector(selector);
        const dialog = find('dialog');
        const list = find('.wheel');
        const check = find('.check');
        const reset = find('.reset');
        const message = find('.message');
        let keyHandler, state, selected, applying = false;
        const sameVideo = () => video.isConnected && video.currentSrc === source && button.isConnected;
        function close(restore = true) {
            if (signal.aborted) return;
            controller.abort();
            dialog.close();
            host.remove();
            active = null;
            if (restore && sameVideo()) {
                button.focus({ preventScroll: true });
                if (resume && video.paused) video.play().catch(() => {});
            }
        }
        active = { close, button };
        function error(text) {
            message.textContent = text;
            message.hidden = false;
            list.hidden = find('footer').hidden = true;
            keyHandler = null;
            find('.close').focus();
        }
        // Round up so the cue starts on or before the paused frame.
        const delta = i => Math.ceil((state.lines[i].start - state.time) * 1000 - 1e-7) / 1000;
        async function apply(value) {
            if (applying || signal.aborted) return;
            if (!sameVideo() || !state.valid() || Math.abs(video.currentTime - pausedAt) > 0.1) {
                close();
                return;
            }
            applying = true;
            try {
                await state.apply(value);
                close();
            } catch (e) {
                applying = false;
                error(e.message);
            }
        }
        const pausedAt = video.currentTime;
        find('.close').onclick = () => close();
        check.onclick = () => apply(delta(selected));
        reset.onclick = () => apply(0);
        dialog.addEventListener('click', e => {
            e.stopPropagation();
            if (e.target === dialog) close();
        });
        dialog.addEventListener('cancel', e => { e.preventDefault(); close(); });
        window.addEventListener('keydown', e => {
            e.stopImmediatePropagation();
            if (e.key === 'Escape' || e.key === 'Backspace' || e.key === 'BrowserBack') {
                e.preventDefault();
                close();
            } else if (root.activeElement === list && keyHandler?.(e.key)) e.preventDefault();
        }, { capture: true, signal });
        window.addEventListener('keyup', e => e.stopImmediatePropagation(), { capture: true, signal });
        for (const event of ['emptied', 'ended', 'play']) {
            video.addEventListener(event, () => close(false), { signal });
        }
        window.addEventListener('hashchange', () => close(false), { signal });
        dialog.showModal();
        try {
            state = await snapshot(video, signal);
            if (signal.aborted) return;
            if (!sameVideo() || !state.valid()) return close();
            message.hidden = true;
            list.hidden = find('footer').hidden = false;
            reset.disabled = !state.offset;
            keyHandler = wheel(list, state, i => {
                selected = i;
                const value = delta(i);
                find('output').textContent = (value > 0 ? '+' : '') + value.toFixed(2) + ' s';
            }, i => apply(delta(i)), signal);
            list.focus({ preventScroll: true });
        } catch (e) {
            if (!signal.aborted) error(e.constructor === Error ? e.message : 'Couldn’t load subtitles. Try again or choose another text track.');
        }
    }

    function mount() {
        const cc = document.getElementById('videoOsdPage')?.querySelector('.videoOsdBottom .btnSubtitles');
        if (!cc || document.getElementById(triggerId)) return;
        const button = document.createElement('button');
        button.id = triggerId;
        button.type = 'button';
        button.className = 'paper-icon-button-light autoSize';
        button.title = 'Sync subtitles';
        button.setAttribute('aria-label', button.title);
        button.setAttribute('aria-haspopup', 'dialog');
        button.innerHTML = icon('M3 5h18M3 10h10M3 15h5M17 11v9m-4-4 4 4 4-4');
        button.firstChild.style.cssText = 'width:1.55em;height:1.55em;display:block;pointer-events:none';
        button.addEventListener('click', event => {
            event.stopPropagation();
            open(button);
        });
        cc.after(button);
        function syncVisibility() {
            button.style.display = cc.classList.contains('hide') ? 'none' : '';
        }
        const visibility = new MutationObserver(syncVisibility);
        visibility.observe(cc, { attributes: true, attributeFilter: ['class'] });
        syncVisibility();
    }

    const template = `
        <style>
        :host { all: initial; }
        * { box-sizing: border-box; }
        [hidden] { display: none !important; }
        dialog {
            --gutter: max(clamp(30px, 5vw, 112px), env(safe-area-inset-left) + 22px);
            --width: min(91vw - var(--gutter), clamp(368px, 40vw, 700px));
            --vertical: clamp(12px, 4vh, 60px);
            font: 16px/1.35 "SF Pro Text", "Segoe UI", "Helvetica Neue", sans-serif;
            color: white; color-scheme: dark; direction: ltr;
            width: 100%; max-width: none; max-height: none;
            height: 100vh; height: 100dvh;
            margin: 0; padding: 0; border: 0; outline: 0;
            background: linear-gradient(90deg, #05070ad9, #05070a9e 24%, #05070a40 44%, transparent 64%);
            cursor: default;
            -webkit-text-size-adjust: 100%;
        }
        dialog::backdrop { background: transparent; }
        dialog::before {
            content: ""; pointer-events: none; position: absolute; inset: 0 30% 0 0;
            -webkit-backdrop-filter: blur(7px); backdrop-filter: blur(7px);
            -webkit-mask-image: linear-gradient(90deg, black, transparent 82%);
            mask-image: linear-gradient(90deg, black, transparent 82%);
        }
        section {
            position: relative; width: var(--width); height: 100%;
            margin-left: var(--gutter);
            display: grid; grid-template-rows: 44px minmax(0, 1fr) 44px;
            padding-top: max(var(--vertical), env(safe-area-inset-top));
            padding-bottom: max(var(--vertical), env(safe-area-inset-bottom));
            -webkit-user-select: none; user-select: none;
        }
        button {
            display: inline-flex; align-items: center; justify-content: center;
            color: inherit; background: transparent; border: 0; border-radius: 50%;
            padding: 0; min-width: 44px; height: 44px; font: inherit; cursor: pointer;
            transition: opacity .15s, transform .15s;
        }
        button:active:not(:disabled) { transform: scale(.92); }
        button:focus-visible { outline: 2px solid white; outline-offset: 3px; }
        svg { width: 22px; height: 22px; }
        .close { justify-self: start; margin-left: -11px; opacity: .8; }
        .close svg { width: 26px; height: 26px; stroke-width: 1.6; }
        .message { align-self: center; font-size: 18px; max-width: 32ch; }
        .wheel {
            position: relative; min-height: 0;
            overflow-y: auto; overscroll-behavior: contain; scroll-snap-type: y mandatory;
            scrollbar-width: none; outline: none; touch-action: pan-y;
            margin: min(2vh, 18px) 0 min(2vh, 18px) -20px;
            -webkit-mask-image: linear-gradient(transparent, black 44% 56%, transparent);
            mask-image: linear-gradient(transparent, black 44% 56%, transparent);
        }
        .wheel::-webkit-scrollbar { display: none; }
        [role=option] {
            position: relative; scroll-snap-align: center;
            min-height: clamp(48px, 7.6vh, 96px);
            display: flex; align-items: center; justify-content: flex-start;
            padding: 8px 8px 8px 20px; overflow-wrap: anywhere;
            font-size: clamp(19px, 1.65vw, 34px); letter-spacing: -.025em;
            cursor: pointer; color: #ffffffa8;
            text-shadow: 0 1px 5px #0006;
            transition: color .14s;
        }
        [aria-selected=true] {
            color: white;
            text-shadow: .45px 0, -.45px 0, 0 1px 5px #0008;
        }
        [aria-selected=true]::before {
            content: ""; position: absolute; left: 3px;
            width: 3px; height: 1.06em; border-radius: 2px; background: currentColor;
        }
        footer {
            display: flex; gap: 24px; align-items: center; font-size: 16px;
            font-variant-numeric: tabular-nums;
        }
        output { min-width: 8ch; }
        .reset { gap: 7px; color: #ffffffbf; border-radius: 8px; }
        .reset svg { width: 17px; }
        .reset:disabled { opacity: .72; cursor: default; }
        .check { background: #fffffff0; color: #141414; }
        .check svg { stroke-width: 2.4; }
        @media (hover: hover) {
            [role=option]:hover, .reset:hover:not(:disabled) { color: white; }
            .close:hover { opacity: 1; }
            .check:hover { background: white; transform: scale(1.05); }
        }
        @media (max-width: 1000px) {
            dialog { background: linear-gradient(90deg, #05070adb, #05070a9c 35%, transparent 80%); }
        }
        @media (max-width: 660px) {
            dialog { background: linear-gradient(90deg, #05070ad9, #05070a99 62%, #05070a24); }
            [role=option] { font-size: 18px; }
        }
        @media (max-height: 500px) {
            dialog { --vertical: 6px; }
            [role=option] { min-height: 44px; font-size: 17px; }
            .wheel { -webkit-mask-image: linear-gradient(transparent, black 36% 64%, transparent);
                mask-image: linear-gradient(transparent, black 36% 64%, transparent); }
        }
        @media (prefers-reduced-motion: reduce) { * { transition: none !important; } }
        </style>
        <dialog aria-label="Subtitle sync">
            <section>
                <button class="close" aria-label="Cancel">${icon('M5 5l14 14M5 19 19 5')}</button>
                <div class="message" role="status">Loading subtitles…</div>
                <div hidden class="wheel" tabindex="0" role="listbox" aria-label="Subtitle lines"></div>
                <footer hidden>
                    <output aria-label="Subtitle offset"></output>
                    <button class="reset" title="Remove subtitle offset">${icon('M3 4v6h6M3.5 10a8.5 8.5 0 1 1 1.8 7.5')}Reset</button>
                    <button class="check" aria-label="Sync highlighted line">${icon('M4.5 12.5 10 18 20 6.5')}</button>
                </footer>
            </section>
        </dialog>`;

    function start() {
        if (document.getElementById(triggerId)) return;
        mount();
        new MutationObserver(changes => {
            if (active && !active.button.isConnected) active.close(false);
            if (!document.getElementById(triggerId) && changes.some(change => change.addedNodes.length)) mount();
        }).observe(document.body, { childList: true, subtree: true });
    }
    if (document.body) start();
    else document.addEventListener('DOMContentLoaded', start, { once: true });
})();
