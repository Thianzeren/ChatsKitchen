import { describe, it, expect } from 'vitest'
import {
  VoteState, applyDoneBallot, applyOptionBallot, timerResolution, doneQuorumFor, parseVoteCommand,
  bestAllowedWinner,
} from './choiceVote'

function fresh(numOptions = 3): VoteState {
  return {
    tallies: new Array(numOptions).fill(0), voters: {}, doneVoters: [],
    timeLeftMs: 60_000, resolved: false, paused: false, pendingResolution: null,
  }
}

describe('doneQuorumFor', () => {
  it('is a strict majority of the crew (min 1)', () => {
    expect(doneQuorumFor(0)).toBe(1)
    expect(doneQuorumFor(1)).toBe(1)
    expect(doneQuorumFor(2)).toBe(2)
    expect(doneQuorumFor(3)).toBe(2)
    expect(doneQuorumFor(10)).toBe(6)
  })
})

describe('parseVoteCommand', () => {
  it('parses options and done aliases only when allowed', () => {
    expect(parseVoteCommand('!2', 3, false)).toEqual({ idx: 1 })
    expect(parseVoteCommand('!4', 3, false)).toBeNull()
    expect(parseVoteCommand('!skip', 3, false)).toBeNull()
    expect(parseVoteCommand(' !SKIP ', 3, true)).toEqual({ done: true })
  })
})

describe('applyDoneBallot', () => {
  it('a single !done below quorum does not close the vote', () => {
    const s = applyDoneBallot(fresh(), 'viewer', 3)
    expect(s.resolved).toBe(false)
    expect(s.doneVoters).toEqual(['viewer'])
  })

  it('closes early once the quorum is reached', () => {
    let s = applyDoneBallot(fresh(), 'a', 2)
    s = applyDoneBallot(s, 'b', 2)
    expect(s.resolved).toBe(true)
    expect(s.pendingResolution?.reason).toBe('done_command')
  })

  it('does not close early while an option has at least as many votes', () => {
    // 3 option votes vs 2 !done with quorum 2 → keeps going; a 4th !done out-polls and closes.
    let s = applyOptionBallot(fresh(), 'x', 0)
    s = applyOptionBallot(s, 'y', 0)
    s = applyOptionBallot(s, 'z', 0)
    s = applyDoneBallot(s, 'a', 2)
    s = applyDoneBallot(s, 'b', 2)
    s = applyDoneBallot(s, 'c', 2)
    expect(s.resolved).toBe(false) // 3 vs 3 → tie goes to the option
    s = applyDoneBallot(s, 'd', 2)
    expect(s.resolved).toBe(true)
  })

  it('replaces the user\'s option vote, and is idempotent per user', () => {
    let s = applyOptionBallot(fresh(), 'a', 1)
    s = applyDoneBallot(s, 'a', 5)
    expect(s.tallies).toEqual([0, 0, 0])
    expect(s.voters.a).toBeUndefined()
    expect(applyDoneBallot(s, 'a', 5)).toBe(s)
  })
})

describe('applyOptionBallot', () => {
  it('moves a vote between options and withdraws a !done ballot', () => {
    let s = applyDoneBallot(fresh(), 'a', 5)
    s = applyOptionBallot(s, 'a', 0)
    s = applyOptionBallot(s, 'a', 2)
    expect(s.tallies).toEqual([0, 0, 1])
    expect(s.doneVoters).toEqual([])
  })
})

describe('timerResolution', () => {
  it('picks the plurality option when it ties or beats !done', () => {
    let s = applyOptionBallot(fresh(), 'a', 1)
    s = applyDoneBallot(s, 'b', 5)
    expect(timerResolution(s)).toEqual({ winnerIdx: 1, reason: 'timer' })
  })

  it('resolves as done only when !done strictly beats every option', () => {
    let s = applyOptionBallot(fresh(), 'a', 1)
    s = applyDoneBallot(s, 'b', 5)
    s = applyDoneBallot(s, 'c', 5)
    expect(timerResolution(s).reason).toBe('done_command')
  })
})

describe('eligibility of !done ballots (departed crew)', () => {
  it('a departed crew member\'s !done no longer counts toward early close', () => {
    let crew = new Set(['a', 'b', 'c'])
    const isCrew = (u: string) => crew.has(u)
    let s = applyDoneBallot(fresh(), 'a', 2, isCrew)
    crew = new Set(['b', 'c'])          // a leaves; quorum for 2 is still 2
    s = applyDoneBallot(s, 'b', 2, isCrew)
    expect(s.resolved).toBe(false)
  })

  it('timer resolution ignores departed !done ballots', () => {
    let s = applyOptionBallot(fresh(), 'x', 0)
    s = applyDoneBallot(s, 'a', 9)
    s = applyDoneBallot(s, 'b', 9)
    expect(timerResolution(s).reason).toBe('done_command')
    expect(timerResolution(s, u => u === 'a').reason).toBe('timer')
  })
})

describe('bestAllowedWinner', () => {
  it('skips an unaffordable leader for the most-voted affordable option', () => {
    expect(bestAllowedWinner([5, 3, 1], i => i !== 0)).toBe(1)
  })
  it('returns -1 when no allowed option has a vote', () => {
    expect(bestAllowedWinner([4, 0, 0], i => i !== 0)).toBe(-1)
  })
})

describe('early close re-checked on option switches', () => {
  it('closes when an option voter switches and !done now leads outright', () => {
    let s = applyOptionBallot(fresh(), 'x', 0, 2)
    s = applyOptionBallot(s, 'y', 0, 2)
    s = applyDoneBallot(s, 'a', 2)
    s = applyDoneBallot(s, 'b', 2)
    expect(s.resolved).toBe(false)      // 2 vs 2 → tie goes to the option
    s = applyOptionBallot(s, 'y', 1, 2) // now 1–1 vs done 2
    expect(s.resolved).toBe(true)
    expect(s.pendingResolution?.reason).toBe('done_command')
  })

  it('never closes from option ballots when !done is disabled (no quorum)', () => {
    let s = applyOptionBallot(fresh(), 'x', 0)
    s = applyOptionBallot(s, 'x', 1)
    expect(s.resolved).toBe(false)
  })
})
