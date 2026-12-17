// Pure vote logic for useChoiceVote (Adventure recipe draft + Pantry shop).
// Kept React-free so the ballot rules are unit-testable.

export interface VoteConfig {
  numOptions: number
  durationMs: number | null      // null = no auto-resolve on timer
  allowDoneCommand?: boolean      // accept !done / !skip as a ballot for "none of these"
  // How many !done ballots close the vote early (default 1). Below the quorum, !done is just a
  // ballot that competes with the options when the timer runs out — one viewer can't end the vote.
  doneQuorum?: number
  // Who may cast a !done ballot (e.g. only the Adventure crew). Default: anyone.
  canVoteDone?: (user: string) => boolean
  // Reject chat ballots for options that can't currently be taken (e.g. unaffordable garnishes).
  isOptionAllowed?: (idx: number) => boolean
}

export interface VoteState {
  tallies: number[]                       // length = numOptions; one count per option
  voters: Record<string, number>          // user → option index they voted for
  doneVoters: string[]                    // users whose ballot is !done / !skip
  timeLeftMs: number | null
  resolved: boolean
  paused: boolean                         // when true, the countdown halts but votes are still accepted
  // When set, a useEffect fires onResolve once and clears this. Keeps the resolve
  // side-effect out of the setState updater so we never trigger parent setState
  // during a child render.
  pendingResolution: { winnerIdx: number; reason: VoteResolution['reason'] } | null
}

export interface VoteResolution {
  winnerIdx: number               // -1 if no votes
  reason: 'timer' | 'force' | 'done_command'
  finalState: VoteState
}

const DONE_PATTERNS = ['done', 'skip', 'pass']

export function parseVoteCommand(text: string, numOptions: number, allowDone: boolean): { idx: number } | { done: true } | null {
  const trimmed = text.trim().toLowerCase()
  if (!trimmed.startsWith('!')) return null
  const body = trimmed.slice(1).trim()
  if (allowDone && DONE_PATTERNS.includes(body)) return { done: true }
  const num = Number(body)
  if (!Number.isInteger(num)) return null
  const idx = num - 1
  if (idx < 0 || idx >= numOptions) return null
  return { idx }
}

export function pluralityWinner(tallies: number[]): number {
  // Leftmost wins on ties (deterministic)
  let best = 0
  for (let i = 1; i < tallies.length; i++) {
    if (tallies[i] > tallies[best]) best = i
  }
  return best
}

// Strict majority of the crew: 1 for a solo crew, 2 for 2–3, 3 for 4–5, …
export function doneQuorumFor(crewSize: number): number {
  return Math.floor(Math.max(1, crewSize) / 2) + 1
}

// !done ballots that still count — e.g. a crew member who voted !done and then left no longer does.
function countDone(doneVoters: string[], isEligible?: (user: string) => boolean): number {
  return isEligible ? doneVoters.filter(isEligible).length : doneVoters.length
}

// Timer-end resolution: "done" wins only if it strictly beats every option (ties go to the option).
export function timerResolution(st: VoteState, isEligible?: (user: string) => boolean): { winnerIdx: number; reason: VoteResolution['reason'] } {
  const winnerIdx = pluralityWinner(st.tallies)
  const best = st.tallies[winnerIdx] ?? 0
  if (countDone(st.doneVoters, isEligible) > best) return { winnerIdx, reason: 'done_command' }
  return { winnerIdx, reason: 'timer' }
}

// The highest-tallied option that's still allowed (e.g. still affordable after a refresh spent
// money). Ties go leftmost. -1 if no allowed option received a vote.
export function bestAllowedWinner(tallies: number[], isAllowed: (idx: number) => boolean): number {
  let best = -1
  for (let i = 0; i < tallies.length; i++) {
    if (tallies[i] > 0 && isAllowed(i) && (best === -1 || tallies[i] > tallies[best])) best = i
  }
  return best
}

// A !done ballot replaces the user's option vote. It resolves the vote early only once it reaches
// the quorum AND strictly out-polls the leading option (so a minority !done can't override more
// option votes, and ties still go to the option — same rule as timerResolution).
export function applyDoneBallot(prev: VoteState, user: string, quorum: number, isEligible?: (user: string) => boolean): VoteState {
  if (prev.resolved || prev.doneVoters.includes(user)) return prev
  const tallies = [...prev.tallies]
  const voters = { ...prev.voters }
  const prevChoice = voters[user]
  if (prevChoice !== undefined && prevChoice >= 0 && prevChoice < tallies.length) tallies[prevChoice]--
  delete voters[user]
  const doneVoters = [...prev.doneVoters, user]
  return maybeCloseEarly({ ...prev, tallies, voters, doneVoters }, quorum, isEligible)
}

// Early close: !done has reached the quorum AND strictly out-polls the leading option.
// Checked after every ballot, so an option voter switching away can also tip it.
function maybeCloseEarly(next: VoteState, quorum: number | undefined, isEligible?: (user: string) => boolean): VoteState {
  if (quorum === undefined) return next
  const leading = next.tallies[pluralityWinner(next.tallies)] ?? 0
  const done = countDone(next.doneVoters, isEligible)
  if (done < Math.max(1, quorum) || done <= leading) return next
  return {
    ...next,
    resolved: true,
    timeLeftMs: 0,
    pendingResolution: { winnerIdx: pluralityWinner(next.tallies), reason: 'done_command' },
  }
}

// An option ballot replaces the user's previous option vote and withdraws any !done ballot.
// Pass `quorum` (when !done is enabled) so a switch that leaves !done out-polling closes early.
export function applyOptionBallot(
  prev: VoteState, user: string, idx: number, quorum?: number, isEligible?: (user: string) => boolean,
): VoteState {
  if (prev.resolved || idx < 0 || idx >= prev.tallies.length) return prev
  const prevChoice = prev.voters[user]
  if (prevChoice === idx) return prev
  const tallies = [...prev.tallies]
  if (prevChoice !== undefined && prevChoice >= 0 && prevChoice < tallies.length) tallies[prevChoice]--
  tallies[idx]++
  const doneVoters = prev.doneVoters.filter(u => u !== user)
  return maybeCloseEarly({ ...prev, tallies, doneVoters, voters: { ...prev.voters, [user]: idx } }, quorum, isEligible)
}
