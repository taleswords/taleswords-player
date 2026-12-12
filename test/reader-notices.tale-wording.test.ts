// SPDX-License-Identifier: MIT

import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

// Card #1221, acceptance (a): the three notices a reader meets when a tale cannot be
// played name the published work 'tale', never 'story'. Mounted with no copy option, as
// the site's reader.js and player.js do, through the built script-tag bundle with fetch
// stubbed, the same harness as traversal.test.ts, copied here rather than imported.
// The end-of-road and dead-end lines keep 'story' on purpose and are not asserted here.

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

type PlayerState = 'ready' | 'unavailable' | 'not-ready' | 'error'
type PlayerHandle = { unmount(): void; ready: Promise<PlayerState> }
type TaleswordsPlayerGlobal = {
    mount(
        element: Element,
        options: { projectId: string; apiBase: string; copy?: Record<string, string>; onState?: (state: string) => void }
    ): PlayerHandle
}

const API_BASE = 'http://127.0.0.1:3358/'

const NOT_FOUND_BODY = { errors: [{ message: 'Tale not found' }] }
const NO_MAIN_SCENE_BODY = { errors: [{ message: 'No main scene found', code: 'story_not_ready' }] }
const SERVER_ERROR_BODY = { errors: [{ message: 'something went wrong ' }] }

let outDir = ''
let player: TaleswordsPlayerGlobal

type Answer = { status: number; body: unknown }

/** A fetch stub that answers each call with the next queued answer, in order. */
function stubFetch(...answers: Answer[]) {
    const queue = [...answers]
    const stub = vi.fn(async (_url: string, _init: RequestInit) => {
        const next = queue.shift()
        if (!next) throw new Error('no answer queued for this request')
        return new Response(JSON.stringify(next.body), { status: next.status })
    })
    vi.stubGlobal('fetch', stub)
    return stub
}

function host(): HTMLElement {
    const element = document.createElement('div')
    document.body.appendChild(element)
    return element
}

function shell(element: Element): Element {
    return element.querySelector('[data-taleswords-player]')!
}

beforeAll(async () => {
    outDir = mkdtempSync(join(tmpdir(), 'taleswords-player-reader-notices-'))
    await build({
        configFile: join(root, 'vite.config.ts'),
        logLevel: 'silent',
        build: { outDir, emptyOutDir: true }
    })
    ;(0, eval)(readFileSync(join(outDir, 'player.iife.js'), 'utf8'))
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

describe("the reader's notices name the published work a tale", () => {
    it('(a) a 404 with no code shows the unavailable notice in tale wording', async () => {
        stubFetch({ status: 404, body: NOT_FOUND_BODY })
        const element = host()

        expect(await player.mount(element, { projectId: 'p1', apiBase: API_BASE }).ready).toBe('unavailable')

        const notice = shell(element).querySelector('[data-taleswords-unavailable]')?.textContent
        expect(notice).toBe('This tale is not available.')
        expect(notice).not.toMatch(/story/i)
    })

    it("(b) a 404 carrying story_not_ready shows the not-ready notice in tale wording", async () => {
        stubFetch({ status: 404, body: NO_MAIN_SCENE_BODY })
        const element = host()

        expect(await player.mount(element, { projectId: 'p1', apiBase: API_BASE }).ready).toBe('not-ready')

        const notice = shell(element).querySelector('[data-taleswords-not-ready]')?.textContent
        expect(notice).toBe('This tale is not ready yet.')
        expect(notice).not.toMatch(/story/i)
    })

    it('(c) a 500 shows the error notice in tale wording', async () => {
        stubFetch({ status: 500, body: SERVER_ERROR_BODY })
        const element = host()

        expect(await player.mount(element, { projectId: 'p1', apiBase: API_BASE }).ready).toBe('error')

        const notice = shell(element).querySelector('[data-taleswords-error]')?.textContent
        expect(notice).toBe('The tale could not be loaded.')
        expect(notice).not.toMatch(/story/i)
    })
})
