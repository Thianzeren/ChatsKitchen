import { useCallback, useEffect, useRef, useState } from 'react'

import {
  VoteConfig, VoteState, VoteResolution,
  parseVoteCommand, pluralityWinner, timerResolution, applyDoneBallot, applyOptionBallot,
} from '../state/choiceVote'

export type { VoteConfig, VoteState, VoteResolution }

export function useChoiceVote(
  cfg: VoteConfig,
  onResolve: (res: VoteResolution) => void,
) {
  const cfgRef = useRef(cfg)
  cfgRef.current = cfg

  const onResolveRef = useRef(onResolve)
  onResolveRef.current = onResolve

  const makeInitial = useCallback((): VoteState => ({
    tallies: new Array(cfgRef.current.numOptions).fill(0),
    voters: {},
    doneVoters: [],
    timeLeftMs: cfgRef.current.durationMs,
    resolved: false,
    paused: false,
    pendingResolution: null,
  }), [])

  const [state, setState] = useState<VoteState>(makeInitial)
  const stateRef = useRef(state)
  stateRef.current = state

  // Mark the vote as resolved with a pending side-effect; the effect below fires onResolve.
  const markResolved = useCallback((winnerIdx: number, reason: VoteResolution['reason']) => {
    setState(prev => {
      if (prev.resolved) return prev
      return {
        ...prev,
        resolved: true,
        timeLeftMs: 0,
        pendingResolution: { winnerIdx, reason },
      }
    })
  }, [])

  // Side-effect: fire onResolve once when a resolution is queued, then clear it.
  useEffect(() => {
    const pending = state.pendingResolution
    if (!pending) return
    // Snapshot the state to hand to onResolve before clearing.
    const finalState = state
    setState(prev => ({ ...prev, pendingResolution: null }))
    onResolveRef.current({ winnerIdx: pending.winnerIdx, reason: pending.reason, finalState })
  }, [state.pendingResolution, state])

  const forceResolve = useCallback((idx?: number) => {
    const cur = stateRef.current
    if (cur.resolved) return
    const winner = idx !== undefined ? idx : pluralityWinner(cur.tallies)
    markResolved(winner, 'force')
  }, [markResolved])

  const registerVote = useCallback((user: string, text: string, isLocalHost = false): boolean => {
    if (stateRef.current.resolved) return false
    const parsed = parseVoteCommand(text, cfgRef.current.numOptions, cfgRef.current.allowDoneCommand ?? false)
    if (!parsed) return false

    if ('done' in parsed) {
      // The local host's !done / !skip (identified by input source, not name) is an override,
      // same as clicking the on-screen Skip / Done button.
      if (isLocalHost) {
        markResolved(pluralityWinner(stateRef.current.tallies), 'done_command')
        return true
      }
      // Consume but ignore !done from non-crew (e.g. a spectator in Twitch chat).
      if (cfgRef.current.canVoteDone && !cfgRef.current.canVoteDone(user)) return true
      const quorum = cfgRef.current.doneQuorum ?? 1
      setState(prev => applyDoneBallot(prev, user, quorum, cfgRef.current.canVoteDone))
      return true
    }

    // Consume (so it isn't parsed as a game command) but ignore ballots for unavailable options.
    if (cfgRef.current.isOptionAllowed && !cfgRef.current.isOptionAllowed(parsed.idx)) return true

    const optQuorum = cfgRef.current.allowDoneCommand ? (cfgRef.current.doneQuorum ?? 1) : undefined
    setState(prev => applyOptionBallot(prev, user, parsed.idx, optQuorum, cfgRef.current.canVoteDone))
    return true
  }, [markResolved])

  const reset = useCallback(() => {
    setState(makeInitial())
  }, [makeInitial])

  const togglePause = useCallback(() => {
    setState(prev => prev.resolved ? prev : { ...prev, paused: !prev.paused })
  }, [])

  // Timer countdown — halts when paused.
  const timerExpired = state.timeLeftMs !== null && state.timeLeftMs <= 0
  useEffect(() => {
    if (cfg.durationMs === null) return
    if (state.resolved) return
    if (state.paused) return
    if (timerExpired) {
      const { winnerIdx, reason } = timerResolution(stateRef.current, cfgRef.current.canVoteDone)
      markResolved(winnerIdx, reason)
      return
    }
    const interval = setInterval(() => {
      setState(prev => {
        if (prev.resolved) return prev
        if (prev.paused) return prev
        if (prev.timeLeftMs === null) return prev
        const next = Math.max(0, prev.timeLeftMs - 100)
        return { ...prev, timeLeftMs: next }
      })
    }, 100)
    return () => clearInterval(interval)
  }, [cfg.durationMs, state.resolved, state.paused, timerExpired, markResolved])

  return { state, registerVote, forceResolve, reset, togglePause }
}
