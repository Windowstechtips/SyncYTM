import { useSyncExternalStore } from 'react'

/** Tiny store for values that change several times a second, so only their readers re-render. */
export const createStore = (initial) => {
    let value = initial
    const listeners = new Set()
    return {
        get: () => value,
        set: (next) => {
            if (Object.keys(next).every(k => Object.is(next[k], value[k]))) return
            value = next
            listeners.forEach(fn => fn())
        },
        subscribe: (fn) => {
            listeners.add(fn)
            return () => listeners.delete(fn)
        }
    }
}

export const useStore = (store) => useSyncExternalStore(store.subscribe, store.get)
