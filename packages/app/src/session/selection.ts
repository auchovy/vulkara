import { createContext, createSignal, useContext, type Accessor } from "solid-js"

// Which session layer the shell's stage is showing. Every layer stays mounted while it is hidden, so a layer
// cannot tell from being mounted whether it is the one on screen; this signal is the one place that says so,
// and the global readers below (command keys, `Sessions.current()`) must answer for the visible session only.
const [selectedSessionKey, setSelectedSessionKey] = createSignal<string | undefined>(undefined)

export function useSelectedSessionKey() {
  return selectedSessionKey
}

export { setSelectedSessionKey }

/**
 * Provided by the shell's session stage: whether this layer is the routed session.
 *
 * A layer outlives its route, so the view has to learn about losing the screen the way it learned about getting
 * it back — a session that is shown again re-arms its landing off this accessor.
 */
export const SessionLayerContext = createContext<Accessor<boolean>>(() => true)

export const useSessionLayerActive = () => useContext(SessionLayerContext)
