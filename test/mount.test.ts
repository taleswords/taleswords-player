// SPDX-License-Identifier: MIT

import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

// The static-page mount, exercised through the built script-tag bundle. package.test.ts
// deletes and rebuilds build/ while spec files run in parallel, so this spec never reads
// build/: it builds a private copy of the bundle into a temporary directory.

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

type PlayerState = 'ready' | 'unavailable' | 'error'
type PlayerHandle = { unmount(): void; ready: Promise<PlayerState> }
type TaleswordsPlayerGlobal = {
    mount(element: Element, options: { projectId: string; apiBase: string; place?: string; tag?: unknown }): PlayerHandle
}

const START_BODY = { type: 'line', nodeId: 'n1', choices: [], isEnded: false, isTerminal: false, callStack: [] }
const NOT_FOUND_BODY = { errors: [{ message: 'Tale not found' }] }

let outDir = ''
let bundle = ''
let player: TaleswordsPlayerGlobal

function startResponse(): Response {
    return new Response(JSON.stringify(START_BODY), { status: 200 })
}

function host(): HTMLElement {
    const element = document.createElement('div')
    document.body.appendChild(element)
    return element
}

beforeAll(async () => {
    outDir = mkdtempSync(join(tmpdir(), 'taleswords-player-mount-'))
    await build({
        configFile: join(root, 'vite.config.ts'),
        logLevel: 'silent',
        build: { outDir, emptyOutDir: true }
    })
    bundle = readFileSync(join(outDir, 'player.iife.js'), 'utf8')
    // Evaluated as a script tag would run it: at global scope, leaving the global behind.
    ;(0, eval)(bundle)
    player = (globalThis as unknown as { TaleswordsPlayer: TaleswordsPlayerGlobal }).TaleswordsPlayer
}, 180_000)

afterAll(() => {
    if (outDir) rmSync(outDir, { recursive: true, force: true })
})

afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    document.body.innerHTML = ''
})

describe('TaleswordsPlayer.mount from the script-tag bundle', () => {
    it('[a] gains the player shell and makes one anonymous GET to the start read', async () => {
        const fetchStub = vi.fn(async () => startResponse())
        vi.stubGlobal('fetch', fetchStub)
        const element = host()

        const handle = player.mount(element, { projectId: 'p 1', apiBase: 'http://127.0.0.1:3358/' })

        expect(element.querySelectorAll('[data-taleswords-player]')).toHaveLength(1)
        expect(element.children).toHaveLength(1)
        expect(fetchStub).toHaveBeenCalledTimes(1)
        const [url, init] = fetchStub.mock.calls[0] as unknown as [string, RequestInit]
        expect(url).toBe('http://127.0.0.1:3358/api/v1/runtime/projects/p%201/start')
        expect(init.credentials).toBe('omit')
        expect(init).not.toHaveProperty('headers')

        expect(await handle.ready).toBe('ready')
        expect(element.querySelector('[data-taleswords-player]')!.getAttribute('data-state')).toBe('ready')
    })

    // Card #1372: our own site names where a tale is played; nobody else sends anything new.
    const startOf = async (options: { projectId: string; apiBase: string; place?: string; tag?: unknown }) => {
        const fetchStub = vi.fn(async () => startResponse())
        vi.stubGlobal('fetch', fetchStub)
        const handle = player.mount(host(), options)
        expect(await handle.ready).toBe('ready')
        handle.unmount()
        expect(fetchStub).toHaveBeenCalledTimes(1)
        return fetchStub.mock.calls[0] as unknown as [string, RequestInit]
    }
    const expectTodaysInit = (init: RequestInit) => {
        expect(Object.keys(init).sort()).toEqual(['credentials', 'method', 'signal'])
        expect(init.method).toBe('GET')
        expect(init.credentials).toBe('omit')
        expect(init.signal).toBeInstanceOf(AbortSignal)
    }

    it("[1372-1] place 'hero' names the hero on the start read, with today's init", async () => {
        const [url, init] = await startOf({ projectId: 'p 1', apiBase: 'http://127.0.0.1:3358/', place: 'hero' })
        expect(url).toBe('http://127.0.0.1:3358/api/v1/runtime/projects/p%201/start?place=hero')
        expectTodaysInit(init)
    })

    it("[1372-2] place 'reader' names the reader's page on the start read, with today's init", async () => {
        const [url, init] = await startOf({ projectId: 'p 1', apiBase: 'http://127.0.0.1:3358/', place: 'reader' })
        expect(url).toBe('http://127.0.0.1:3358/api/v1/runtime/projects/p%201/start?place=reader')
        expectTodaysInit(init)
    })

    it("[1372-4] a third party's mount, with no place or a place that is neither, sends exactly today's start read", async () => {
        const expected = 'http://127.0.0.1:3358/api/v1/runtime/projects/p%201/start'
        for (const place of [undefined, 'embed', 'site', 'HERO', 'hero ', '']) {
            const options = place === undefined
                ? { projectId: 'p 1', apiBase: 'http://127.0.0.1:3358/' }
                : { projectId: 'p 1', apiBase: 'http://127.0.0.1:3358/', place }
            const [url, init] = await startOf(options)
            expect(url, `place ${JSON.stringify(place)}`).toBe(expected)
            expectTodaysInit(init)
        }
    })

    // Card #1420: an author's own word for an embed travels on the start read; a word the server would ignore is left out.
    it("[1420-1] a tag is sent on the start read unchanged, up to 32 characters, with today's init", async () => {
        const longest = 'Blog-2026-ABCDEFGHIJKLMNOPQRSTUV'
        expect(longest).toHaveLength(32)
        for (const tag of ['newsletter', longest]) {
            const [url, init] = await startOf({ projectId: 'p 1', apiBase: 'http://127.0.0.1:3358/', tag })
            expect(url).toBe('http://127.0.0.1:3358/api/v1/runtime/projects/p%201/start?tag=' + tag)
            expectTodaysInit(init)
        }
    })

    it('[1420-5] a tag the server would ignore is left out, mount does not throw and the tale settles ready', async () => {
        const expected = 'http://127.0.0.1:3358/api/v1/runtime/projects/p%201/start'
        const badTags: unknown[] = ['a'.repeat(33), 'news letter', '', 'news_letter', 'café', 42, null, ['newsletter']]
        const sent: [unknown, string][] = []
        for (const tag of badTags) {
            const label = `tag ${JSON.stringify(tag)}`
            const fetchStub = vi.fn(async () => startResponse())
            vi.stubGlobal('fetch', fetchStub)
            const element = host()

            let handle!: PlayerHandle
            expect(() => {
                handle = player.mount(element, { projectId: 'p 1', apiBase: 'http://127.0.0.1:3358/', tag })
            }, label).not.toThrow()
            expect(await handle.ready, label).toBe('ready')
            expect(element.querySelector('[data-taleswords-player]')!.getAttribute('data-state'), label).toBe('ready')

            expect(fetchStub, label).toHaveBeenCalledTimes(1)
            const [url, init] = fetchStub.mock.calls[0] as unknown as [string, RequestInit]
            expectTodaysInit(init)
            sent.push([tag, url])
            handle.unmount()
        }
        // Compared together, so a failure names every tag that was wrongly sent.
        expect(sent).toEqual(badTags.map((tag) => [tag, expected]))
    })

    it("[1420-6] a place and a tag share one '?', place first; a bad tag leaves today's place URL", async () => {
        for (const place of ['hero', 'reader']) {
            const placed = `http://127.0.0.1:3358/api/v1/runtime/projects/p%201/start?place=${place}`
            const [both, init] = await startOf({ projectId: 'p 1', apiBase: 'http://127.0.0.1:3358/', place, tag: 'newsletter' })
            expect(both).toBe(placed + '&tag=newsletter')
            expect(both.split('?')).toHaveLength(2)
            expectTodaysInit(init)

            const [placeOnly] = await startOf({ projectId: 'p 1', apiBase: 'http://127.0.0.1:3358/', place, tag: 'news letter' })
            expect(placeOnly).toBe(placed)
        }
    })

    it('[1420-two] two embeds on one page, mounted with different tags, each request their own', async () => {
        const fetchStub = vi.fn(async () => startResponse())
        vi.stubGlobal('fetch', fetchStub)

        const first = player.mount(host(), { projectId: 'p1', apiBase: 'http://127.0.0.1:3358', tag: 'newsletter' })
        const second = player.mount(host(), { projectId: 'p1', apiBase: 'http://127.0.0.1:3358', tag: 'blog' })
        expect(await first.ready).toBe('ready')
        expect(await second.ready).toBe('ready')
        expect(document.querySelectorAll('[data-taleswords-player][data-state="ready"]')).toHaveLength(2)

        const urls = (fetchStub.mock.calls as unknown as [string, RequestInit][]).map(([url]) => url)
        expect(urls).toEqual([
            'http://127.0.0.1:3358/api/v1/runtime/projects/p1/start?tag=newsletter',
            'http://127.0.0.1:3358/api/v1/runtime/projects/p1/start?tag=blog'
        ])

        first.unmount()
        second.unmount()
    })

    it("[a'] shows the not-available state when the read answers 404", async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn(async () => new Response(JSON.stringify(NOT_FOUND_BODY), { status: 404 }))
        )
        const element = host()

        const handle = player.mount(element, { projectId: 'p1', apiBase: 'http://127.0.0.1:3358' })

        expect(await handle.ready).toBe('unavailable')
        expect(element.querySelector('[data-taleswords-player]')!.getAttribute('data-state')).toBe('unavailable')
    })

    it("[a''] a lone-surrogate projectId settles the error state, returns a handle and sends no request", async () => {
        const fetchStub = vi.fn(async () => startResponse())
        vi.stubGlobal('fetch', fetchStub)
        const element = host()

        let handle!: PlayerHandle
        expect(() => {
            handle = player.mount(element, { projectId: '\uD800', apiBase: 'http://127.0.0.1:3358' })
        }).not.toThrow()

        expect(typeof handle.unmount).toBe('function')
        expect(handle.ready).toBeInstanceOf(Promise)
        expect(await handle.ready).toBe('error')
        expect(element.querySelectorAll('[data-taleswords-player]')).toHaveLength(1)
        expect(element.querySelector('[data-taleswords-player]')!.getAttribute('data-state')).toBe('error')
        expect(fetchStub).not.toHaveBeenCalled()

        // The first player was registered: a second mount replaces it rather than leaving it behind.
        const again = player.mount(element, { projectId: '\uD800', apiBase: 'http://127.0.0.1:3358' })
        expect(element.querySelectorAll('[data-taleswords-player]')).toHaveLength(1)

        again.unmount()
        expect(element.querySelectorAll('[data-taleswords-player]')).toHaveLength(0)
    })

    it('[b] a 200 start line whose choices hold a null element settles the error state with an enabled restart', async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn(async () => new Response(JSON.stringify({ ...START_BODY, choices: [null] }), { status: 200 }))
        )
        const element = host()

        let handle!: PlayerHandle
        expect(() => {
            handle = player.mount(element, { projectId: 'p1', apiBase: 'http://127.0.0.1:3358' })
        }).not.toThrow()
        expect(typeof handle.unmount).toBe('function')

        // Bounded first: without the guard ready never settles, so awaiting it here would hang.
        await vi.waitFor(
            () => {
                expect(element.querySelectorAll('[data-taleswords-player]')).toHaveLength(1)
                expect(element.querySelector('[data-taleswords-player]')!.getAttribute('data-state')).toBe('error')
            },
            { timeout: 1000 }
        )
        expect(await handle.ready).toBe('error')
        const restart = element.querySelector<HTMLButtonElement>('[data-taleswords-player] [data-taleswords-restart]')
        expect(restart?.textContent).toBe('Start again')
        expect(restart!.disabled).toBe(false)

        handle.unmount()
    })

    it("[b'] a 200 start line whose choices are null settles the error state with an enabled restart", async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn(async () => new Response(JSON.stringify({ ...START_BODY, choices: null }), { status: 200 }))
        )
        const element = host()

        let handle!: PlayerHandle
        expect(() => {
            handle = player.mount(element, { projectId: 'p1', apiBase: 'http://127.0.0.1:3358' })
        }).not.toThrow()
        expect(typeof handle.unmount).toBe('function')

        await vi.waitFor(
            () => {
                expect(element.querySelectorAll('[data-taleswords-player]')).toHaveLength(1)
                expect(element.querySelector('[data-taleswords-player]')!.getAttribute('data-state')).toBe('error')
            },
            { timeout: 1000 }
        )
        expect(await handle.ready).toBe('error')
        const restart = element.querySelector<HTMLButtonElement>('[data-taleswords-player] [data-taleswords-restart]')
        expect(restart?.textContent).toBe('Start again')
        expect(restart!.disabled).toBe(false)

        handle.unmount()
    })

    it("[b''] a mid-walk 200 line whose choices hold a null element settles the error state and leaves no control disabled", async () => {
        const fetchStub = vi
            .fn()
            .mockResolvedValueOnce(
                new Response(JSON.stringify({ ...START_BODY, choices: [{ choiceId: 'c1', label: 'Go' }] }), {
                    status: 200
                })
            )
            .mockResolvedValueOnce(new Response(JSON.stringify({ ...START_BODY, choices: [null] }), { status: 200 }))
        vi.stubGlobal('fetch', fetchStub)
        const element = host()

        const handle = player.mount(element, { projectId: 'p1', apiBase: 'http://127.0.0.1:3358' })
        expect(await handle.ready).toBe('ready')

        const shell = element.querySelector('[data-taleswords-player]')!
        const choice = shell.querySelector<HTMLButtonElement>('[data-taleswords-choice]')
        expect(choice?.textContent).toBe('Go')
        choice!.click()

        await vi.waitFor(
            () => {
                expect(shell.getAttribute('data-state')).toBe('error')
                const restart = shell.querySelector<HTMLButtonElement>('[data-taleswords-restart]')
                expect(restart?.textContent).toBe('Start again')
                expect(restart!.disabled).toBe(false)
                for (const control of shell.querySelectorAll('button')) expect(control.disabled).toBe(false)
            },
            { timeout: 1000 }
        )
        expect(fetchStub).toHaveBeenCalledTimes(2)

        handle.unmount()
    })

    it('[e] a 200 start line whose nodeId holds a lone surrogate: a choice click settles the error state, leaves no control disabled and sends no next request', async () => {
        const fetchStub = vi.fn().mockResolvedValueOnce(
            new Response(
                JSON.stringify({ ...START_BODY, nodeId: '\uD800', choices: [{ choiceId: 'c1', label: 'Go' }] }),
                { status: 200 }
            )
        )
        vi.stubGlobal('fetch', fetchStub)
        const hostErrors: unknown[] = []
        const onError = (event: ErrorEvent): void => {
            hostErrors.push(event.error ?? event.message)
        }
        window.addEventListener('error', onError)
        try {
            const element = host()

            const handle = player.mount(element, { projectId: 'p1', apiBase: 'http://127.0.0.1:3358' })
            expect(await handle.ready).toBe('ready')

            const shell = element.querySelector('[data-taleswords-player]')!
            const choice = shell.querySelector<HTMLButtonElement>('[data-taleswords-choice]')
            expect(choice?.textContent).toBe('Go')
            choice!.click()

            // Bounded first: without the guard the view stays busy, so nothing would settle.
            await vi.waitFor(
                () => {
                    expect(shell.getAttribute('data-state')).toBe('error')
                    const restart = shell.querySelector<HTMLButtonElement>('[data-taleswords-restart]')
                    expect(restart?.textContent).toBe('Start again')
                    expect(restart!.disabled).toBe(false)
                    for (const control of shell.querySelectorAll('button')) expect(control.disabled).toBe(false)
                },
                { timeout: 1000 }
            )
            expect(fetchStub).toHaveBeenCalledTimes(1)
            expect(hostErrors).toEqual([])

            handle.unmount()
        } finally {
            window.removeEventListener('error', onError)
        }
    })

    it('[b] unmount empties the host, aborts a pending read, ignores its late answer, and adds no listener', async () => {
        const element = host()
        const listenerSpies = [
            vi.spyOn(element, 'addEventListener'),
            vi.spyOn(document, 'addEventListener'),
            vi.spyOn(window, 'addEventListener')
        ]

        // (1) unmount after the read has settled
        vi.stubGlobal('fetch', vi.fn(async () => startResponse()))
        const settled = player.mount(element, { projectId: 'p1', apiBase: 'http://127.0.0.1:3358' })
        expect(await settled.ready).toBe('ready')
        settled.unmount()
        expect(element.innerHTML).toBe('')

        // (2) unmount while the read is pending
        let answer: (response: Response) => void = () => {}
        let signal: AbortSignal | undefined
        vi.stubGlobal(
            'fetch',
            vi.fn((_url: string, init: RequestInit) => {
                signal = init.signal ?? undefined
                return new Promise<Response>((resolveAnswer) => {
                    answer = resolveAnswer
                })
            })
        )
        const pending = player.mount(element, { projectId: 'p1', apiBase: 'http://127.0.0.1:3358' })
        expect(element.querySelector('[data-taleswords-player]')!.getAttribute('data-state')).toBe('loading')
        pending.unmount()
        expect(signal?.aborted).toBe(true)
        expect(element.innerHTML).toBe('')
        expect(await pending.ready).toBe('error')
        answer(startResponse())
        await new Promise((resolveTick) => setTimeout(resolveTick, 0))
        expect(element.innerHTML).toBe('')

        // (3) a second mount on the same host replaces the first
        vi.stubGlobal('fetch', vi.fn(async () => startResponse()))
        const first = player.mount(element, { projectId: 'p1', apiBase: 'http://127.0.0.1:3358' })
        const second = player.mount(element, { projectId: 'p1', apiBase: 'http://127.0.0.1:3358' })
        expect(element.querySelectorAll('[data-taleswords-player]')).toHaveLength(1)
        expect(await first.ready).toBe('error')
        expect(await second.ready).toBe('ready')
        second.unmount()

        for (const spy of listenerSpies) expect(spy).not.toHaveBeenCalled()
    })

    it('[d] the bundle is non-empty and carries nothing from authoring, no credential and no import(', () => {
        expect(bundle.length).toBeGreaterThan(0)
        for (const forbidden of [
            '/project/:projectId',
            'tw_token',
            'Authorization',
            'Bearer',
            'JWT_SECRET',
            'MONGO_URI',
            'SUPERADMIN_EMAIL',
            'SUPERADMIN_PASSWORD',
            'PEPPER_TOKEN',
            'import('
        ]) {
            expect(bundle, forbidden).not.toContain(forbidden)
        }
    })
})
