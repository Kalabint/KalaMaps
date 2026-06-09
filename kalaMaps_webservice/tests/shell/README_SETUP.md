# PostgreSQL Functions and Cron Jobs Setup

This directory contains scripts for setting up and testing the KalaMaps GPS data thinning system.

## Quick Start

### 1. Setup PostgreSQL Functions and Cron Jobs

Run this script to install the spatial data pruner functions and configure automated cron jobs:

```bash
cd kalaMaps_webservice/tests/shell
./setup_pg_functions_and_cron.sh
```

**What it does:**

- Verifies PostgreSQL container is running
- Checks database connectivity
- Verifies required extensions (postgis, pg_cron)
- Installs `spatial_data_pruner_kalamaps()` function
- Installs `spatial_data_pruner_setup()` function
- Configures 9 cron jobs for automated data thinning
- Displays cron job schedule

### 2. Verify Data and Test MVT

After setup, verify that data exists and MVT tiles are working:

```bash
./test_mvt_data_final.sh
```

**What it does:**

- Checks all 9 thinned tables for data
- Calculates correct tile coordinates based on data extent
- Verifies data exists in tile bounds
- Provides MVT endpoint URL for testing

## Cron Job Schedule

The system automatically processes GPS data at different intervals based on zoom level detail:

| Zoom | Table                    | Distance | Time    | Schedule               |
| ---- | ------------------------ | -------- | ------- | ---------------------- |
| 0    | `kalaMaps_8192m_2048min` | 8192m    | 2048min | Every 2 hours (at :17) |
| 5    | `kalaMaps_1024m_512min`  | 1024m    | 512min  | Every hour (at :43)    |
| 8    | `kalaMaps_512m_256min`   | 512m     | 256min  | Every 30 minutes       |
| 10   | `kalaMaps_256m_128min`   | 256m     | 128min  | Every 15 minutes       |
| 12   | `kalaMaps_128m_64min`    | 128m     | 64min   | Every 8 minutes        |
| 13   | `kalaMaps_64m_64min`     | 64m      | 64min   | Every 7 minutes        |
| 14   | `kalaMaps_32m_64min`     | 32m      | 64min   | Every 6 minutes        |
| 15   | `kalaMaps_16m_64min`     | 16m      | 64min   | Every 5 minutes        |
| 16   | `kalaMaps_8m_64min`      | 8m       | 64min   | Every 4 minutes        |

## Manual Operations

### Manually Trigger Data Processing

To immediately process all tables:

```bash
docker exec -i kalaMaps_postgis psql -U kalamaps_user -d traccar_db < postgis/refresh_all_tables.sql
```

Or trigger a specific table:

```sql
CALL spatial_data_pruner_setup('kalaMaps_256m_128min', 256, 128);
```

### Monitor Cron Job Execution

View scheduled jobs:

```sql
SELECT jobid, jobname, schedule, command, active
FROM cron.job
WHERE jobname LIKE 'kalamaps_%_pruner'
ORDER BY jobname;
```

View execution history:

```sql
SELECT
    jobid,
    runid,
    job_pid,
    database,
    username,
    command,
    status,
    return_message,
    start_time,
    end_time
FROM cron.job_run_details
WHERE jobid IN (SELECT jobid FROM cron.job WHERE jobname LIKE 'kalamaps_%_pruner')
ORDER BY start_time DESC
LIMIT 20;
```

### Disable/Enable Cron Jobs

Disable a specific job:

```sql
UPDATE cron.job SET active = false WHERE jobname = 'kalamaps_128m_64min_pruner';
```

Enable a job:

```sql
UPDATE cron.job SET active = true WHERE jobname = 'kalamaps_128m_64min_pruner';
```

Disable all KalaMaps jobs:

```sql
UPDATE cron.job SET active = false WHERE jobname LIKE 'kalamaps_%_pruner';
```

## Troubleshooting

### Functions Not Found

If you get "procedure does not exist" errors:

```bash
./setup_pg_functions_and_cron.sh
```

### No Data in Tables

Check if cron jobs are running:

```sql
SELECT * FROM cron.job_run_details
WHERE jobid IN (SELECT jobid FROM cron.job WHERE jobname LIKE 'kalamaps_%_pruner')
ORDER BY start_time DESC LIMIT 5;
```

Manually trigger refresh:

```bash
docker exec -i kalaMaps_postgis psql -U kalamaps_user -d traccar_db < postgis/refresh_all_tables.sql
```

### Check Table Sizes

```sql
SELECT
    table_name,
    pg_size_pretty(pg_total_relation_size(quote_ident(table_name))) as size,
    (SELECT COUNT(*) FROM "kalaMaps_8192m_2048min") as row_count
FROM information_schema.tables
WHERE table_schema = 'public'
AND table_name LIKE 'kalaMaps_%'
ORDER BY table_name;
```

### Verify Source Data

Check if source data exists:

```sql
SELECT
    COUNT(*) as total_positions,
    COUNT(DISTINCT deviceid) as device_count,
    MIN(fixtime) as earliest,
    MAX(fixtime) as latest
FROM tc_positions;
```

## Architecture

### Data Flow

1. **Source**: `tc_positions` table (Traccar GPS positions)
2. **Processing**: `spatial_data_pruner_kalamaps()` function
   - Filters by distance threshold
   - Filters by time threshold
   - Applies 30-second future check for accuracy
   - Randomly samples skipped points to preserve patterns
3. **Output**: 9 thinned tables for different zoom levels
4. **Serving**: MVT endpoint queries appropriate table based on zoom level

### Functions

- **`spatial_data_pruner_kalamaps(table, distance, time)`**
  - Main processing logic
  - Iterates through each device's positions
  - Applies distance and time-based filtering
  - Inserts significant data points

- **`spatial_data_pruner_setup(table, distance, time)`**
  - Wrapper function
  - Creates table if it doesn't exist
  - Creates spatial indexes
  - Calls pruner function

## Files

- `setup_pg_functions_and_cron.sh` - Main setup script
- `test_mvt_data_final.sh` - Data verification test
- `test_mvt_data_simple.sh` - Simplified MVT test
- `test_mvt_filtering.sh` - Security and filtering tests
- `lib_test_users.sh` - Shared authentication library

## Related Documentation

- `postgis/ReadMe.md` - Detailed algorithm documentation
- `kalaMaps_webservice/README.md` - Webservice documentation
