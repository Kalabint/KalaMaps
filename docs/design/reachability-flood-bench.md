---
title: Reachability flood benchmark
parent: Design
---

# Reachability flood: benchmark

`/api/reachability` (fuposta `bp_reachability.py`) floods H3 res-10 cells outward from a clicked
origin with Dijkstra, using recorded speeds, and returns every cell inside the time budget: the
Travel-time mode of `/map`. Algorithm and limits: [Data Flow](../dataflow.html#reachability). Two
choices in it look as if they could be simplified, and the figures say why not.

## One cell is popped at a time

A cell is final when popped, which holds only once every cheaper cell has relaxed it. Popping 200
cells at once, to save database round trips, finalises cells at whatever cost they carry: from two
city origins on budgets of 30 to 60 min the result lacked 30 to 70 % of the area, with times a
median 4 to 19 min too long.

The round trips are saved by looking ahead instead: on a cache miss the speeds around the next
`_PREFETCH_HORIZON` (200) heap entries are fetched too, and peeking at the heap never pops. A
horizon of 50 quadrupled the query count; 800 spent more on `grid_disk` than it saved.

## The direction bins are all named

The primary key of `km_h3_agg_by_dir` is `(resolution, direction_bin, cell)`, and the flood wants
every bin of some cells. With the middle column left out, PostgreSQL 17 (no btree skip scan) walks
the whole `resolution = 10` subtree; `direction_bin = ANY(ARRAY[0..11])` lets the index use all
three columns:

| query on 1200 cells, median of 3 | ms    | buffers |
| -------------------------------- | ----- | ------- |
| bins not named                   | 102.3 | 9,290   |
| bins named                       | 26.8  | 18,194  |

Not named, this one lookup was 94 to 98 % of the flood's time.
