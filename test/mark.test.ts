// SPDX-License-Identifier: MIT

import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { createApp, h } from 'vue'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { mount } from '../src/browser.js'
import { TaleswordsPlayer as ReactPlayer } from '../src/react.js'
import { TaleswordsPlayer as VuePlayer } from '../src/components.js'

// The quiet TalesWords mark (#1394), read from the rendered DOM of each build under happy-dom,
// with fetch stubbed by the runtime-state fixtures traversal.test.ts and the wrapper specs use.

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), '..')
const API_BASE = 'http://127.0.0.1:3358/'

const LINE_1 = {
    type: 'line',
    nodeId: 'n1',
    rootContainerId: 'scene-root',
    rootContainerType: 'scene',
    text: 'The gate is shut.',
    choices: [
        { choiceId: 'c1', label: 'Knock' },
        { choiceId: 'c2', label: 'Climb the wall', isUnavailable: true },
        { choiceId: 'c3', label: 'Walk away' }
    ],
    isEnded: false,
    isTerminal: false,
    callStack: []
}

const LINE_2 = {
    type: 'line',
    nodeId: 'n2',
    rootContainerId: 'scene-root',
    rootContainerType: 'scene',
    text: 'Someone answers.',
    choices: [],
    isEnded: false,
    isTerminal: false,
    callStack: []
}

const DEAD_END = {
    ...LINE_1,
    nodeId: 'n9',
    text: 'Every way is barred.',
    choices: [
        { choiceId: 'd1', label: 'Climb the wall', isUnavailable: true },
        { choiceId: 'd2', label: 'Break the gate', isUnavailable: true }
    ]
}

const END_OF_ROAD = {
    type: 'ending',
    reason: 'dangling-edge',
    rootContainerId: 'scene-root',
    rootContainerType: 'scene',
    isEnded: true,
    choices: [],
    callStack: []
}

const NOT_FOUND_BODY = { errors: [{ message: 'Tale not found' }] }
const SERVER_ERROR_BODY = { errors: [{ message: 'something went wrong ' }] }

type Answer = { status: number; body: unknown }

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

function host(): HTMLElement {
    const element = document.createElement('div')
    document.body.appendChild(element)
    return element
}

function frame(element: Element): Element {
    return element.querySelector('[data-taleswords-player]')!
}

/** The frame holds exactly one mark reading 'TalesWords', as its last child, with nothing interactive in or on it. */
function expectMark(element: Element, label: string): Element {
    const shell = frame(element)
    expect(shell, label).not.toBeNull()
    const marks = shell.querySelectorAll('[data-taleswords-mark]')
    expect(marks, label).toHaveLength(1)
    const mark = marks[0]!
    expect(mark.textContent, label).toBe('TalesWords')
    expect(shell.lastElementChild, label).toBe(mark)
    expect(mark.parentElement, label).toBe(shell)
    expect(mark.querySelector('a, button, img'), label).toBeNull()
    for (const attribute of ['href', 'role', 'tabindex']) expect(mark.hasAttribute(attribute), `${label} ${attribute}`).toBe(false)
    expect(mark.tagName, label).not.toBe('A')
    expect(mark.tagName, label).not.toBe('BUTTON')
    return mark
}

async function settled(element: Element, state: string): Promise<void> {
    await vi.waitFor(() => expect(frame(element)?.getAttribute('data-state')).toBe(state))
}

function click(element: Element, selector: string): void {
    frame(element).querySelector<HTMLButtonElement>(selector)!.click()
}

/** line (choices) → line (continue) → error → restart → line → end of road → restart → line → unavailable. */
const WALK: Answer[] = [
    ok(LINE_1),
    ok(LINE_2),
    { status: 500, body: SERVER_ERROR_BODY },
    ok(LINE_2),
    ok(END_OF_ROAD),
    ok(LINE_2),
    { status: 404, body: NOT_FOUND_BODY }
]

async function walkEveryState(element: Element, build: string): Promise<void> {
    await settled(element, 'ready')
    expectMark(element, `${build} line with choices`)

    click(element, 'button[data-taleswords-choice]')
    await vi.waitFor(() => expect(frame(element).querySelector('[data-taleswords-text]')?.textContent).toBe(LINE_2.text))
    expectMark(element, `${build} line with continue`)

    click(element, 'button[data-taleswords-continue]')
    await settled(element, 'error')
    expectMark(element, `${build} error`)

    click(element, 'button[data-taleswords-restart]')
    await settled(element, 'ready')
    click(element, 'button[data-taleswords-continue]')
    await vi.waitFor(() => expect(frame(element).querySelector('[data-taleswords-ending]')).not.toBeNull())
    expectMark(element, `${build} ending`)

    click(element, 'button[data-taleswords-restart]')
    await vi.waitFor(() => expect(frame(element).querySelector('[data-taleswords-continue]')).not.toBeNull())
    click(element, 'button[data-taleswords-continue]')
    await settled(element, 'unavailable')
    expect(frame(element).querySelector('[data-taleswords-refusal="unavailable"]')).not.toBeNull()
    expectMark(element, `${build} unavailable refusal`)
}

afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    document.body.innerHTML = ''
})

describe('the quiet TalesWords mark', () => {
    it('[1] every build shows one non-interactive TalesWords mark, last in the frame through line, ending, unavailable and error, and unmount empties the host', async () => {
        // The static embed: browser mount().
        stubFetch(...WALK)
        const embed = host()
        const handle = mount(embed, { projectId: 'p1', apiBase: API_BASE })
        expectMark(embed, 'mount loading')
        await walkEveryState(embed, 'mount')
        handle.unmount()
        expect(embed.innerHTML).toBe('')
        vi.unstubAllGlobals()

        // The React TaleswordsPlayer.
        stubFetch(...WALK)
        const reactHost = host()
        const root = createRoot(reactHost)
        await act(async () => {
            root.render(createElement(ReactPlayer, { projectId: 'p1', apiBase: API_BASE }))
        })
        await walkEveryState(reactHost, 'react')
        await act(async () => {
            root.unmount()
        })
        expect(reactHost.innerHTML).toBe('')
        vi.unstubAllGlobals()

        // The Vue TaleswordsPlayer.
        stubFetch(...WALK)
        const vueHost = host()
        const app = createApp({ render: () => h(VuePlayer, { projectId: 'p1', apiBase: API_BASE }) })
        app.mount(vueHost)
        await walkEveryState(vueHost, 'vue')
        app.unmount()
        expect(vueHost.innerHTML).toBe('')
    })

    it('[2] on a line with choices and on a dead end the mark sits in flow after the view, holds no control, and continue still advances', async () => {
        stubFetch(ok(LINE_1), ok(LINE_2), ok(DEAD_END))
        const element = host()
        const handle = mount(element, { projectId: 'p1', apiBase: API_BASE })

        const expectClear = (label: string): void => {
            const mark = expectMark(element, label)
            expect(mark.closest('[data-taleswords-choices]'), label).toBeNull()
            const style = (mark.getAttribute('style') ?? '').toLowerCase()
            expect(style, label).not.toMatch(/(^|[;\s])position\s*:/)
            expect(style, label).not.toMatch(/z-index\s*:/)
            const controls = frame(element).querySelectorAll('button[data-taleswords-choice], button[data-taleswords-continue], button[data-taleswords-restart]')
            expect(controls.length, label).toBeGreaterThan(0)
            for (const control of controls) {
                expect(mark.contains(control), label).toBe(false)
                expect(control.contains(mark), label).toBe(false)
            }
        }

        await settled(element, 'ready')
        expectClear('line with choices')

        click(element, 'button[data-taleswords-choice]')
        await vi.waitFor(() => expect(frame(element).querySelector('[data-taleswords-continue]')).not.toBeNull())
        expectClear('line with continue')

        click(element, 'button[data-taleswords-continue]')
        await settled(element, 'dead-end')
        expect(frame(element).querySelector('[data-taleswords-text]')?.textContent).toBe(DEAD_END.text)
        expectClear('dead end')

        handle.unmount()
    })

    it('[3] the error frame of a malformed project id holds the error view as its one non-mark child, and exactly one mark', async () => {
        const fetchStub = stubFetch({ status: 400, body: { errors: [{ message: 'Invalid value for _id', field: '_id' }] } })
        const element = host()

        const handle = mount(element, { projectId: 'not-an-id', apiBase: API_BASE })

        expect(await handle.ready).toBe('error')
        await settled(element, 'error')
        const shell = frame(element)
        const views = [...shell.children].filter((child) => !child.matches('[data-taleswords-mark]'))
        expect(views).toHaveLength(1)
        expect(views[0]!.matches('[data-taleswords-refusal="error"]')).toBe(true)
        expect(shell.querySelectorAll('[data-taleswords-mark]')).toHaveLength(1)
        expect(fetchStub).toHaveBeenCalledTimes(1)

        handle.unmount()
    })

    it('[4] MountOptions carries the Creator-plan hide-switch note and declares no hide option', () => {
        const source = readFileSync(join(packageRoot, 'src', 'browser.ts'), 'utf8')
        const start = source.indexOf('export type MountOptions =')
        expect(start).toBeGreaterThan(-1)
        const end = source.indexOf('\n\n', start)
        const body = source.slice(start, end)
        expect(body).toMatch(/\/\/.*Creator plan.*hide the TalesWords mark/)
        expect(body).not.toMatch(/^\s*hide\w*\??\s*:/m)
    })
})
