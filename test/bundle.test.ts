// SPDX-License-Identifier: MIT

import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { bundleKey, type PlayBundleV1 } from '../src/browser.js'
import type { RuntimeEndingStateDTO, RuntimeLineStateDTO } from '../src/contract.js'

// The local play-bundle road of the static-page embed, exercised through the built
// script-tag bundle exactly as traversal.test.ts does: a private build into a temporary
// directory, evaluated at global scope. The bundle road makes no request, so fetch is
// stubbed only to prove it is never called; the live road beside it answers from stubFetch.

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

type PlayerState = 'ready' | 'unavailable' | 'not-ready' | 'error'
type PlayerHandle = { unmount(): void; ready: Promise<PlayerState> }
type TaleswordsPlayerGlobal = {
    mount(
        element: Element,
        options:
            | { projectId: string; apiBase: string; onState?: (state: string) => void }
            | { bundle: unknown; onState?: (state: string) => void }
    ): PlayerHandle
}

const API_BASE = 'http://127.0.0.1:3358/'
const START_URL = 'http://127.0.0.1:3358/api/v1/runtime/projects/p1/start'

const REFUSAL_TEXT = 'This tale is not available.'

// A 1x1 transparent PNG.
const SCENE_DATA_URI =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='

// Copies of traversal.test.ts's contract-complete LINE_1, LINE_2 and AUTHORED_ENDING.
const L1: RuntimeLineStateDTO = {
    type: 'line',
    nodeId: 'L1',
    rootContainerId: 'scene-root',
    rootContainerType: 'scene',
    scene: { id: 's1', imageUrl: 'asset:scene-1' },
    character: { id: 'ch1', name: 'Mira', imageUrl: '/uploads/mira.png' },
    text: 'The gate is <b>shut</b>.',
    choices: [
        { choiceId: 'c1', label: 'Knock' },
        { choiceId: 'c2', label: 'Climb the wall', isUnavailable: true }
    ],
    isEnded: false,
    isTerminal: false,
    callStack: []
}

const L2: RuntimeLineStateDTO = {
    type: 'line',
    nodeId: 'L2',
    rootContainerId: 'scene-root',
    rootContainerType: 'scene',
    text: 'Someone answers.',
    choices: [],
    isEnded: false,
    isTerminal: false,
    callStack: [{ nodeId: 'L1', containerId: 'dlg-2', containerType: 'dialogue', sourceRefId: 'ref-2' }]
}

const ENDING: RuntimeEndingStateDTO = {
    type: 'ending',
    reason: 'authored',
    nodeId: 'end-1',
    rootContainerId: 'scene-root',
    rootContainerType: 'scene',
    isEnded: true,
    choices: [],
    callStack: [],
    ending: { title: 'Home at Last', text: 'Mira sleeps by the fire.', imageUrl: '/uploads/ending.png' }
}

// Typed as the format: the typecheck proves the fixture conforms to version 1.
const FIXTURE: PlayBundleV1 = {
    manifest: { format: 'taleswords-play-bundle', version: 1, title: 'The Gate' },
    start: L1,
    next: {
        [bundleKey('L1', 'c1', [])]: L2,
        [bundleKey('L2', undefined, L2.callStack)]: ENDING
    },
    assets: { 'asset:scene-1': SCENE_DATA_URI }
}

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

function ok(body: unknown): Answer {
    return { status: 200, body }
}

function call(stub: ReturnType<typeof stubFetch>, index: number): [string, RequestInit] {
    return stub.mock.calls[index] as unknown as [string, RequestInit]
}

function host(): HTMLElement {
    const element = document.createElement('div')
    document.body.appendChild(element)
    return element
}

function shell(element: Element): Element {
    return element.querySelector('[data-taleswords-player]')!
}

// The closed set of values the host may hear.
const HOST_STATES = ['ready', 'unavailable', 'not-ready', 'ended', 'error']

/** Every argument onState is ever called with, in order: one call with one argument adds one item. */
function listen(): { heard: unknown[]; onState: (...args: unknown[]) => void } {
    const heard: unknown[] = []
    return { heard, onState: (...args: unknown[]) => void heard.push(...args) }
}

/** The host heard exactly this sequence, and every item is a bare state name of the closed set. */
function expectHeard(heard: unknown[], expected: string[]): void {
    expect(heard).toEqual(expected)
    for (const item of heard) {
        expect(typeof item).toBe('string')
        expect(HOST_STATES).toContain(item)
    }
}

/** What the reader sees after a step: the line's text, each choice's label and disabled state, the ending view. */
type Snapshot = { text: string | null; choices: { label: string | null; disabled: boolean }[]; ending: string | null }

function snapshot(element: Element): Snapshot {
    const view = shell(element)
    return {
        text: view.querySelector('[data-taleswords-text]')?.textContent ?? null,
        choices: [...view.querySelectorAll<HTMLButtonElement>('button[data-taleswords-choice]')].map(choice => ({
            label: choice.textContent,
            disabled: choice.disabled
        })),
        ending: view.querySelector('[data-taleswords-ending]')?.getAttribute('data-taleswords-ending') ?? null
    }
}

const EXPECTED_SNAPSHOTS: Snapshot[] = [
    {
        text: L1.text!,
        choices: [
            { label: 'Knock', disabled: false },
            { label: 'Climb the wall', disabled: true }
        ],
        ending: null
    },
    { text: L2.text!, choices: [], ending: null },
    { text: null, choices: [], ending: 'authored' },
    {
        text: L1.text!,
        choices: [
            { label: 'Knock', disabled: false },
            { label: 'Climb the wall', disabled: true }
        ],
        ending: null
    }
]

type Road = { projectId: string; apiBase: string } | { bundle: unknown }

/**
 * Play start, c1, continue, the authored ending and a restart, snapshotting after each step.
 * The authored ending view offers no restart control, so the restart is the host's: a mount of
 * the same element on the same road, which replaces the player and reads the start again.
 */
async function play(road: Road): Promise<{ heard: unknown[]; snapshots: Snapshot[]; ready: PlayerState[] }> {
    const element = host()
    const { heard, onState } = listen()
    const snapshots: Snapshot[] = []
    const ready: PlayerState[] = []

    // Start.
    ready.push(await player.mount(element, { ...road, onState }).ready)
    snapshots.push(snapshot(element))

    // The available choice c1.
    shell(element).querySelector<HTMLButtonElement>('button[data-taleswords-choice]')!.click()
    await vi.waitFor(() => expect(heard).toHaveLength(2))
    snapshots.push(snapshot(element))

    // Continue, which reaches the ending.
    shell(element).querySelector<HTMLButtonElement>('button[data-taleswords-continue]')!.click()
    await vi.waitFor(() => expect(heard).toHaveLength(3))
    snapshots.push(snapshot(element))

    // Restart.
    ready.push(await player.mount(element, { ...road, onState }).ready)
    snapshots.push(snapshot(element))

    expect(shell(element).getAttribute('data-state')).toBe('ready')
    return { heard, snapshots, ready }
}

beforeAll(async () => {
    outDir = mkdtempSync(join(tmpdir(), 'taleswords-player-bundle-'))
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

describe('the local play-bundle mount', () => {
    it('[a] plays start, a choice, continue, the ending and a restart from the bundle and never calls fetch', async () => {
        const fetchStub = vi.fn()
        vi.stubGlobal('fetch', fetchStub)

        const { heard, snapshots, ready } = await play({ bundle: FIXTURE })

        expect(ready).toEqual(['ready', 'ready'])
        expectHeard(heard, ['ready', 'ready', 'ended', 'ready'])
        expect(snapshots).toEqual(EXPECTED_SNAPSHOTS)
        expect(fetchStub).not.toHaveBeenCalled()
    })

    it('[b] the bundle and the live routes give the same onState sequence and the same views, step for step', async () => {
        const stub = stubFetch(ok(FIXTURE.start), ok(L2), ok(ENDING), ok(FIXTURE.start))
        const live = await play({ projectId: 'p1', apiBase: API_BASE })
        expect(stub).toHaveBeenCalledTimes(4)

        vi.unstubAllGlobals()
        document.body.innerHTML = ''

        const fetchStub = vi.fn()
        vi.stubGlobal('fetch', fetchStub)
        const local = await play({ bundle: FIXTURE })
        expect(fetchStub).not.toHaveBeenCalled()

        expectHeard(live.heard, ['ready', 'ready', 'ended', 'ready'])
        expect(local.heard).toEqual(live.heard)
        expect(local.ready).toEqual(live.ready)
        expect(local.snapshots).toEqual(live.snapshots)
        expect(live.snapshots).toEqual(EXPECTED_SNAPSHOTS)
    })

    it('[c] a { projectId, apiBase } mount still makes exactly one anonymous GET of the start, with no headers', async () => {
        const stub = stubFetch(ok(FIXTURE.start))
        const element = host()

        const handle = player.mount(element, { projectId: 'p1', apiBase: API_BASE })

        expect(await handle.ready).toBe('ready')
        expect(stub).toHaveBeenCalledTimes(1)
        const [url, init] = call(stub, 0)
        expect(url).toBe(START_URL)
        expect(init.method ?? 'GET').toBe('GET')
        expect(init.credentials).toBe('omit')
        expect(init).not.toHaveProperty('headers')
        expect(init).not.toHaveProperty('body')
    })

    it('[d] a bundle of an unknown format version is refused with the unavailable view, without a throw or a fetch', async () => {
        const fetchStub = vi.fn()
        vi.stubGlobal('fetch', fetchStub)
        const element = host()
        const { heard, onState } = listen()
        const unknownVersion = { ...FIXTURE, manifest: { ...FIXTURE.manifest, version: 2 } }

        let handle!: PlayerHandle
        expect(() => {
            handle = player.mount(element, { bundle: unknownVersion, onState })
        }).not.toThrow()

        expect(await handle.ready).toBe('unavailable')
        expectHeard(heard, ['unavailable'])
        expect(shell(element).getAttribute('data-state')).toBe('unavailable')
        const refusal = shell(element).querySelector('[data-taleswords-refusal="unavailable"]')
        expect(refusal).not.toBeNull()
        expect(refusal!.querySelector('[data-taleswords-unavailable]')?.textContent).toBe(REFUSAL_TEXT)
        expect([...shell(element).children].filter((child) => !child.matches('[data-taleswords-mark]')).map((child) => child.textContent).join('')).toBe(REFUSAL_TEXT)
        expect(shell(element).querySelector('button, img, [data-taleswords-text]')).toBeNull()
        expect(fetchStub).not.toHaveBeenCalled()
    })

    it("[e] the scene image is shown from the bundle's data: URI, and no image points at a server", async () => {
        const fetchStub = vi.fn()
        vi.stubGlobal('fetch', fetchStub)
        const element = host()

        expect(await player.mount(element, { bundle: FIXTURE }).ready).toBe('ready')

        const scene = shell(element).querySelectorAll<HTMLImageElement>('img[data-taleswords-scene]')
        expect(scene).toHaveLength(1)
        expect(scene[0]!.getAttribute('src')).toBe(SCENE_DATA_URI)
        const sources = [...shell(element).querySelectorAll('img')].map(img => img.getAttribute('src') ?? '')
        expect(sources.length).toBeGreaterThan(0)
        for (const src of sources) {
            expect(src.startsWith('http'), src).toBe(false)
            expect(src.startsWith('/uploads'), src).toBe(false)
        }
        expect(fetchStub).not.toHaveBeenCalled()
    })
})
