# Evidence Workbench

A CSV analysis tool that runs entirely in the browser. It reads a file, reports what is wrong with it, looks for changes and unusual days, and writes the findings as plain sentences. Every number in those sentences carries the query that produced it. Click a number to load its query, and see the same number come back.

Live demo: https://data-analysis-nine.vercel.app/

![The workbench with the sample dataset: findings on the left, the query builder, a daily chart and the result table on the right](docs/screenshot.png)

The demo opens with a synthetic dataset: one year of orders (50,212 rows) for a shop that does not exist. It has planted problems, such as repeated rows, missing regions, a mistyped amount and a one-day spike, and the tests check that the workbench finds them.

## What it does

- Reads CSV files with commas, semicolons or tabs, quoted cells, line breaks inside quotes and rows of the wrong length.
- Works out a type for each column and counts the values that do not fit it.
- Reports missing values, exact repeated rows, mixed types, one-value columns and outliers, with row numbers.
- Finds unusual days and lasting changes in a time series, and says which method it used.
- Runs queries: filter, group (by value, day, week or month), count, sum, mean, median, min, max, sort and limit. Results come as a table and an SVG chart, and export to CSV.
- Recomputes every figure on the page from its query and flags any that differ. The button "Change one figure to test this check" lets you see a mismatch being caught.

## What it is not

- Not a database or a BI suite. It handles one file at a time, has no joins, and groups by one column.
- Not a hosted service. There is no server, account, API key or saved state.
- Not a language model. The sentences come from fixed rules in [`src/engine/statements.ts`](src/engine/statements.ts).

## How it fits together

```mermaid
flowchart LR
  subgraph tab [Main thread]
    UI[React UI]
    Hook[useWorkbench]
  end
  subgraph worker [Web Worker, one per dataset]
    Parser[Streaming CSV reader]
    Table[(Dictionary-encoded columns)]
    Query[Query engine]
    Rules[Finding rules]
    Verify[Verifier]
  end
  File[CSV file or sample] -->|chunks| Parser --> Table
  Table --> Query
  Rules -->|run queries| Query
  Rules -->|sentences, each number with its query| Hook
  Verify -->|run the same queries again| Query
  UI <--> Hook
  Hook -->|query| Query
  Hook -->|figures as shown on screen| Verify
```

| Path | Contents |
| --- | --- |
| `src/engine/` | The core: parser, types, table, query, statistics, findings, export. Plain TypeScript with no React and no browser API. `tsconfig.engine.json` compiles it without the DOM library, so using one is a type error. |
| `src/worker.ts` | Runs the engine off the main thread and measures each run. |
| `src/useWorkbench.ts` | Starts, replaces and cancels workers. |
| `src/components/` | The interface and the SVG charts. |

## Decisions and trade-offs

**A figure is a value plus its query.** The rules cannot write a number any other way, and a test checks that the fixed wording holds no digits. The verifier receives the figures as the page shows them, not the worker's own copy. It proves that a number and its query agree. It does not prove that the query engine is right, since both use it. That is the job of the engine tests, which include 300 random queries compared with a plain row-by-row calculation.

**Columns are dictionary-encoded.** Each column stores its distinct texts once, plus one integer per row. Reading a number, testing a filter or finding a group happens once per distinct text, and the row loops only read typed arrays. The cost is a hash lookup per cell while reading, which gives little back on columns where every value is different.

**Cancel means terminating the worker.** A new file gets a new worker, and the open dataset is replaced only when that worker succeeds. Cancelling stops even a busy loop at once and leaves the old dataset working. For a moment, both datasets are in memory.

**Outliers use the median absolute deviation.** With a mean and standard deviation, one huge value widens the range so far that it hides the others. The median does not move that way. On skewed data the rule also marks genuine large values, so the page calls them "far from the rest", not errors. It stays silent when more than half of the values are equal, or when there are fewer than 20.

**A day is compared with the same weekday.** The expected value is the median of the four cycles before and after. That handles a weekly pattern without fitting a model. It does not handle yearly seasons or holidays.

**Nothing is repaired silently.** Repeated rows, short rows and unreadable values stay in the data. They are reported, and sums and averages say how many rows they had to leave out.

**The content security policy blocks all connections.** `connect-src 'none'` in [`vercel.json`](vercel.json) applies to the page and the worker, so the browser itself refuses `fetch` and similar calls. `npm run preview` sends the same headers.

**Only sample queries go in the address bar.** A query on your own file could contain values from it, so it is never written to the URL.

## Limits

- 100 MB, 1,000,000 rows and 100 columns per file. Larger files are refused with a reason.
- Dates are read and grouped in UTC, and weeks start on Monday. If every date in a column fits both MM/DD and DD/MM, it is read as MM/DD and the page says so.
- Numbers use JavaScript doubles. Whole numbers too long to hold exactly are kept as text, and so are codes with a leading zero.
- `NA` is kept as a value because it is also a country and region code. Blank cells, `null`, `n/a` and `nan` count as missing.
- A result holds at most 10,000 rows, and an export contains the result, not the whole file.
- Reading speed depends on the device. The page shows the rows, time and rows per second it measured for the file you opened.

## Run it

You need Node.js 24.

```sh
npm ci
npm run dev        # development server
npm test           # engine tests
npm run typecheck
npm run lint
npm run build
npm run preview    # production build with the production headers
```

The tests in `src/engine/*.test.ts` cover the parser (including one small file cut at every possible pair of positions), type inference, each aggregate with missing values and empty groups, date grouping under three system time zones, outliers, repeated rows, the verifier and export escaping. The interface has no automated tests.

The typeface is [Archivo](https://github.com/Omnibus-Type/Archivo), under the SIL Open Font License.
