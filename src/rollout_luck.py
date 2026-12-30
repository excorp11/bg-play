#!/usr/bin/env python3
# The one change to Open Sage's rollout.cpp (MPL-2.0), made at build time (29 December 2026; claude/flaw-2026-12-29-rollout-luck-correction.md).
# A rollout takes an estimate of the dice luck off each game: the value of the rolled dice less the average over the 21 rolls. The
# average is over the 1-ply network's favourite on each roll, but 2.1 valued the rolled dice by the move that was PLAYED. Where the
# 2-ply or 3-ply search plays another move than that favourite, the difference between the two was booked as luck, which then no
# longer averages zero: at a match score where gammons decide, up to 0.10 on a play. The luck is now the favourite's value on the
# rolled dice every time, whatever is played. Nothing else changes: games without the correction are the same to the last digit.
# usage: rollout_luck.py <rollout.cpp> <patched copy>. It stops when the source is not the one it was written for (a newer release:
# its notes say that its new drivers do this already; look before carrying it over).
import sys
OLD_START = '''            std::array<float, NUM_OUTPUTS> actual_probs;
            if (move1_entry) {
                actual_probs = move1_entry->roll_best_probs[actual_idx];
            } else if (using_base &&
'''
OLD_END = '''                    clamp_probs_to_board(actual_probs, chosen);
                }
            }

            // Per-branch cubeful VR luck (only when cube_active)
'''
NEW = '''            // (the tiles' change, rollout_luck.py) always the 1-ply favourite on the rolled dice, as in the mean above
            const std::array<float, NUM_OUTPUTS>& actual_probs = roll_best_probs[actual_idx];

            // Per-branch cubeful VR luck (only when cube_active)
'''
s = open(sys.argv[1], encoding='utf-8').read()
assert s.count(OLD_START) == 1 and s.count(OLD_END) == 1, 'rollout.cpp is not the source this change was written for'
i, j = s.index(OLD_START), s.index(OLD_END) + len(OLD_END)
assert 0 < j - i < 2200, 'the block has another length than expected'
open(sys.argv[2], 'w', encoding='utf-8').write(s[:i] + NEW + s[j:])
