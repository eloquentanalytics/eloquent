export interface TallyResult {
  poll_type: string;
  tally: Record<string, number>;
  winning_option: string | null;
  is_tie: boolean;
}

export function tallyFPTP(
  votes: { chosen_option: string | null }[],
  options: string[],
): TallyResult {
  const tally: Record<string, number> = {};
  for (const opt of options) {
    tally[opt] = 0;
  }

  for (const vote of votes) {
    if (vote.chosen_option && vote.chosen_option in tally) {
      tally[vote.chosen_option]++;
    }
  }

  const maxCount = Math.max(...Object.values(tally));
  if (maxCount === 0) {
    return { poll_type: "fptp", tally, winning_option: null, is_tie: false };
  }

  const winners = Object.entries(tally).filter(([, count]) => count === maxCount);
  const is_tie = winners.length > 1;
  const winning_option = is_tie ? null : winners[0][0];

  return { poll_type: "fptp", tally, winning_option, is_tie };
}

export function tallyVotes(
  pollType: string,
  votes: { chosen_option: string | null }[],
  options: string[],
): TallyResult {
  switch (pollType) {
    case "fptp":
      return tallyFPTP(votes, options);
    default:
      throw new Error(`Unknown poll type: ${pollType}`);
  }
}
