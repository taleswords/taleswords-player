// SPDX-License-Identifier: MIT
// Framework components entry: the wrappers around the mount API land here.

import { defineComponent, h, onBeforeUnmount, onMounted, ref, watch, type PropType } from 'vue'
import { mount, type PlayerCopy, type PlayerHandle, type PlayerHostState } from './browser.js'

export type { PlayerCopy, PlayerHandle, PlayerState, PlayerHostState } from './browser.js'

/**
 * The Vue 3 player: one div that holds the same reader's walk the static embed
 * mounts. It mounts on insert, mounts again on the same div when projectId,
 * apiBase, tag or any copy wording changes value (mount replaces the earlier walk,
 * so the story starts over), and unmounts when it goes away. A copy object
 * equal in value to the last one, new or the same, does not remount it.
 * Errors that mount throws are not caught.
 */
export const TaleswordsPlayer = defineComponent({
    name: 'TaleswordsPlayer',
    props: {
        projectId: { type: String, required: true },
        apiBase: { type: String, required: true },
        copy: { type: Object as PropType<Partial<PlayerCopy>>, required: false },
        tag: { type: String, required: false }
    },
    emits: { state: (state: PlayerHostState) => typeof state === 'string' },
    setup(props, { emit }) {
        const host = ref<HTMLDivElement | null>(null)
        let handle: PlayerHandle | null = null

        function mountPlayer(): void {
            if (host.value === null) return
            const { projectId, apiBase, copy, tag } = props
            handle = mount(host.value, {
                projectId,
                apiBase,
                ...(copy ? { copy } : {}),
                ...(tag ? { tag } : {}),
                onState: (state: PlayerHostState) => emit('state', state)
            })
        }

        onMounted(mountPlayer)
        watch(() => {
            const copy = props.copy
            const wording = copy
                ? (Object.keys(copy) as (keyof PlayerCopy)[]).sort().map(key => [key, copy[key]])
                : null
            return JSON.stringify([props.projectId, props.apiBase, wording, props.tag])
        }, mountPlayer)
        onBeforeUnmount(() => {
            handle?.unmount()
            handle = null
        })

        return () => h('div', { ref: host })
    }
})
