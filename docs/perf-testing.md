# Performance testing

Performance tests run via [nrf-performance-tests](https://github.com/DEFRA/nrf-performance-tests) using JMeter. The submodule is included at `performance-tests/` and its container is built and started when you trigger a run, not with `tilt up`.

## Running a test

1. Start the full stack with `tilt up` and wait for all services to be healthy.
2. In the Tilt dashboard, find the **performance-tests** card (under the **perf** label).
3. Click **Run perf tests**. The button builds and starts the container if needed, then executes `entrypoint.sh` inside it against the running frontend. The first run takes longer while the image builds.

The test runs the default `test` scenario — three JMeter thread groups (homepage, submit-quote, upload) in parallel. It will take several minutes.

Every iteration starts by entering an invited email address on the private beta access page, because the service is behind the private beta gate. The address is `nrfjourneytests@gmail.com` unless `PRIVATE_BETA_EMAIL` is set, and it has to be on the invite list of the environment under test. Locally it is on the list once the journey tests have run; otherwise add it at `http://localhost:3002/private-beta-users`. In perf-test it has to be added in that environment's admin before a run.

## Viewing results

Results are written to `performance-tests/reports/` on your host. Open the HTML report in a browser:

```bash
open performance-tests/reports/index.html
```

The report breaks KPIs down per journey: `GET homepage`, `Submit quote`, and `Upload boundary flow`.

Only the HTML report and the JMeter log reach your host (`performance-tests/reports/` and `performance-tests/logs/` — the only two mounted directories). The raw `.jtl` results file is written to the container's working directory (`/opt/perftest/<timestamp>-perftest-<scenario>-report.jtl`) and is lost when the container goes away. The contents of `reports/` are cleared automatically at the start of each run.

A local run also always **exits 1**: with `RESULTS_OUTPUT_S3_PATH` unset (it is set nowhere locally), the entrypoint fails at the S3-upload step after JMeter has finished. That is expected — by then the HTML report is already in `reports/`.

## Tuning the load profile

The **Run perf tests** button has inline inputs for the most common variables. Change them before clicking to adjust the run:

| Input              | Default | Description                        |
|--------------------|---------|------------------------------------|
| Threads per journey | `35`   | Concurrent users per thread group  |
| Ramp-up (s)        | `30`    | Time to reach full thread count    |
| Duration (s)       | `300`   | Maximum test duration              |
| Scenario           | `test`  | JMeter scenario file (without .jmx)|

With the defaults, the service sees 3 × 35 = 105 concurrent sessions (one thread group per journey).
