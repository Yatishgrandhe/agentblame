// Ten small coding tasks for the real-session evaluation (bench/real/run.js).
//
// Each task's seed repo is bench/real/fixtures/<id>/: 2 to 4 human-written files,
// 30 to 120 lines each. `kind` says what the agent is expected to do:
//   edit    changes existing seed files only
//   create  adds new files only
//   both    changes existing files and adds new ones
// `prompt` is the task text; run.js appends the working-directory and git rules.

export const TASKS = [
  {
    id: 'js-validate-config',
    title: 'Validate parseConfig input',
    language: 'js',
    kind: 'edit',
    prompt: 'Add input validation to parseConfig in src/config.js. Throw a ConfigError (define it in src/config.js and export it) when port is missing or not an integer from 1 to 65535, and when timeout is negative or not a number. Add unit tests for these cases to test/config.test.js using node:test, and run them with node --test test/',
  },
  {
    id: 'js-retry-helper',
    title: 'Extract retry helper in client',
    language: 'js',
    kind: 'edit',
    prompt: 'Refactor the duplicated retry logic in src/client.js (the get and post methods) into one private helper method called withRetry. Keep the public behavior, the constructor options and the exports the same. Check that the module still loads with node -e "require(\'./src/client\')"',
  },
  {
    id: 'py-verbose-flag',
    title: 'Add --verbose flag to CLI',
    language: 'py',
    kind: 'edit',
    prompt: 'Add a --verbose flag to the top-level parser in cli.py. When it is set, configure the logging module at DEBUG level and log each row that report.py processes at debug level. Without the flag, keep the default INFO level. Do not change what is printed on stdout',
  },
  {
    id: 'js-paginate-fix',
    title: 'Fix off-by-one in paginate',
    language: 'js',
    kind: 'edit',
    prompt: 'Fix the off-by-one bug in paginate() in src/paginate.js: every page currently drops its last item. Add a regression test to test/paginate.test.js that covers a middle page and a short last page. Run node --test test/',
  },
  {
    id: 'js-rate-limit',
    title: 'Token bucket rate limiter',
    language: 'js',
    kind: 'create',
    prompt: 'Create a new module src/rate_limit.js that exports a TokenBucket class. It takes capacity and refillPerSecond, accepts an injectable clock function for tests, and has tryTake(n = 1), which returns a boolean, and msUntilAvailable(n = 1). Add unit tests in test/rate_limit.test.js using node:test, and run them with node --test test/. Do not modify existing files',
  },
  {
    id: 'js-storage-async',
    title: 'Convert storage to async/await',
    language: 'js',
    kind: 'edit',
    prompt: 'Convert the callback-based methods of Storage in src/storage.js, and the open and copyAll functions, to async/await so they return promises. Keep the exported names. Update test/storage.test.js so it awaits those functions instead of using callbacks. Run node --test test/',
  },
  {
    id: 'py-csv-export',
    title: 'CSV export for summarize',
    language: 'py',
    kind: 'both',
    prompt: 'Add CSV output. Create exporter.py with a function write_csv(orders, fh) that writes one row per customer with the header customer,total, using the totals from models.total_by_customer. In cli.py add a --format option with choices text and csv to the summarize command, defaulting to text. When csv is chosen, write through exporter.write_csv to stdout',
  },
  {
    id: 'py-inventory-tests',
    title: 'Unit tests for Inventory',
    language: 'py',
    kind: 'create',
    prompt: 'Create tests/test_inventory.py with unittest test cases for the Inventory class in inventory.py. Cover add, remove, reserve and release, the InsufficientStock errors, and low_stock. Do not modify existing files. Run the tests with python3, for example python3 -m unittest discover -s tests -t .',
  },
  {
    id: 'js-feed-relative-dates',
    title: 'Relative timestamps in feed',
    language: 'js',
    kind: 'both',
    prompt: 'Add a formatRelative(date, now) helper to src/dates.js. It returns "just now" under a minute, "N minutes ago" under an hour, "N hours ago" under a day, "yesterday" for one day ago, and the YYYY-MM-DD form from formatDate for anything older. Use it for the timestamps in src/feed.js in place of the date and time pair. Add tests in a new file test/dates.test.js using node:test',
  },
  {
    id: 'py-cache-lru',
    title: 'LRU eviction for TTLCache',
    language: 'py',
    kind: 'both',
    prompt: 'Add LRU eviction to the cache. Create lru.py with an LRUIndex class that tracks key recency with touch, add and evict_oldest methods. Use it in cache.py so that TTLCache evicts the least recently used entry when config.max_entries is reached. Keep the public API of TTLCache unchanged',
  },
];
