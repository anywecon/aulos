/**
 * Mock of the Internet Archive endpoints Aulos uses, with fictional items only, for recording the
 * background-download video (docs/play-store.md). It serves the album folders written by
 * `scripts/test-media.ps1 -Mode screenshots`, one item per folder, and sends files slowly so the
 * progress notification can be seen.
 *
 *   node scripts/mock-archive.ts --media <folder> [--port 412] [--host 127.0.0.1] [--rate 100000]
 *
 * --rate is bytes per second per file. The app has no setting for the archive address: the video
 * uses a debug-key copy of the APK whose bundle has "https://archive.org" replaced with
 * "http://10.0.2.2:412" (same length). Requests are not logged.
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { createServer, type ServerResponse } from 'node:http';
import { join } from 'node:path';

interface MockFile {
  name: string;
  title: string;
  track: number;
  body: Buffer;
}

interface Item {
  identifier: string;
  title: string;
  creator: string;
  files: MockFile[];
}

const LICENCE = 'https://creativecommons.org/licenses/by/4.0/';
const CREATORS: Record<string, string> = {
  'Night Ferry': 'The Paper Lanterns',
  'Paper Kites': 'The Paper Lanterns',
  'Glass Orchard': 'Juniper Vale',
  'Slow Signals': 'Marlow Reed',
};
const TICK_MS = 100;

const args = process.argv.slice(2);
const option = (name: string, fallback: string): string => {
  const index = args.indexOf(`--${name}`);
  return (index >= 0 ? args[index + 1] : undefined) ?? fallback;
};
const media = option('media', '');
const port = Number(option('port', '412'));
const host = option('host', '127.0.0.1');
const rate = Number(option('rate', '100000'));
if (media === '') throw new Error('--media <folder> is required');

/** Title (TIT2) of an ID3v2.3 tag as ffmpeg writes it: UTF-16 with a byte order mark, or Latin-1. */
function id3Title(body: Buffer): string {
  const at = body.subarray(0, 4096).indexOf('TIT2', 0, 'latin1');
  if (at < 0) throw new Error('No title tag');
  const frame = body.subarray(at + 10, at + 10 + body.readUInt32BE(at + 4));
  const title =
    frame[0] === 1 ? frame.subarray(3).toString('utf16le') : frame.subarray(1).toString('latin1');
  return title.replace(/\0+$/, '');
}

const items: Item[] = Object.entries(CREATORS).map(([album, creator]) => {
  const files = readdirSync(join(media, album))
    .filter((name) => name.endsWith('.mp3'))
    .sort()
    .map((name, index) => {
      const body = readFileSync(join(media, album, name));
      return { name, title: id3Title(body), track: index + 1, body };
    });
  return { identifier: album.replace(/ /g, ''), title: album, creator, files };
});

function json(res: ServerResponse, value: unknown): void {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(value));
}

function search(query: string) {
  const words = (/^\((.*?)\)/.exec(query)?.[1] ?? '').toLowerCase().split(' and ');
  const docs = items
    .filter((item) => words.every((w) => `${item.title} ${item.creator}`.toLowerCase().includes(w)))
    .map(({ identifier, title, creator }) => ({
      identifier,
      title,
      creator,
      year: 2021,
      licenseurl: LICENCE,
    }));
  return { response: { numFound: docs.length, start: 0, docs } };
}

function metadata(item: Item) {
  return {
    metadata: {
      identifier: item.identifier,
      title: item.title,
      creator: item.creator,
      year: '2021',
      licenseurl: LICENCE,
    },
    files: item.files.map((file) => ({
      name: file.name,
      source: 'original',
      format: 'VBR MP3',
      title: file.title,
      track: String(file.track),
      artist: item.creator,
      album: item.title,
      size: String(file.body.length),
      md5: createHash('md5').update(file.body).digest('hex'),
    })),
  };
}

function sendSlowly(res: ServerResponse, body: Buffer): void {
  res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Content-Length': body.length });
  const step = Math.ceil((rate * TICK_MS) / 1000);
  let sent = 0;
  const timer = setInterval(() => {
    res.write(body.subarray(sent, sent + step));
    sent += step;
    if (sent < body.length) return;
    clearInterval(timer);
    res.end();
  }, TICK_MS);
  res.on('close', () => clearInterval(timer));
}

createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://mock');
  const [, endpoint, identifier, ...rest] = url.pathname.split('/').map(decodeURIComponent);
  const item = items.find((i) => i.identifier === identifier);
  if (endpoint === 'advancedsearch.php') {
    json(res, search(url.searchParams.get('q') ?? ''));
    return;
  }
  if (endpoint === 'metadata') {
    json(res, item ? metadata(item) : {});
    return;
  }
  const file =
    endpoint === 'download' ? item?.files.find((f) => f.name === rest.join('/')) : undefined;
  if (!file) {
    res.writeHead(404).end();
    return;
  }
  sendSlowly(res, file.body);
}).listen(port, host, () => console.log(`Mock Internet Archive on ${host}:${port}`));
