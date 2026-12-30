/**
 * Makes the IFSC codes in the database match the latest list from github.com/razorpay/ifsc, which is
 * built from RBI and NPCI lists. Run it about every three months.
 *
 *   npm run ifsc:update                                  shows what would change, writes nothing
 *   npm run ifsc:update -- --apply                       adds, updates and removes codes
 *   npm run ifsc:update -- --apply --allow-many-removals also when it removes more than usual
 *
 * It is safe to run again if it stops halfway. The API shows new counts after about 10 minutes,
 * when ifsc.service.ts's cached ones expire.
 */
import { createHash } from 'crypto';
import mongoose from 'mongoose';
import { dbConnection, getDb } from '../src/database';

const LATEST_RELEASE_URL = 'https://api.github.com/repos/razorpay/ifsc/releases/latest';
const LIST_FILE = 'IFSC.csv';
/** Give up on a download after this long. The list is about 36 MB. */
const DOWNLOAD_TIMEOUT_MS = 5 * 60 * 1000;

const IFSC_DB = 'data';
const IFSC_COLLECTION = 'ifsc_codes';
const WRITE_BATCH_SIZE = 1000;
/** Codes between two progress lines. */
const PROGRESS_EVERY = 20_000;

const APPLY_FLAG = '--apply';
const ALLOW_REMOVALS_FLAG = '--allow-many-removals';
/** A list this much smaller than the database is taken as broken, whatever the flags. */
const MIN_LIST_SHARE = 0.9;
/** Removing a larger share of the database than this needs ALLOW_REMOVALS_FLAG. */
const MAX_REMOVED_SHARE = 0.03;
const SAMPLE_SIZE = 5;
const TOP_BANKS_SIZE = 15;

const IFSC_PATTERN = /^[A-Z]{4}0[A-Z0-9]{6}$/;
const BANK_CODE_LENGTH = 4;
/** Names the list leaves blank. The rest of those banks are printed at the end of each run. */
const MISSING_BANK_NAMES: Record<string, string> = { TNGB: 'Tamil Nadu Grama Bank' };
const LIST_COLUMNS = [
  'BANK', 'IFSC', 'BRANCH', 'CENTRE', 'DISTRICT', 'STATE', 'ADDRESS', 'CONTACT', 'IMPS',
  'RTGS', 'CITY', 'ISO3166', 'NEFT', 'MICR', 'UPI', 'SWIFT',
] as const;

type ListRow = Record<(typeof LIST_COLUMNS)[number], string>;

/** The fields this script writes. Documents can have others (bank_meta), which it leaves alone. */
interface IfscRecord {
  ifsc: string;
  bank_code: string;
  bank: string;
  branch: string | null;
  city: string | null;
  district: string | null;
  state: string | null;
  address: string | null;
  contact: string | null;
  micr: string | null;
  swift: string | null;
  iso3166: string | null;
  imps: boolean;
  neft: boolean;
  rtgs: boolean;
  upi: boolean;
}

type IfscDocument = IfscRecord & { _id: string };

interface Release {
  tag_name: string;
  published_at: string;
  assets: { name: string; browser_download_url: string; digest: string | null }[];
}

async function download(url: string): Promise<Response> {
  const response = await fetch(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`${url} answered ${response.status}.`);
  return response;
}

async function downloadList(): Promise<{ release: Release; csv: string }> {
  const release = (await (await download(LATEST_RELEASE_URL)).json()) as Release;
  const asset = release.assets.find(({ name }) => name === LIST_FILE);
  if (!asset?.digest) throw new Error(`Release ${release.tag_name} has no ${LIST_FILE} with a checksum.`);

  const file = Buffer.from(await (await download(asset.browser_download_url)).arrayBuffer());
  const digest = `sha256:${createHash('sha256').update(file).digest('hex')}`;
  if (digest !== asset.digest) throw new Error('The downloaded list is damaged (wrong checksum). Try again.');
  return { release, csv: file.toString('utf8') };
}

/** Rows of a CSV text. Quoted fields may hold commas, line breaks and doubled quotes. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  const endRow = () => {
    rows.push([...row, field.replace(/\r$/, '')]);
    row = [];
    field = '';
  };

  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char !== '"') field += char;
      else if (text[i + 1] === '"') field += text[++i];
      else quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === ',') {
      row.push(field);
      field = '';
    } else if (char === '\n') endRow();
    else field += char;
  }
  if (field || row.length > 0) endRow();
  return rows;
}

function parseBoolean(value: string, ifsc: string): boolean {
  if (value !== 'true' && value !== 'false') throw new Error(`${ifsc} has "${value}" where true or false belongs.`);
  return value === 'true';
}

/** The list by IFSC code. Throws when its format is not the expected one. */
function readList(csv: string): Map<string, IfscRecord> {
  const [header, ...rows] = parseCsv(csv);
  const missing = LIST_COLUMNS.filter((column) => !header.includes(column));
  if (missing.length > 0) throw new Error(`The list has no column ${missing.join(', ')}. Its format changed.`);

  const records = new Map<string, IfscRecord>();
  for (const cells of rows) {
    const row = Object.fromEntries(header.map((column, i) => [column, (cells[i] ?? '').trim()])) as ListRow;
    const ifsc = row.IFSC;
    if (cells.length !== header.length || !IFSC_PATTERN.test(ifsc) || records.has(ifsc)) {
      throw new Error(`The list has a broken or repeated row: ${cells.join(',')}`);
    }
    // The list has these two mixed up: CENTRE and DISTRICT both hold the city, CITY holds the district.
    if (row.DISTRICT !== row.CENTRE) {
      throw new Error(`${ifsc}: DISTRICT and CENTRE differ, so the list may have fixed its columns. Check city and district below.`);
    }
    const bankCode = ifsc.slice(0, BANK_CODE_LENGTH);
    records.set(ifsc, {
      ifsc,
      bank_code: bankCode,
      bank: row.BANK || MISSING_BANK_NAMES[bankCode] || bankCode,
      branch: row.BRANCH || null,
      city: row.CENTRE || null,
      district: row.CITY || null,
      state: row.STATE || null,
      address: row.ADDRESS || null,
      contact: row.CONTACT || null,
      micr: row.MICR || null,
      swift: row.SWIFT || null,
      iso3166: row.ISO3166 || null,
      imps: parseBoolean(row.IMPS, ifsc),
      neft: parseBoolean(row.NEFT, ifsc),
      rtgs: parseBoolean(row.RTGS, ifsc),
      upi: parseBoolean(row.UPI, ifsc),
    });
  }
  return records;
}

/** "HDFC 120, SBIN 15": the largest counts, for reading at a glance. */
function topCounts(names: string[]): string {
  const counts = new Map<string, number>();
  names.forEach((name) => counts.set(name, (counts.get(name) ?? 0) + 1));
  return [...counts]
    .sort(([, a], [, b]) => b - a)
    .slice(0, TOP_BANKS_SIZE)
    .map(([name, count]) => `${name} ${count}`)
    .join(', ');
}

function printGroup(title: string, records: IfscRecord[]) {
  console.log(`\n${title}: ${records.length}`);
  if (records.length === 0) return;
  console.log(`  by bank: ${topCounts(records.map((record) => record.bank_code))}`);
  records.slice(0, SAMPLE_SIZE).forEach(({ ifsc, bank, branch }) => console.log(`  ${ifsc}  ${bank}, ${branch}`));
}

async function main() {
  const apply = process.argv.includes(APPLY_FLAG);
  const allowRemovals = process.argv.includes(ALLOW_REMOVALS_FLAG);

  console.log('Downloading the latest list...');
  const { release, csv } = await downloadList();
  const list = readList(csv);
  console.log(`List ${release.tag_name} of ${release.published_at.slice(0, 10)}: ${list.size} codes.`);

  console.log('Connecting to the database...');
  await dbConnection();
  console.log('Connected. Reading the saved codes, which can take a few minutes...');
  const collection = getDb(IFSC_DB).collection<IfscDocument>(IFSC_COLLECTION);

  const added = new Map(list);
  const changed: IfscRecord[] = [];
  const changedFields: string[] = [];
  const removed: IfscDocument[] = [];
  let savedCount = 0;
  // Without bank_meta, which isn't compared, there is much less to download
  for await (const saved of collection.find({}, { projection: { bank_meta: 0 } })) {
    savedCount++;
    if (savedCount % PROGRESS_EVERY === 0) console.log(`  ${savedCount} read`);
    const record = list.get(saved._id);
    if (!record) {
      removed.push(saved);
      continue;
    }
    added.delete(saved._id);
    // Keep the name we have when the list has none
    if (record.bank === record.bank_code && saved.bank) record.bank = saved.bank;
    const fields = (Object.keys(record) as (keyof IfscRecord)[]).filter((field) => record[field] !== (saved[field] ?? null));
    if (fields.length > 0) {
      changed.push(record);
      changedFields.push(...fields);
    }
  }

  console.log(`Database: ${savedCount} codes.`);
  printGroup('New codes to add', [...added.values()]);
  printGroup('Codes to update', changed);
  if (changed.length > 0) console.log(`  by field: ${topCounts(changedFields)}`);
  printGroup('Codes to remove (no longer in the list)', removed);
  const unnamed = [...list.values()].filter((record) => record.bank === record.bank_code);
  if (unnamed.length > 0) console.log(`\nNo bank name, so the site shows the code: ${topCounts(unnamed.map((record) => record.bank))}`);

  if (list.size < savedCount * MIN_LIST_SHARE) {
    throw new Error('The list is much smaller than the database, so it may be broken. Nothing was changed.');
  }
  const tooManyRemovals = removed.length > savedCount * MAX_REMOVED_SHARE;
  if (tooManyRemovals && !allowRemovals) {
    console.log(`\nThis removes more than ${MAX_REMOVED_SHARE * 100}% of the codes. If the banks above look right, add ${ALLOW_REMOVALS_FLAG}.`);
  }
  if (!apply) {
    console.log(`\nNothing was changed. Add "-- ${APPLY_FLAG}" to save this.`);
    return;
  }
  if (tooManyRemovals && !allowRemovals) throw new Error('Nothing was changed.');

  const toSave = [...added.values(), ...changed];
  for (let i = 0; i < toSave.length; i += WRITE_BATCH_SIZE) {
    await collection.bulkWrite(
      toSave.slice(i, i + WRITE_BATCH_SIZE).map((record) => ({
        updateOne: { filter: { _id: record.ifsc }, update: { $set: record }, upsert: true },
      })),
      { ordered: false },
    );
    const savedSoFar = Math.min(i + WRITE_BATCH_SIZE, toSave.length);
    if (savedSoFar % PROGRESS_EVERY === 0) console.log(`  ${savedSoFar} of ${toSave.length} saved`);
  }
  for (let i = 0; i < removed.length; i += WRITE_BATCH_SIZE) {
    await collection.deleteMany({ _id: { $in: removed.slice(i, i + WRITE_BATCH_SIZE).map(({ _id }) => _id) } });
  }

  const finalCount = await collection.countDocuments();
  console.log(`\nDone: ${added.size} added, ${changed.length} updated, ${removed.length} removed. The database has ${finalCount} codes.`);
  if (finalCount !== list.size) throw new Error(`Expected ${list.size} codes. Run the command again.`);
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
