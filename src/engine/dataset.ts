import { CsvReader, type Delimiter } from "./csv";
import { addRowChecks } from "./statements";
import { TableBuilder, type Table } from "./table";

export type Loaded = {
  table: Table;
  delimiter: Delimiter;
  /** Problems with the file itself, which no query can show. */
  notes: string[];
};

/** Reads CSV text into a table. `onChunk` runs after every chunk with the rows read so far. */
export async function loadCsv(chunks: AsyncIterable<string> | Iterable<string>, onChunk: (rows: number) => void = () => {}): Promise<Loaded> {
  const builder = new TableBuilder();
  const reader = new CsvReader(builder.add);
  let badBytes = false;
  for await (const chunk of chunks) {
    if (chunk.includes("\0")) throw new Error("This is not a text file. Save the sheet as CSV (UTF-8) and open that file instead.");
    badBytes ||= chunk.includes("\uFFFD");
    reader.push(chunk);
    onChunk(builder.rows);
  }
  reader.end();
  const table = builder.finish();
  addRowChecks(table, builder.ragged);

  const notes: string[] = [];
  if (reader.unclosedQuoteLine) notes.push(`A quoted cell opens on line ${reader.unclosedQuoteLine} and never closes, so everything after it was read as one cell.`);
  if (reader.textAfterQuote.length > 0) notes.push(`Line ${reader.textAfterQuote[0]} has text after a closing quote (${reader.textAfterQuote.length} such cells in the file). The text was kept.`);
  if (builder.blankLines > 0) notes.push(builder.blankLines === 1 ? "1 blank line was skipped." : `${builder.blankLines} blank lines were skipped.`);
  if (badBytes) notes.push("Some characters are not valid UTF-8 and show as \uFFFD. Save the file as CSV (UTF-8) to fix them.");
  for (const c of table.columns) if (c.ambiguous) notes.push(`Every date in ${c.name} fits both MM/DD and DD/MM. It was read as MM/DD.`);
  return { table, delimiter: reader.delimiter!, notes };
}
