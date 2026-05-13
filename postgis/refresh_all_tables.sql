-- Manual refresh script for all KalaMaps thinned tables
-- Run this to immediately process all zoom levels

\echo 'Starting manual refresh of all KalaMaps tables...'
\echo ''

\echo '[1/9] Processing kalaMaps_8192m_2048min (Zoom 0)...'
SELECT spatial_data_pruner_setup('kalaMaps_8192m_2048min', 8192, 2048);
\echo '[OK] Completed kalaMaps_8192m_2048min'
\echo ''

\echo '[2/9] Processing kalaMaps_1024m_512min (Zoom 5)...'
SELECT spatial_data_pruner_setup('kalaMaps_1024m_512min', 1024, 512);
\echo '[OK] Completed kalaMaps_1024m_512min'
\echo ''

\echo '[3/9] Processing kalaMaps_512m_256min (Zoom 8)...'
SELECT spatial_data_pruner_setup('kalaMaps_512m_256min', 512, 256);
\echo '[OK] Completed kalaMaps_512m_256min'
\echo ''

\echo '[4/9] Processing kalaMaps_256m_128min (Zoom 10)...'
SELECT spatial_data_pruner_setup('kalaMaps_256m_128min', 256, 128);
\echo '[OK] Completed kalaMaps_256m_128min'
\echo ''

\echo '[5/9] Processing kalaMaps_128m_64min (Zoom 12)...'
SELECT spatial_data_pruner_setup('kalaMaps_128m_64min', 128, 64);
\echo '[OK] Completed kalaMaps_128m_64min'
\echo ''

\echo '[6/9] Processing kalaMaps_64m_64min (Zoom 13)...'
SELECT spatial_data_pruner_setup('kalaMaps_64m_64min', 64, 64);
\echo '[OK] Completed kalaMaps_64m_64min'
\echo ''

\echo '[7/9] Processing kalaMaps_32m_64min (Zoom 14)...'
SELECT spatial_data_pruner_setup('kalaMaps_32m_64min', 32, 64);
\echo '[OK] Completed kalaMaps_32m_64min'
\echo ''

\echo '[8/9] Processing kalaMaps_16m_64min (Zoom 15)...'
SELECT spatial_data_pruner_setup('kalaMaps_16m_64min', 16, 64);
\echo '[OK] Completed kalaMaps_16m_64min'
\echo ''

\echo '[9/9] Processing kalaMaps_8m_64min (Zoom 16)...'
SELECT spatial_data_pruner_setup('kalaMaps_8m_64min', 8, 64);
\echo '[OK] Completed kalaMaps_8m_64min'
\echo ''

\echo '========================================='
\echo 'All tables refreshed successfully!'
\echo '========================================='
